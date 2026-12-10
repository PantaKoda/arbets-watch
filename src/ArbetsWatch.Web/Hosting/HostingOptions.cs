using System.Globalization;
using System.Net;
using System.Text.RegularExpressions;
using ArbetsWatch.Web.Pipeline;
using Npgsql;

namespace ArbetsWatch.Web.Hosting;

public enum HostingMode
{
    /// <summary>The default: 127.0.0.1 only, Host names localhost and 127.0.0.1.</summary>
    Loopback,

    /// <summary>
    /// Opt-in: a chosen address, a fixed list of Host names, and the pipeline with its worker API. Meant to sit behind
    /// Tailscale, which terminates HTTPS and only lets the owner's devices in (docs/pipeline.md).
    /// </summary>
    Private,
}

/// <summary>The three worker scopes. A token grants exactly one.</summary>
public enum WorkerScope
{
    Triage,
    Documents,
    Backup,
}

/// <summary>
/// How the server is exposed. Read from environment variables by name only, like the rest of the web server's settings;
/// nothing else (ASPNETCORE_URLS, Kestrel__*, appsettings.json) can change it.
/// </summary>
public sealed partial record HostingOptions
{
    public const string ModeVariable = "ARBETSWATCH_WEB_MODE";
    public const string ListenVariable = "ARBETSWATCH_WEB_LISTEN";
    public const string PortVariable = "ARBETSWATCH_WEB_PORT";
    public const string HostsVariable = "ARBETSWATCH_WEB_HOSTS";
    public const string PipelineVariable = "ARBETSWATCH_PIPELINE";
    public const string MinFreeVariable = "ARBETSWATCH_MIN_FREE_MB";
    public const string DatabaseVariable = "ARBETSWATCH_PG";
    public const string SchemaVariable = "ARBETSWATCH_PG_SCHEMA";
    public const int DefaultPort = 5317;
    public const int MinTokenLength = 32;
    public const int DefaultMinFreeMb = 1024;

    public static readonly IReadOnlyDictionary<WorkerScope, string> TokenVariables = new Dictionary<WorkerScope, string>
    {
        [WorkerScope.Triage] = "ARBETSWATCH_TOKEN_TRIAGE",
        [WorkerScope.Documents] = "ARBETSWATCH_TOKEN_DOCUMENTS",
        [WorkerScope.Backup] = "ARBETSWATCH_TOKEN_BACKUP",
    };

    private static readonly string[] LoopbackHosts = ["localhost", "127.0.0.1"];

    public static HostingOptions LoopbackDefault { get; } = new();

    public HostingMode Mode { get; init; } = HostingMode.Loopback;

    public IPAddress ListenAddress { get; init; } = IPAddress.Loopback;

    public int Port { get; init; } = DefaultPort;

    /// <summary>Host header values accepted. Always includes the loopback names (the container's own health check uses them).</summary>
    public IReadOnlyList<string> AllowedHosts { get; init; } = LoopbackHosts;

    /// <summary>The pipeline, its state-changing routes and the worker API. Always on in private mode.</summary>
    public bool PipelineEnabled { get; init; }

    public IReadOnlyDictionary<WorkerScope, string> Tokens { get; init; } = new Dictionary<WorkerScope, string>();

    /// <summary>
    /// The Postgres connection string for the pipeline's state (a secret: it holds the role's password). Required whenever
    /// the pipeline is on; never logged or shown.
    /// </summary>
    public string? DatabaseConnectionString { get; init; }

    public string DatabaseSchema { get; init; } = PipelineStore.DefaultSchema;

    /// <summary>Below this much free space on the data volume, intake pauses (docs/pipeline.md, "Low disk").</summary>
    public long MinFreeBytes { get; init; } = DefaultMinFreeMb * 1024L * 1024L;

    /// <summary>
    /// Reads the settings. Anything unexpected is an error rather than a fallback: a typo must not silently expose the
    /// server or leave it without its tokens.
    /// </summary>
    public static bool TryRead(Func<string, string?> environment, out HostingOptions options, out string error)
    {
        options = LoopbackDefault;
        error = string.Empty;

        var port = DefaultPort;
        if (environment(PortVariable) is { Length: > 0 } portText &&
            (!int.TryParse(portText, NumberStyles.None, CultureInfo.InvariantCulture, out port) || port is < 1024 or > 65535))
        {
            error = $"{PortVariable} must be a number from 1024 to 65535.";
            return false;
        }

        var minFree = (long)DefaultMinFreeMb;
        if (environment(MinFreeVariable) is { Length: > 0 } minFreeText &&
            (!long.TryParse(minFreeText, NumberStyles.None, CultureInfo.InvariantCulture, out minFree) || minFree is < 64 or > 1_000_000))
        {
            error = $"{MinFreeVariable} must be a number of megabytes from 64 to 1000000.";
            return false;
        }

        var tokens = new Dictionary<WorkerScope, string>();
        foreach (var (scope, name) in TokenVariables)
        {
            if (environment(name) is not { Length: > 0 } token)
            {
                continue;
            }

            if (token.Length < MinTokenLength || token.Length > 512 || !TokenText().IsMatch(token))
            {
                error = $"{name} must be {MinTokenLength} to 512 characters of letters, digits, '-', '_', '.' or '~'.";
                return false;
            }

            tokens[scope] = token;
        }

        if (tokens.Values.Distinct(StringComparer.Ordinal).Count() != tokens.Count)
        {
            error = "Each worker token must be different: a token grants exactly one scope.";
            return false;
        }

        var database = environment(DatabaseVariable) is { Length: > 0 } databaseText ? databaseText : null;
        if (database is not null)
        {
            try
            {
                _ = new NpgsqlConnectionStringBuilder(database);
            }
            catch (ArgumentException)
            {
                // The value is a secret: the message never repeats it.
                error = $"{DatabaseVariable} is not a valid Postgres connection string (Host=...;Database=...;Username=...;Password=...).";
                return false;
            }
        }

        var schema = environment(SchemaVariable) is { Length: > 0 } schemaText ? schemaText : PipelineStore.DefaultSchema;
        if (!PipelineStore.IsValidSchemaName(schema))
        {
            error = $"{SchemaVariable} must be lowercase letters, digits and '_', starting with a letter or '_'.";
            return false;
        }

        var mode = environment(ModeVariable);
        var pipelineText = environment(PipelineVariable);
        if (pipelineText is { Length: > 0 } && pipelineText is not ("0" or "1"))
        {
            error = $"{PipelineVariable} must be 0 or 1.";
            return false;
        }

        if (mode is null or "" or "loopback")
        {
            if (pipelineText == "1" && database is null)
            {
                error = $"The pipeline needs {DatabaseVariable}: the connection string of its Postgres database.";
                return false;
            }

            options = new HostingOptions
            {
                Port = port,
                PipelineEnabled = pipelineText == "1",
                Tokens = tokens,
                MinFreeBytes = minFree * 1024 * 1024,
                DatabaseConnectionString = database,
                DatabaseSchema = schema,
            };
            return true;
        }

        if (mode != "private")
        {
            error = $"{ModeVariable} must be 'loopback' (the default) or 'private'.";
            return false;
        }

        if (!IPAddress.TryParse(environment(ListenVariable), out var listen))
        {
            error = $"Private mode needs {ListenVariable}: the IP address to listen on, e.g. 0.0.0.0 inside a container or the machine's tailnet address.";
            return false;
        }

        var hosts = (environment(HostsVariable) ?? string.Empty)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(h => h.ToLowerInvariant())
            .ToList();
        if (hosts.Count == 0 || hosts.Count > 10 || !hosts.All(h => HostName().IsMatch(h)))
        {
            error = $"Private mode needs {HostsVariable}: the host names the server is reached by, comma-separated, e.g. arbetswatch.tailnet-name.ts.net.";
            return false;
        }

        var missing = TokenVariables.Where(t => !tokens.ContainsKey(t.Key)).Select(t => t.Value).ToList();
        if (missing.Count > 0)
        {
            error = $"Private mode needs every worker token: {string.Join(", ", missing)} not set.";
            return false;
        }

        if (database is null)
        {
            error = $"Private mode needs {DatabaseVariable}: the connection string of the pipeline's Postgres database.";
            return false;
        }

        options = new HostingOptions
        {
            Mode = HostingMode.Private,
            ListenAddress = listen,
            Port = port,
            AllowedHosts = [.. hosts.Union(LoopbackHosts)],
            PipelineEnabled = true,
            Tokens = tokens,
            MinFreeBytes = minFree * 1024 * 1024,
            DatabaseConnectionString = database,
            DatabaseSchema = schema,
        };
        return true;
    }

    /// <summary>The startup check: every bound address must be the one configured, and loopback unless private mode.</summary>
    public bool AcceptsBoundAddress(string address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) || !IPAddress.TryParse(uri.Host, out var ip))
        {
            return false;
        }

        return Mode == HostingMode.Loopback ? IPAddress.IsLoopback(ip) : ip.Equals(ListenAddress);
    }

    /// <summary>RFC 3986 unreserved characters: what fits in a bearer header without quoting.</summary>
    [GeneratedRegex(@"^[A-Za-z0-9\-_.~]+\z")]
    private static partial Regex TokenText();

    [GeneratedRegex(@"^(?=.{1,253}\z)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\z")]
    private static partial Regex HostName();
}
