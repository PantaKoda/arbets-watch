using System.Globalization;
using Microsoft.Data.Sqlite;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// The pipeline's own SQLite file (<c>pipeline.db</c> in the web data folder), separate from Core's ad cache: the cache
/// can be deleted and downloaded again, this file holds what can't. Explicit migrations through <c>PRAGMA user_version</c>,
/// one writer at a time, instants as Unix milliseconds (UTC). Every change to personal data takes a new value of the
/// <c>seq</c> counter, so an export can say exactly which rows it covered (docs/pipeline.md, "Retention").
/// </summary>
public sealed partial class PipelineStore : IDisposable
{
    public const string FileName = "pipeline.db";

    private static readonly string[] Migrations =
    [
        // 1: initial schema
        """
        CREATE TABLE meta (
            key TEXT NOT NULL PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE profile_version (
            version INTEGER NOT NULL PRIMARY KEY,
            saved_utc INTEGER NOT NULL,
            json TEXT NOT NULL,
            note TEXT
        );

        CREATE TABLE candidate (
            ad_id TEXT NOT NULL PRIMARY KEY,
            origin TEXT NOT NULL,
            added_utc INTEGER NOT NULL,
            first_seen_utc INTEGER,
            published_utc INTEGER,
            last_publication_utc INTEGER,
            deadline_utc INTEGER,
            headline TEXT NOT NULL,
            employer TEXT,
            org_number TEXT,
            place TEXT,
            worktime TEXT,
            url TEXT,
            country_id TEXT,
            region_id TEXT,
            municipality_id TEXT,
            worktime_id TEXT,
            occupation_id TEXT, occupation_label TEXT,
            group_id TEXT, group_label TEXT,
            field_id TEXT, field_label TEXT,
            employment_type_id TEXT, employment_type_label TEXT,
            duration_id TEXT, duration_label TEXT,
            driving_licence INTEGER,
            experience INTEGER,
            description TEXT,
            requirements TEXT,
            text_dropped_utc INTEGER,
            details_status TEXT NOT NULL,
            details_attempts INTEGER NOT NULL DEFAULT 0,
            details_next_utc INTEGER,
            state TEXT NOT NULL,
            state_utc INTEGER NOT NULL,
            lease_state TEXT,
            lease_until_utc INTEGER,
            lease_claim TEXT,
            undo_state TEXT,
            decision TEXT,
            decision_rule TEXT,
            decision_reason TEXT,
            decision_version INTEGER,
            duplicate_of TEXT,
            corrected_utc INTEGER,
            rating TEXT,
            rating_reason TEXT,
            rating_gaps TEXT,
            rated_utc INTEGER,
            doc_status TEXT,
            doc_folder TEXT,
            doc_note TEXT,
            doc_utc INTEGER,
            applied_utc INTEGER,
            unpublished_utc INTEGER,
            seq INTEGER NOT NULL
        );
        CREATE INDEX ix_candidate_state ON candidate (state, state_utc);
        CREATE INDEX ix_candidate_published ON candidate (published_utc);
        CREATE INDEX ix_candidate_details ON candidate (details_next_utc) WHERE details_status = 'pending';
        CREATE INDEX ix_candidate_lease ON candidate (lease_until_utc) WHERE lease_until_utc IS NOT NULL;

        -- Repost detection: one row per ad whose employer and title are known. Derived data, kept longer than candidates.
        CREATE TABLE fingerprint (
            ad_id TEXT NOT NULL PRIMARY KEY,
            org_number TEXT NOT NULL,
            headline_key TEXT NOT NULL,
            at_utc INTEGER NOT NULL
        );
        CREATE INDEX ix_fingerprint_key ON fingerprint (org_number, headline_key, at_utc);

        -- "Should have been kept": the rule that dropped the ad, as it was then.
        CREATE TABLE correction (
            id INTEGER NOT NULL PRIMARY KEY,
            ad_id TEXT NOT NULL,
            created_utc INTEGER NOT NULL,
            rule TEXT,
            reason TEXT,
            headline TEXT,
            employer TEXT,
            profile_version INTEGER,
            seq INTEGER NOT NULL
        );

        -- Kept when the candidate row is pruned: the record of what was sent.
        CREATE TABLE applied_log (
            ad_id TEXT NOT NULL PRIMARY KEY,
            applied_utc INTEGER NOT NULL,
            headline TEXT NOT NULL,
            employer TEXT,
            url TEXT,
            folder TEXT,
            rating TEXT,
            seq INTEGER NOT NULL
        );

        -- Worker claims, so a retried claim gets the same ads back instead of a second batch.
        CREATE TABLE claim (
            claim_id TEXT NOT NULL PRIMARY KEY,
            scope TEXT NOT NULL,
            created_utc INTEGER NOT NULL,
            ad_ids TEXT NOT NULL
        );
        """,
    ];

    private readonly string _connectionString;
    private readonly SemaphoreSlim _writer = new(1, 1);

    private PipelineStore(string path, string connectionString)
    {
        Path = path;
        _connectionString = connectionString;
    }

    public string Path { get; }

    public static int SchemaVersion => Migrations.Length;

    public static PipelineStore Open(string path)
    {
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(path))!);
        var connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Private,
            DefaultTimeout = 30,
            Pooling = true,
        }.ToString();

        var store = new PipelineStore(path, connectionString);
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
        SqliteConnection.ClearPool(new SqliteConnection(_connectionString));
    }

    private void Migrate()
    {
        using var connection = Connect();
        var version = Convert.ToInt32(Scalar(connection, null, "PRAGMA user_version"), CultureInfo.InvariantCulture);
        if (version > Migrations.Length)
        {
            throw new InvalidOperationException($"{FileName} has schema {version}, newer than this server ({Migrations.Length}).");
        }

        if (version == 0)
        {
            // Must precede the first table: lets pruning hand pages back to the file system.
            Execute(connection, null, "PRAGMA auto_vacuum = INCREMENTAL;");
        }

        Execute(connection, null, "PRAGMA journal_mode = WAL;");
        for (var next = version; next < Migrations.Length; next++)
        {
            using var transaction = connection.BeginTransaction();
            Execute(connection, transaction, Migrations[next]);
            Execute(connection, transaction, string.Create(CultureInfo.InvariantCulture, $"PRAGMA user_version = {next + 1};"));
            transaction.Commit();
        }
    }

    // ---- Meta -------------------------------------------------------------------------------------------

    public Task<string?> GetMetaAsync(string key, CancellationToken ct = default) =>
        ReadAsync(connection => Scalar(connection, null, "SELECT value FROM meta WHERE key = $key", ("$key", key)) as string, ct);

    public Task SetMetaAsync(string key, string? value, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            SetMeta(connection, transaction, key, value);
            return 0;
        }, ct);

    internal static void SetMeta(SqliteConnection connection, SqliteTransaction? transaction, string key, string? value)
    {
        if (value is null)
        {
            Execute(connection, transaction, "DELETE FROM meta WHERE key = $key", ("$key", key));
            return;
        }

        Execute(connection, transaction,
            "INSERT INTO meta (key, value) VALUES ($key, $value) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            ("$key", key), ("$value", value));
    }

    internal static string? GetMeta(SqliteConnection connection, SqliteTransaction? transaction, string key) =>
        Scalar(connection, transaction, "SELECT value FROM meta WHERE key = $key", ("$key", key)) as string;

    /// <summary>The next change number. Called inside the writing transaction, so numbers follow commit order.</summary>
    internal static long NextSeq(SqliteConnection connection, SqliteTransaction transaction)
    {
        var next = (long.TryParse(GetMeta(connection, transaction, MetaKeys.Seq), NumberStyles.None, CultureInfo.InvariantCulture, out var current) ? current : 0) + 1;
        SetMeta(connection, transaction, MetaKeys.Seq, next.ToString(CultureInfo.InvariantCulture));
        return next;
    }

    // ---- Profile ----------------------------------------------------------------------------------------

    public Task<ProfileVersion?> GetProfileAsync(CancellationToken ct = default) =>
        ReadAsync(connection =>
        {
            using var command = Command(connection, null, "SELECT version, saved_utc, json, note FROM profile_version ORDER BY version DESC LIMIT 1");
            using var reader = command.ExecuteReader();
            return reader.Read() ? ReadProfile(reader) : null;
        }, ct);

    public Task<IReadOnlyList<ProfileVersion>> ListProfilesAsync(int limit, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<ProfileVersion>>(connection =>
        {
            using var command = Command(connection, null, "SELECT version, saved_utc, json, note FROM profile_version ORDER BY version DESC LIMIT $limit", ("$limit", limit));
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
            Execute(connection, transaction, "INSERT INTO profile_version (version, saved_utc, json, note) VALUES ($v, $at, $json, $note)",
                ("$v", version), ("$at", Ms(now)), ("$json", json), ("$note", note));
            if (GetMeta(connection, transaction, MetaKeys.FeederCursor) is null)
            {
                SetMeta(connection, transaction, MetaKeys.FeederCursor, Ms(now).ToString(CultureInfo.InvariantCulture));
            }

            NextSeq(connection, transaction);
            return new ProfileVersion(version, now, json, note);
        }, ct);

    private static ProfileVersion ReadProfile(SqliteDataReader reader) =>
        new(reader.GetInt32(0), FromMs(reader.GetInt64(1)), reader.GetString(2), reader.IsDBNull(3) ? null : reader.GetString(3));

    // ---- Housekeeping -----------------------------------------------------------------------------------

    /// <summary>Hands free pages back to the file system and truncates the write-ahead log.</summary>
    public async Task ReclaimSpaceAsync(CancellationToken ct = default)
    {
        await _writer.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await Task.Run(() =>
            {
                using var connection = Connect();
                Execute(connection, null, "PRAGMA incremental_vacuum;");
                Execute(connection, null, "PRAGMA wal_checkpoint(TRUNCATE);");
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            _writer.Release();
        }
    }

    /// <summary>A consistent copy of the whole database (SQLite's online backup), for an export.</summary>
    public async Task BackupToAsync(string destination, CancellationToken ct = default)
    {
        await _writer.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await Task.Run(() =>
            {
                using var source = Connect();
                var builder = new SqliteConnectionStringBuilder { DataSource = destination, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false };
                using var target = new SqliteConnection(builder.ToString());
                target.Open();
                source.BackupDatabase(target);
                Execute(target, null, "PRAGMA journal_mode = DELETE;");
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            _writer.Release();
        }
    }

    // ---- Internals --------------------------------------------------------------------------------------

    internal SqliteConnection Connect()
    {
        var connection = new SqliteConnection(_connectionString);
        try
        {
            connection.Open();
            Execute(connection, null, "PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 16777216; PRAGMA foreign_keys = ON;");
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    internal Task<T> ReadAsync<T>(Func<SqliteConnection, T> work, CancellationToken ct) =>
        Task.Run(() =>
        {
            using var connection = Connect();
            return work(connection);
        }, ct);

    internal async Task<T> WriteAsync<T>(Func<SqliteConnection, SqliteTransaction, T> work, CancellationToken ct)
    {
        await _writer.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            return await Task.Run(() =>
            {
                using var connection = Connect();
                using var transaction = connection.BeginTransaction();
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

    internal static long Ms(DateTimeOffset instant) => instant.ToUnixTimeMilliseconds();

    internal static long? Ms(DateTimeOffset? instant) => instant?.ToUnixTimeMilliseconds();

    internal static DateTimeOffset FromMs(long ms) => DateTimeOffset.FromUnixTimeMilliseconds(ms);

    internal static SqliteCommand Command(SqliteConnection connection, SqliteTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        return command;
    }

    internal static int Execute(SqliteConnection connection, SqliteTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, transaction, sql, parameters);
        return command.ExecuteNonQuery();
    }

    internal static object? Scalar(SqliteConnection connection, SqliteTransaction? transaction, string sql, params (string Name, object? Value)[] parameters)
    {
        using var command = Command(connection, transaction, sql, parameters);
        var value = command.ExecuteScalar();
        return value is DBNull ? null : value;
    }

    internal static long Count(SqliteConnection connection, SqliteTransaction? transaction, string sql, params (string Name, object? Value)[] parameters) =>
        Convert.ToInt64(Scalar(connection, transaction, sql, parameters) ?? 0L, CultureInfo.InvariantCulture);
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

    public const string ExportSeq = "export.seq";
    public const string ExportUtc = "export.utc";
    public const string ExportBytes = "export.bytes";
    public const string Retention = "retention";
    public const string LastPruneUtc = "prune.utc";
    public const string InstanceId = "instance.id";
    public const string WorkerSeenPrefix = "worker.seen.";
}
