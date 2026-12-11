using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Places;
using ArbetsWatch.Core.Storage;
using ArbetsWatch.Core.Sync;
using ArbetsWatch.Core.Translation;
using ArbetsWatch.Web.Hosting;
using ArbetsWatch.Web.Pipeline;
using Microsoft.AspNetCore.HostFiltering;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.RateLimiting;

namespace ArbetsWatch.Web;

public sealed record WebAppDependencies(
    AdStore Store,
    RefreshCoordinator Coordinator,
    PlaceCatalog Places,
    IAdDetailsSource Details,
    TitleTranslationService Translation,
    TimeProvider Time,
    int Port)
{
    /// <summary>Loopback unless private mode was chosen explicitly (docs/pipeline.md, "Running behind Tailscale").</summary>
    public HostingOptions Hosting { get; init; } = HostingOptions.LoopbackDefault;

    /// <summary>The pipeline, when <see cref="HostingOptions.PipelineEnabled"/>; required in private mode.</summary>
    public PipelineService? Pipeline { get; init; }

    public BoundedFileLoggerProvider? FileLog { get; init; }

    public string AppVersion { get; init; } = "dev";

    /// <summary>
    /// The phone interface's built files (wwwroot/app), read for its page at addresses of its own like /app/review. Null
    /// means wwwroot/app; tests give their own.
    /// </summary>
    public Microsoft.Extensions.FileProviders.IFileProvider? AppFiles { get; init; }

    /// <summary>
    /// DeepL for the pipeline's English (the same client as the title translation). Null turns the pipeline's
    /// translation off whatever the key.
    /// </summary>
    public ITitleTranslator? DeepL { get; init; }

    /// <summary>Where the DeepL key comes from: <c>ARBETSWATCH_DEEPL_KEY</c>; tests give their own.</summary>
    public Func<string?> DeepLKey { get; init; } = () => Environment.GetEnvironmentVariable(TitleTranslationService.KeyEnvironmentVariable);
}

/// <summary>
/// The web host. By default it only ever listens on the loopback interface, whatever the environment or command line
/// say, and serves a read-only API over public ad data. Private mode, chosen only through ARBETSWATCH_WEB_MODE, listens on
/// one configured address for a fixed list of Host names and adds the pipeline with its worker API; nothing else changes
/// what the server exposes. There are no accounts or cookies in either mode.
/// </summary>
public static class WebApp
{
    internal const string ApiPolicy = "api";
    internal const string UpstreamPolicy = "upstream";

    /// <summary>
    /// Console only, and framework categories at Warning: request logging at Information would write full URLs, and
    /// with them search words and saved ad IDs.
    /// </summary>
    public static void ConfigureLogging(ILoggingBuilder logging)
    {
        logging.ClearProviders();
        logging.SetMinimumLevel(LogLevel.Information);
        logging.AddFilter("Microsoft", LogLevel.Warning);
        logging.AddFilter("System.Net.Http", LogLevel.Warning);
        logging.AddSimpleConsole(o => o.TimestampFormat = "yyyy-MM-dd HH:mm:ss ");
    }

    public static WebApplication Build(WebAppDependencies deps, string[]? args = null, Action<ILoggingBuilder>? configureLogging = null)
    {
        var hosting = deps.Hosting;
        if (hosting.PipelineEnabled && deps.Pipeline is null)
        {
            throw new InvalidOperationException("The pipeline is switched on but was not provided.");
        }

        if (hosting.Mode == HostingMode.Private && hosting.Tokens.Count < HostingOptions.TokenVariables.Count)
        {
            throw new InvalidOperationException("Private mode needs every worker token.");
        }

        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = args ?? [],

            // Never Development, whatever ASPNETCORE_ENVIRONMENT says: that would enable the page showing stack traces.
            EnvironmentName = Environments.Production,
            ContentRootPath = AppContext.BaseDirectory,
            WebRootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot"),
        });

        // Nothing outside this code configures the server: environment variables or a file next to the binary could
        // otherwise add a listener on the network (Kestrel__Endpoints__*) or bring back request logging. The only settings
        // read are the ARBETSWATCH_* variables in HostingOptions, ARBETSWATCH_DATA_DIR and ARBETSWATCH_DEEPL_KEY, by name.
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection();
        builder.WebHost.PreferHostingUrls(false);

        (configureLogging ?? ConfigureLogging)(builder.Logging);

        // An explicit listener replaces ASPNETCORE_URLS and --urls.
        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.AddServerHeader = false;
            kestrel.Limits.MaxRequestBodySize = 0;
            kestrel.Limits.MaxRequestHeadersTotalSize = 16 * 1024;
            kestrel.Limits.MaxRequestLineSize = 8 * 1024;
            kestrel.Listen(hosting.Mode == HostingMode.Private ? hosting.ListenAddress : IPAddress.Loopback, deps.Port);
        });

        builder.Services.AddSingleton(hosting);

        builder.Services.Configure<HostFilteringOptions>(o =>
        {
            // Rejects DNS rebinding: a hostile name resolving to this server still arrives with that name as its Host.
            o.AllowedHosts = [.. hosting.AllowedHosts];
            o.AllowEmptyHosts = false;
            o.IncludeFailureMessage = false;
        });

        builder.Services.ConfigureHttpJsonOptions(o =>
        {
            o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
            o.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
        });

        builder.Services.AddRateLimiter(o =>
        {
            o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            o.OnRejected = (context, _) =>
            {
                context.HttpContext.Response.Headers.RetryAfter = "60";
                return ValueTask.CompletedTask;
            };

            o.AddPolicy(ApiPolicy, context =>
            {
                // English titles and an opened ad's English text spend the operator's DeepL quota, so they get the tighter budget.
                var english = context.Request.Query.ContainsKey("english") ||
                    context.Request.Path.Value?.EndsWith("/translate", StringComparison.Ordinal) == true;
                return PerClient(context, english ? "english" : "api", english ? 60 : 600);
            });

            // Each request here costs a request to Arbetsförmedlingen on the visitor's behalf.
            o.AddPolicy(UpstreamPolicy, context => PerClient(context, UpstreamPolicy, 60));

            // Scripts on the owner's PC; generous, but a runaway loop is still stopped.
            o.AddPolicy(WorkerApi.Policy, context => PerClient(context, WorkerApi.Policy, 240));
        });

        var app = builder.Build();

        app.Lifetime.ApplicationStarted.Register(() =>
        {
            // The last check, should the framework ever add a way around the above: stop rather than be exposed.
            if (!Addresses(app).All(hosting.AcceptsBoundAddress))
            {
                app.Logger.LogCritical("Refusing to run: the server is bound to an address that wasn't configured");
                app.Lifetime.StopApplication();
                return;
            }

            deps.Coordinator.Start();
            deps.Pipeline?.Start();
        });

        app.UseMiddleware<SecurityHeadersMiddleware>();
        app.UseExceptionHandler(failure => failure.Run(context =>
        {
            // A fixed answer: exception text stays in the server log.
            context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            return context.RequestAborted.IsCancellationRequested
                ? Task.CompletedTask
                : context.Response.WriteAsJsonAsync(new ApiError("Something went wrong on the server."));
        }));
        app.UseHostFiltering();
        app.UseMiddleware<RequestGuardMiddleware>();
        app.UseDefaultFiles();
        app.UseStaticFiles();
        app.UseRouting();
        app.UseRateLimiter();

        // For the container's health check: says the process answers, and nothing else.
        app.MapGet("/healthz", () => Results.Text("ok", "text/plain"));

        AdsApi.Map(app, deps);
        if (hosting.PipelineEnabled && deps.Pipeline is { } pipeline)
        {
            PipelineApi.Map(app, deps, pipeline);
            WorkerApi.Map(app, deps, pipeline, new WorkerAuth(hosting.Tokens));
        }

        // The phone interface routes in the browser: /app/review or /app/filters/places name its screens, not files, so a
        // reload or a pasted link must get its page. Only reading, only under /app, and only for a last segment without a
        // dot: an asset that isn't there stays a 404, and the static files above are served before this is reached.
        var appFiles = deps.AppFiles ?? AppFilesIn(Path.Combine(app.Environment.WebRootPath, "app"));
        app.MapMethods("/app/{**path}", [HttpMethods.Get, HttpMethods.Head], (string? path) => AppPage(appFiles, path));

        return app;
    }

    /// <summary>A server built without the interface (ui/ not built) has no wwwroot/app; its addresses are then 404s.</summary>
    private static Microsoft.Extensions.FileProviders.IFileProvider AppFilesIn(string directory) =>
        Directory.Exists(directory)
            ? new Microsoft.Extensions.FileProviders.PhysicalFileProvider(directory, Microsoft.Extensions.FileProviders.Physical.ExclusionFilters.Sensitive)
            : new Microsoft.Extensions.FileProviders.NullFileProvider();

    internal static IResult AppPage(Microsoft.Extensions.FileProviders.IFileProvider files, string? path)
    {
        var last = (path ?? "").TrimEnd('/');
        last = last[(last.LastIndexOf('/') + 1)..];
        if (last.Contains('.', StringComparison.Ordinal) || files.GetFileInfo("index.html") is not { Exists: true, IsDirectory: false } page)
        {
            return Results.NotFound();
        }

        return Results.Stream(page.CreateReadStream(), "text/html; charset=utf-8");
    }

    /// <summary>The address the server listens on, once it has started.</summary>
    internal static IEnumerable<string> Addresses(WebApplication app) =>
        app.Services.GetRequiredService<IServer>().Features
            .Get<Microsoft.AspNetCore.Hosting.Server.Features.IServerAddressesFeature>()?.Addresses ?? [];

    internal static bool IsLoopback(string address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri) && IPAddress.TryParse(uri.Host, out var ip) && IPAddress.IsLoopback(ip);

    private static RateLimitPartition<string> PerClient(HttpContext context, string budget, int perMinute) =>
        RateLimitPartition.GetFixedWindowLimiter(
            $"{budget}:{context.Connection.RemoteIpAddress}",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = perMinute,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            });
}
