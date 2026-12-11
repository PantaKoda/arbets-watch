using System.Data;
using System.Globalization;
using System.Text.RegularExpressions;
using Npgsql;
using NpgsqlTypes;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// The pipeline's state in PostgreSQL (the owner's Supabase, used as plain Postgres): one schema of its own, reached by a
/// limited role, never by the superuser or a Supabase API key. The ad cache stays in SQLite and can be thrown away; this
/// schema holds what can't. Numbered migrations run at start-up under an advisory lock. Every transaction sets its own
/// <c>search_path</c>, so the tables are found the same way through a direct connection or a session pooler. One writer at
/// a time in this process, and every change to personal data takes a new value of the <c>seq</c> counter, so an export can
/// say exactly which rows it covered (docs/pipeline.md, "Retention").
/// </summary>
public sealed partial class PipelineStore : IDisposable
{
    private static readonly string[] Migrations =
    [
        // 1: the pipeline as first designed (docs/pipeline.md, "Data model").
        """
        CREATE TABLE meta (
            key text PRIMARY KEY,
            value text NOT NULL
        );

        CREATE TABLE profile_version (
            version integer PRIMARY KEY,
            saved_utc timestamptz NOT NULL,
            json jsonb NOT NULL,
            note text
        );

        CREATE TABLE candidate (
            ad_id text PRIMARY KEY,
            origin text NOT NULL,
            added_utc timestamptz NOT NULL,
            first_seen_utc timestamptz,
            published_utc timestamptz,
            last_publication_utc timestamptz,
            deadline_utc timestamptz,
            headline text NOT NULL,
            employer text,
            org_number text,
            place text,
            worktime text,
            url text,
            country_id text,
            region_id text,
            municipality_id text,
            worktime_id text,
            occupation_id text, occupation_label text,
            group_id text, group_label text,
            field_id text, field_label text,
            employment_type_id text, employment_type_label text,
            duration_id text, duration_label text,
            driving_licence boolean,
            experience boolean,
            description text,
            requirements jsonb,
            text_dropped_utc timestamptz,
            details_status text NOT NULL,
            details_attempts integer NOT NULL DEFAULT 0,
            details_next_utc timestamptz,
            state text NOT NULL,
            state_utc timestamptz NOT NULL,
            lease_state text,
            lease_until_utc timestamptz,
            lease_claim text,
            undo_state text,
            decision text,
            decision_rule text,
            decision_reason text,
            decision_version integer,
            duplicate_of text,
            corrected_utc timestamptz,
            rating text,
            rating_reason text,
            rating_gaps jsonb,
            rated_utc timestamptz,
            doc_status text,
            doc_folder text,
            doc_note text,
            doc_utc timestamptz,
            applied_utc timestamptz,
            unpublished_utc timestamptz,
            acted_utc timestamptz,
            seq bigint NOT NULL
        );
        CREATE INDEX ix_candidate_state ON candidate (state, state_utc);
        CREATE INDEX ix_candidate_published ON candidate (published_utc);
        CREATE INDEX ix_candidate_details ON candidate (details_next_utc) WHERE details_status = 'pending';
        CREATE INDEX ix_candidate_lease ON candidate (lease_until_utc) WHERE lease_until_utc IS NOT NULL;

        -- Repost detection: one row per ad whose employer and title are known. Derived data, kept longer than candidates.
        CREATE TABLE fingerprint (
            ad_id text PRIMARY KEY,
            org_number text NOT NULL,
            headline_key text NOT NULL,
            at_utc timestamptz NOT NULL
        );
        CREATE INDEX ix_fingerprint_key ON fingerprint (org_number, headline_key, at_utc);

        -- "Should have been kept": the rule that dropped the ad, as it was then.
        CREATE TABLE correction (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            ad_id text NOT NULL,
            created_utc timestamptz NOT NULL,
            rule text,
            reason text,
            headline text,
            employer text,
            profile_version integer,
            seq bigint NOT NULL
        );

        -- The record of what was sent.
        CREATE TABLE applied_log (
            ad_id text PRIMARY KEY,
            applied_utc timestamptz NOT NULL,
            headline text NOT NULL,
            employer text,
            url text,
            folder text,
            rating text,
            seq bigint NOT NULL
        );

        -- Worker claims, so a retried claim gets the same ads back instead of a second batch.
        CREATE TABLE claim (
            claim_id text PRIMARY KEY,
            scope text NOT NULL,
            created_utc timestamptz NOT NULL,
            ad_ids jsonb NOT NULL
        );
        """,

        // 2: the data set for tuning AI rating (docs/pipeline.md, "Ratings, decisions and history").
        """
        ALTER TABLE candidate
            ADD COLUMN score integer,
            ADD COLUMN rating_model text,
            ADD COLUMN preference_version integer,
            ADD COLUMN how_to_apply jsonb,
            ADD COLUMN redo_note text,
            ADD COLUMN check_label text;

        -- Every rating a worker posted; the candidate's rating columns repeat the latest.
        CREATE TABLE rating (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            ad_id text NOT NULL REFERENCES candidate (ad_id) ON DELETE CASCADE,
            rated_utc timestamptz NOT NULL,
            verdict text NOT NULL,
            score integer NOT NULL CHECK (score BETWEEN 0 AND 100),
            reason text NOT NULL,
            gaps jsonb NOT NULL,
            model text NOT NULL,
            preference_version integer NOT NULL,
            seq bigint NOT NULL,
            UNIQUE (ad_id, model, preference_version)
        );

        -- The owner's preference text, every version kept.
        CREATE TABLE preference_version (
            version integer PRIMARY KEY,
            saved_utc timestamptz NOT NULL,
            wants text NOT NULL,
            avoids text NOT NULL,
            deal_breakers text NOT NULL,
            note text
        );

        -- Every action the owner took on an ad, with skip reasons, notes and the hiding setting in force.
        CREATE TABLE decision (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            ad_id text NOT NULL REFERENCES candidate (ad_id) ON DELETE CASCADE,
            decided_utc timestamptz NOT NULL,
            action text NOT NULL,
            from_state text NOT NULL,
            to_state text NOT NULL,
            reasons jsonb NOT NULL DEFAULT '[]',
            note text,
            hide_setting text NOT NULL,
            seq bigint NOT NULL
        );
        CREATE INDEX ix_decision_ad ON decision (ad_id, decided_utc);

        -- Application history. The owner's events carry a date only; the server's own carry the instant.
        CREATE TABLE app_event (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            ad_id text NOT NULL REFERENCES candidate (ad_id) ON DELETE CASCADE,
            kind text NOT NULL,
            source text NOT NULL,
            event_date date,
            event_utc timestamptz,
            note text,
            created_utc timestamptz NOT NULL,
            seq bigint NOT NULL,
            CHECK ((source = 'owner' AND event_date IS NOT NULL AND event_utc IS NULL) OR
                   (source = 'system' AND event_utc IS NOT NULL AND event_date IS NULL))
        );
        CREATE INDEX ix_app_event_ad ON app_event (ad_id);
        """,

        // 3: searches (docs/pipeline.md, "Rules"), and the facts of every mirror ad so the preview applies every rule.
        """
        -- The searches a kept ad (or repost) passed when it was decided: [{"id": "...", "name": "..."}].
        ALTER TABLE candidate ADD COLUMN matched_searches jsonb;
        CREATE INDEX ix_candidate_matched ON candidate USING gin (matched_searches jsonb_path_ops);

        -- Occupation, employment and requirement fields of the ads in the mirror, from JobStream. Public data, kept while
        -- the ad is published; the preview reads them for ads that never entered the pipeline.
        CREATE TABLE ad_facet (
            ad_id text PRIMARY KEY,
            changed_utc timestamptz NOT NULL,
            last_publication_utc timestamptz,
            org_number text,
            occupation_id text,
            occupation_label text,
            group_id text,
            group_label text,
            field_id text,
            field_label text,
            employment_type_id text,
            employment_type_label text,
            duration_id text,
            duration_label text,
            driving_licence boolean,
            experience boolean,
            captured_utc timestamptz NOT NULL
        );
        CREATE INDEX ix_ad_facet_last ON ad_facet (last_publication_utc);
        """,

        // 4: English translations of public ad text (titles and lines of descriptions), so DeepL never gets the same text twice.
        """
        -- Keyed by the SHA-256 of the Swedish text: an edited line is a new key and is translated again. Only public ad
        -- text is ever stored here, never anything the owner wrote.
        CREATE TABLE translation (
            hash text PRIMARY KEY,
            english text NOT NULL,
            chars integer NOT NULL,
            created_utc timestamptz NOT NULL,
            used_utc timestamptz NOT NULL
        );
        CREATE INDEX ix_translation_used ON translation (used_utc);
        """,
    ];

    private readonly NpgsqlDataSource _source;
    private readonly SemaphoreSlim _writer = new(1, 1);
    private readonly string _searchPath;

    private PipelineStore(NpgsqlDataSource source, string schema)
    {
        _source = source;
        Schema = schema;
        _searchPath = $"SET LOCAL search_path TO \"{schema}\"";
    }

    public const string DefaultSchema = "arbetswatch";

    /// <summary>The schema holding the tables. Its name is checked, so it can be quoted into SQL safely.</summary>
    public string Schema { get; }

    public static int SchemaVersion => Migrations.Length;

    public static bool IsValidSchemaName(string name) => SchemaName().IsMatch(name);

    /// <summary>
    /// Connects and brings the schema up to date. The schema itself must exist (the owner creates it once with the role,
    /// docs/pipeline.md, "Setting up Postgres"); the store never creates schemas or roles.
    /// </summary>
    public static PipelineStore Open(string connectionString, string schema = DefaultSchema)
    {
        if (!IsValidSchemaName(schema))
        {
            throw new ArgumentException("The schema name must be lowercase letters, digits and '_', starting with a letter or '_'.", nameof(schema));
        }

        var builder = new NpgsqlConnectionStringBuilder(connectionString)
        {
            ApplicationName = "arbetswatch-web",
            SearchPath = schema,
            // Server-side prepared statements break through a transaction pooler; the queries are cheap to plan.
            MaxAutoPrepare = 0,
        };

        var store = new PipelineStore(NpgsqlDataSource.Create(builder.ConnectionString), schema);
        try
        {
            store.Migrate();
        }
        catch
        {
            store.Dispose();
            throw;
        }

        return store;
    }

    public void Dispose()
    {
        _writer.Dispose();
        _source.Dispose();
    }

    private void Migrate()
    {
        using var connection = _source.OpenConnection();
        using var transaction = connection.BeginTransaction();
        if (Scalar(connection, transaction, "SELECT 1 FROM pg_namespace WHERE nspname = @schema", ("@schema", Schema)) is null)
        {
            throw new InvalidOperationException(
                $"The schema \"{Schema}\" doesn't exist. Create it once, with the role the server connects as (docs/pipeline.md, \"Setting up Postgres\").");
        }

        Execute(connection, transaction, _searchPath);

        // Two servers starting at once (a redeploy) take turns; the second finds the work done.
        Execute(connection, transaction, "SELECT pg_advisory_xact_lock(hashtext('arbetswatch.migrate.' || @schema))", ("@schema", Schema));
        Execute(connection, transaction, """
            CREATE TABLE IF NOT EXISTS schema_migration (
                version integer PRIMARY KEY,
                applied_utc timestamptz NOT NULL DEFAULT now()
            )
            """);
        var version = Convert.ToInt32(Scalar(connection, transaction, "SELECT COALESCE(MAX(version), 0) FROM schema_migration"), CultureInfo.InvariantCulture);
        if (version > Migrations.Length)
        {
            throw new InvalidOperationException($"The schema \"{Schema}\" is at version {version}, newer than this server ({Migrations.Length}).");
        }

        for (var next = version; next < Migrations.Length; next++)
        {
            Execute(connection, transaction, Migrations[next]);
            Execute(connection, transaction, "INSERT INTO schema_migration (version) VALUES (@v)", ("@v", next + 1));
        }

        transaction.Commit();
    }

    // ---- Meta -------------------------------------------------------------------------------------------

    public Task<string?> GetMetaAsync(string key, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => GetMeta(connection, transaction, key), ct);

    public Task SetMetaAsync(string key, string? value, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            SetMeta(connection, transaction, key, value);
            return 0;
        }, ct);

    internal static void SetMeta(NpgsqlConnection connection, NpgsqlTransaction? transaction, string key, string? value)
    {
        if (value is null)
        {
            Execute(connection, transaction, "DELETE FROM meta WHERE key = @key", ("@key", key));
            return;
        }

        Execute(connection, transaction,
            "INSERT INTO meta (key, value) VALUES (@key, @value) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            ("@key", key), ("@value", value));
    }

    internal static string? GetMeta(NpgsqlConnection connection, NpgsqlTransaction? transaction, string key) =>
        Scalar(connection, transaction, "SELECT value FROM meta WHERE key = @key", ("@key", key)) as string;

    /// <summary>
    /// The next change number. Called inside the writing transaction: the counter's row stays locked until commit, so
    /// numbers follow commit order even if another writer appeared.
    /// </summary>
    internal static long NextSeq(NpgsqlConnection connection, NpgsqlTransaction transaction) =>
        long.Parse((string)Scalar(connection, transaction, """
            INSERT INTO meta (key, value) VALUES ('seq', '1')
            ON CONFLICT (key) DO UPDATE SET value = (meta.value::bigint + 1)::text
            RETURNING value
            """)!, NumberStyles.None, CultureInfo.InvariantCulture);

    // ---- Profile ----------------------------------------------------------------------------------------

    public Task<ProfileVersion?> GetProfileAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) =>
        {
            using var command = Command(connection, transaction, "SELECT version, saved_utc, json::text, note FROM profile_version ORDER BY version DESC LIMIT 1");
            using var reader = command.ExecuteReader();
            return reader.Read() ? ReadProfile(reader) : null;
        }, ct);

    public Task<IReadOnlyList<ProfileVersion>> ListProfilesAsync(int limit, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<ProfileVersion>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, "SELECT version, saved_utc, json::text, note FROM profile_version ORDER BY version DESC LIMIT @limit", ("@limit", limit));
            using var reader = command.ExecuteReader();
            var list = new List<ProfileVersion>();
            while (reader.Read())
            {
                list.Add(ReadProfile(reader));
            }

            return list;
        }, ct);

    /// <summary>
    /// Saves a new version. <paramref name="baseVersion"/> is the version the editor started from (0 for none); when
    /// another save came in between, nothing is written and null is returned. The first profile ever saved also starts
    /// the feeder's watch from now, so ads already in the cache never become candidates.
    /// </summary>
    public Task<ProfileVersion?> SaveProfileAsync(string json, int baseVersion, string? note, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync<ProfileVersion?>((connection, transaction) =>
        {
            var current = Convert.ToInt32(Scalar(connection, transaction, "SELECT COALESCE(MAX(version), 0) FROM profile_version"), CultureInfo.InvariantCulture);
            if (current != baseVersion)
            {
                return null;
            }

            var version = current + 1;
            Execute(connection, transaction, "INSERT INTO profile_version (version, saved_utc, json, note) VALUES (@v, @at, @json, @note)",
                ("@v", version), ("@at", now), ("@json", Json(json)), ("@note", note));
            if (GetMeta(connection, transaction, MetaKeys.FeederCursor) is null)
            {
                SetMeta(connection, transaction, MetaKeys.FeederCursor, Ms(now).ToString(CultureInfo.InvariantCulture));
            }

            NextSeq(connection, transaction);
            return new ProfileVersion(version, now, json, note);
        }, ct);

    private static ProfileVersion ReadProfile(NpgsqlDataReader reader) =>
        new(reader.GetInt32(0), Time(reader, 1)!.Value, reader.GetString(2), Text(reader, 3));

    // ---- Size -------------------------------------------------------------------------------------------

    /// <summary>The bytes the schema's tables and indexes take, as Postgres counts them. The free space of the volume
    /// under the database is not visible from here.</summary>
    public Task<long> SchemaBytesAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => Convert.ToInt64(Scalar(connection, transaction, """
            SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::bigint
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = @schema AND c.relkind IN ('r', 'p', 'm', 't')
            """, ("@schema", Schema)), CultureInfo.InvariantCulture), ct);

    // ---- Internals --------------------------------------------------------------------------------------

    /// <summary>A read in its own transaction (so it sees one state of the data).</summary>
    internal Task<T> ReadAsync<T>(Func<NpgsqlConnection, NpgsqlTransaction, T> work, CancellationToken ct) =>
        Task.Run(() =>
        {
            using var connection = _source.OpenConnection();
            using var transaction = connection.BeginTransaction(IsolationLevel.RepeatableRead);
            Execute(connection, transaction, _searchPath);
            var result = work(connection, transaction);
            transaction.Commit();
            return result;
        }, ct);

    internal async Task<T> WriteAsync<T>(Func<NpgsqlConnection, NpgsqlTransaction, T> work, CancellationToken ct)
    {
        await _writer.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            return await Task.Run(() =>
            {
                using var connection = _source.OpenConnection();
                using var transaction = connection.BeginTransaction();
                Execute(connection, transaction, _searchPath);
                var result = work(connection, transaction);
                transaction.Commit();
                return result;
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            _writer.Release();
        }
    }

    /// <summary>A read-only snapshot of the whole schema for as long as <paramref name="work"/> runs (an export).</summary>
    internal async Task<T> SnapshotAsync<T>(Func<NpgsqlConnection, NpgsqlTransaction, T> work, CancellationToken ct)
    {
        await using var connection = await _source.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct).ConfigureAwait(false);
        Execute(connection, transaction, _searchPath);
        Execute(connection, transaction, "SET TRANSACTION READ ONLY");
        var result = work(connection, transaction);
        await transaction.CommitAsync(ct).ConfigureAwait(false);
        return result;
    }

    internal NpgsqlConnection OpenConnection() => _source.OpenConnection();

    internal string SearchPathStatement => _searchPath;

    internal static long Ms(DateTimeOffset instant) => instant.ToUnixTimeMilliseconds();

    internal static DateTimeOffset FromMs(long ms) => DateTimeOffset.FromUnixTimeMilliseconds(ms);

    /// <summary>A JSON text bound as jsonb.</summary>
    internal static NpgsqlParameter Json(string? json) => new() { NpgsqlDbType = NpgsqlDbType.Jsonb, Value = (object?)json ?? DBNull.Value };

    internal static NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var (name, value) in parameters)
        {
            command.Parameters.Add(value switch
            {
                NpgsqlParameter p => Named(p, name),
                DateTimeOffset at => new NpgsqlParameter(name, NpgsqlDbType.TimestampTz) { Value = at.ToUniversalTime() },
                null => new NpgsqlParameter(name, DBNull.Value),
                _ => new NpgsqlParameter(name, value),
            });
        }

        return command;
    }

    private static NpgsqlParameter Named(NpgsqlParameter parameter, string name)
    {
        parameter.ParameterName = name;
        return parameter;
    }

    internal static int Execute(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, transaction, sql, parameters);
        return command.ExecuteNonQuery();
    }

    internal static object? Scalar(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, transaction, sql, parameters);
        var value = command.ExecuteScalar();
        return value is DBNull ? null : value;
    }

    internal static long Count(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params (string Name, object? Value)[] parameters) =>
        Convert.ToInt64(Scalar(connection, transaction, sql, parameters) ?? 0L, CultureInfo.InvariantCulture);

    internal static string? Text(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetString(i);

    internal static DateTimeOffset? Time(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetFieldValue<DateTimeOffset>(i);

    [GeneratedRegex("^[a-z_][a-z0-9_]{0,62}$")]
    private static partial Regex SchemaName();
}

/// <summary>Keys of the pipeline's <c>meta</c> table.</summary>
public static class MetaKeys
{
    public const string Seq = "seq";

    /// <summary>Cache sightings at or after this instant (ms) have been fed; absent until the first profile is saved.</summary>
    public const string FeederCursor = "feeder.cursor";

    /// <summary>Sightings at or before this are the cache's baseline, never new (set once per cache).</summary>
    public const string FeederFloor = "feeder.floor";

    /// <summary>The ad cache this cursor belongs to; a new cache (reset, restore) restarts watching from now.</summary>
    public const string CacheId = "feeder.cacheId";

    /// <summary>When this server began keeping ad facts (ms): a mirror snapshot that started before it has none.</summary>
    public const string FacetsSince = "facets.since";

    /// <summary>The last bring-in (a re-run, alone or with a save), as JSON: when it started and how many ads it took in.</summary>
    public const string LastBringIn = "bringin.last";

    public const string ExportSeq = "export.seq";
    public const string ExportUtc = "export.utc";
    public const string ExportBytes = "export.bytes";
    public const string Retention = "retention";
    public const string LastPruneUtc = "prune.utc";
    public const string InstanceId = "instance.id";
    public const string WorkerSeenPrefix = "worker.seen.";
    public const string HideSetting = "setting.hide";
    public const string NoReplyWeeks = "setting.noReplyWeeks";

    /// <summary>What DeepL translates: off, titles, or all (titles and descriptions). Absent means all.</summary>
    public const string TranslateSetting = "setting.translate";
}
