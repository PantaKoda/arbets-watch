using System.Reflection;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;
using ArbetsWatch.Core.Platform;
using ArbetsWatch.Core.Storage;
using ArbetsWatch.Core.Sync;
using ArbetsWatch.Core.Translation;
using ArbetsWatch.Web;
using ArbetsWatch.Web.Hosting;
using ArbetsWatch.Web.Pipeline;
using Microsoft.Extensions.Logging;

// Exit codes: 0 stopped, 2 configuration or startup error, 3 port in use (another copy), 75 restart requested (cache reset).
const int restartRequested = 75;

if (!HostingOptions.TryRead(Environment.GetEnvironmentVariable, out var hosting, out var settingsError))
{
    await Console.Error.WriteLineAsync(settingsError).ConfigureAwait(false);
    return 2;
}

// Its own folder: the desktop app has a single writer per database, and may be running at the same time.
var dataDirectory = Path.Combine(AppPaths.Resolve().DataDirectory, "web");
var layout = new StorageLayout(dataDirectory);

if (args is ["healthcheck"])
{
    // For the container's HEALTHCHECK: the runtime image has no curl. Exit 0 only if /healthz answers.
    using var probe = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
    try
    {
        using var answer = await probe.GetAsync(new Uri($"http://127.0.0.1:{hosting.Port}/healthz")).ConfigureAwait(false);
        return answer.IsSuccessStatusCode ? 0 : 1;
    }
    catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
    {
        return 1;
    }
}

if (args is ["restore", var exportPath])
{
    // Into an empty schema only, with the server stopped (docs/pipeline.md, "Restore").
    if (hosting.DatabaseConnectionString is not { } restoreDatabase)
    {
        await Console.Error.WriteLineAsync($"Restore needs {HostingOptions.DatabaseVariable}: the connection string of the Postgres database to restore into.")
            .ConfigureAwait(false);
        return 2;
    }

    string? restoreError;
    try
    {
        using var target = PipelineStore.Open(restoreDatabase, hosting.DatabaseSchema);
        restoreError = await PipelineExport.RestoreAsync(Path.GetFullPath(exportPath), target).ConfigureAwait(false);
    }
    catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException)
    {
        restoreError = $"Cannot restore: {ex.Message}";
    }

    await (restoreError is null ? Console.Out.WriteLineAsync($"Restored into schema {hosting.DatabaseSchema}.") : Console.Error.WriteLineAsync(restoreError))
        .ConfigureAwait(false);
    return restoreError is null ? 0 : 2;
}

if (args.Length > 0)
{
    await Console.Error.WriteLineAsync("Usage: ArbetsWatch.Web [healthcheck | restore <export.zip>]").ConfigureAwait(false);
    return 2;
}

if (OperatingSystem.IsWindows())
{
    Directory.CreateDirectory(dataDirectory);
}
else
{
    Directory.CreateDirectory(dataDirectory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
}

var time = TimeProvider.System;
var fileLog = hosting.PipelineEnabled ? new BoundedFileLoggerProvider(layout.LogDirectory, time) : null;
void Logging(ILoggingBuilder builder)
{
    WebApp.ConfigureLogging(builder);
    if (fileLog is not null)
    {
        builder.AddProvider(fileLog);
    }
}

using var loggers = LoggerFactory.Create(Logging);
var logger = loggers.CreateLogger("ArbetsWatch.Web");

// Leftovers of an export interrupted by a stop.
if (Directory.Exists(layout.TempDirectory))
{
    Directory.Delete(layout.TempDirectory, recursive: true);
}

if (File.Exists(layout.ResetCacheMarker))
{
    // Asked for from the storage screen: the ad cache is public data and downloads again; the pipeline is untouched.
    layout.DeleteCache();
    File.Delete(layout.ResetCacheMarker);
    logger.LogWarning("The ad cache was deleted as requested; all current ads are downloaded again");
}

StoreOpenResult opened;
try
{
    opened = StoreOpener.Open(layout.CacheDatabase);
}
catch (Exception ex) when (ex is StoreUnavailableException or InvalidOperationException)
{
    logger.LogCritical(ex, "Cannot open the database");
    return 2;
}

if (opened.QuarantinedTo is { } aside)
{
    logger.LogError("The database was unreadable and was moved to {Aside}; starting with an empty cache", aside);
}

using var store = opened.Store;
var version = typeof(WebApp).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "dev";
var userAgent = $"ArbetsWatch/{version.Split('+')[0]}";

PipelineStore? pipelineStore = null;
if (hosting.PipelineEnabled)
{
    try
    {
        pipelineStore = PipelineStore.Open(hosting.DatabaseConnectionString!, hosting.DatabaseSchema);
    }
    catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException or ArgumentException)
    {
        // Never recreated or worked around: the schema holds what can't be downloaded again.
        logger.LogCritical("Cannot open the pipeline's Postgres schema {Schema}: {Message}", hosting.DatabaseSchema, ex.Message);
        return 2;
    }
}

using var pipelineStoreScope = pipelineStore;
using var streamHttp = JobStreamClient.CreateHttpClient(userAgent);
IJobStreamClient streamClient = new JobStreamClient(streamHttp);
DateTimeOffset? facetsSince = null;
if (pipelineStore is not null)
{
    // The pipeline keeps each mirror ad's facts as they stream past; one full snapshot after it starts doing so fills
    // them in for the ads already in the mirror.
    streamClient = new FacetCapturingStreamClient(streamClient, pipelineStore, time, loggers.CreateLogger<FacetCapturingStreamClient>());
    facetsSince = await pipelineStore.FacetsSinceAsync(time.GetUtcNow()).ConfigureAwait(false);
}

var options = new SyncOptions { SnapshotDueBefore = facetsSince };
var engine = new SyncEngine(store, streamClient, new RequestGate(time, options.MinRequestSpacing), time, options,
    loggers.CreateLogger<SyncEngine>());

// The server's own unread flags are not used: each browser keeps its read state itself.
var coordinator = new RefreshCoordinator(engine, store, time, loggers.CreateLogger<RefreshCoordinator>(),
    AdFilter.Default, TimeSpan.FromMinutes(5), paused: false);
await using (coordinator.ConfigureAwait(false))
{
    using var detailsHttp = JobSearchClient.CreateHttpClient(userAgent);
    using var translateHttp = DeepLClient.CreateHttpClient(userAgent);

    // The key is read from the environment only. No store means it can't be written anywhere, and no endpoint accepts one.
    var deepL = new DeepLClient(translateHttp);
    var translation = new TitleTranslationService(deepL, new UnavailableSecretStore(), time,
        loggers.CreateLogger<TitleTranslationService>());
    var places = PlaceCatalog.LoadBundled();

    PipelineService? pipeline = null;
    if (pipelineStore is not null)
    {
        pipeline = new PipelineService(pipelineStore, store, places, new JobSearchFactsSource(detailsHttp), time, layout, new SystemDiskSpace(),
            hosting.MinFreeBytes, loggers.CreateLogger<PipelineService>(), coordinator);
    }

    try
    {
        var app = WebApp.Build(
            new WebAppDependencies(store, coordinator, places, new JobSearchClient(detailsHttp), translation, time, hosting.Port)
            {
                Hosting = hosting,
                Pipeline = pipeline,
                DeepL = deepL,
                FileLog = fileLog,
                AppVersion = version,
            },
            configureLogging: Logging);
        await using (app.ConfigureAwait(false))
        {
            if (hosting.Mode == HostingMode.Private)
            {
                logger.LogInformation("Private mode: listening on {Address}:{Port} for {Hosts}", hosting.ListenAddress, hosting.Port,
                    string.Join(", ", hosting.AllowedHosts));
            }

            try
            {
                await app.RunAsync().ConfigureAwait(false);
            }
            catch (IOException ex)
            {
                // Normally a second copy of the server: the port is the single-instance lock, and sync starts only after binding.
                logger.LogCritical(ex, "Could not listen on {Address}:{Port}. Is ArbetsWatch.Web already running?",
                    hosting.Mode == HostingMode.Private ? hosting.ListenAddress : System.Net.IPAddress.Loopback, hosting.Port);
                return 3;
            }
        }
    }
    finally
    {
        if (pipeline is not null)
        {
            await pipeline.DisposeAsync().ConfigureAwait(false);
        }
    }
}

return File.Exists(layout.ResetCacheMarker) ? restartRequested : 0;
