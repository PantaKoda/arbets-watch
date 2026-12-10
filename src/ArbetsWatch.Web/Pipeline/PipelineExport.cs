using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Npgsql;

namespace ArbetsWatch.Web.Pipeline;

public sealed record ExportFile(string Name, long Bytes, string Sha256);

public sealed record ExportManifest(
    string Format,
    int FormatVersion,
    int SchemaVersion,
    string AppVersion,
    DateTimeOffset CreatedUtc,
    long Seq,
    IReadOnlyDictionary<string, long> Counts,
    IReadOnlyList<ExportFile> Files);

/// <summary>
/// Everything the server holds that can't be downloaded again, as one zip written straight to the response, from one
/// read-only snapshot of the schema: every table as JSON Lines under <c>data/</c> (what a restore reads), the current
/// profile as importable JSON, the profile history, readable CSVs, and a manifest with the schema version and a SHA-256
/// for every file. Nothing is written to disk and nothing is built in memory.
/// </summary>
public static class PipelineExport
{
    public const string Format = "arbetswatch-pipeline-export";
    public const int FormatVersion = 2;
    public const string ManifestName = "manifest.json";

    /// <summary>The tables a restore fills, parents first. Worker claims are short-lived and not exported.</summary>
    internal static readonly string[] Tables =
        ["meta", "profile_version", "preference_version", "candidate", "fingerprint", "correction", "applied_log", "rating", "decision", "app_event"];

    /// <summary>Tables with an identity column, whose sequence a restore moves past the restored rows.</summary>
    private static readonly (string Table, string Column)[] Identities = [("correction", "id"), ("rating", "id"), ("decision", "id"), ("app_event", "id")];

    private static readonly JsonSerializerOptions ManifestJson = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    /// <summary>Writes the zip and returns the change number it covers and the bytes written.</summary>
    public static Task<(long Seq, long Bytes)> WriteAsync(
        Stream output, PipelineStore store, string appVersion, DateTimeOffset now, CancellationToken ct, Core.Places.PlaceCatalog? places = null) =>
        store.SnapshotAsync((db, tx) =>
        {
            var seq = PipelineStore.ParseLong(PipelineStore.GetMeta(db, tx, MetaKeys.Seq)) ?? 0;
            var counting = new CountingStream(output);
            var files = new List<ExportFile>();
            var counts = new Dictionary<string, long>(StringComparer.Ordinal);

            // ZipArchive writes synchronously; the caller allows that for this one response.
            using (var zip = new ZipArchive(counting, ZipArchiveMode.Create, leaveOpen: true))
            {
                foreach (var table in Tables)
                {
                    files.Add(Entry(zip, $"data/{table}.jsonl", stream => counts[table] = WriteJsonLines(db, tx, table, stream, ct), ct));
                }

                files.Add(Entry(zip, "profile.json", stream =>
                {
                    var json = PipelineStore.Scalar(db, tx, "SELECT json::text FROM profile_version ORDER BY version DESC LIMIT 1") as string ?? "null";
                    stream.Write(Encoding.UTF8.GetBytes(json));
                }, ct));

                files.Add(Entry(zip, "profile-versions.json", stream => WriteProfileHistory(db, tx, stream), ct));
                files.Add(Entry(zip, "candidates.csv", stream => WriteCandidates(db, tx, stream, ct), ct));
                files.Add(Entry(zip, "applied.csv", stream => WriteCsv(db, tx, stream,
                    "SELECT ad_id, applied_utc, headline, employer, url, folder, rating FROM applied_log ORDER BY applied_utc",
                    ["id", "applied", "headline", "employer", "url", "folder", "rating"], ct), ct));
                files.Add(Entry(zip, "corrections.csv", stream => WriteCsv(db, tx, stream,
                    "SELECT ad_id, created_utc, rule, reason, headline, employer, profile_version FROM correction ORDER BY created_utc",
                    ["id", "created", "rule", "reason", "headline", "employer", "profile_version"], ct), ct));
                files.Add(Entry(zip, PipelineDataset.DatasetName, stream => PipelineDataset.WriteDataset(db, tx, stream, places, ct), ct));
                files.Add(Entry(zip, PipelineDataset.ActivityName, stream => PipelineDataset.WriteActivity(db, tx, stream, ct), ct));

                var manifest = new ExportManifest(Format, FormatVersion, PipelineStore.SchemaVersion, appVersion, now, seq, counts, files);
                var entry = zip.CreateEntry(ManifestName, CompressionLevel.Optimal);
                using var manifestStream = entry.Open();
                JsonSerializer.Serialize(manifestStream, manifest, ManifestJson);
            }

            return (seq, counting.Written);
        }, ct);

    /// <summary>
    /// Restores an export into an empty schema: every checksum must match, the export must be of this server's schema
    /// version, and the schema must hold no rows yet. All in one transaction. The ad cache is not part of an export; it
    /// downloads again, and watching for new ads starts from the restore.
    /// </summary>
    public static async Task<string?> RestoreAsync(string zipPath, PipelineStore store, CancellationToken ct = default)
    {
        using var zip = ZipFile.OpenRead(zipPath);
        if (zip.GetEntry(ManifestName) is not { } manifestEntry)
        {
            return "This isn't an ArbetsWatch export: it has no manifest.";
        }

        ExportManifest? manifest;
        await using (var manifestStream = manifestEntry.Open())
        {
            try
            {
                manifest = await JsonSerializer.DeserializeAsync<ExportManifest>(manifestStream, ManifestJson, ct).ConfigureAwait(false);
            }
            catch (JsonException)
            {
                manifest = null;
            }
        }

        if (manifest is null || manifest.Format != Format || manifest.FormatVersion != FormatVersion)
        {
            return "This isn't an ArbetsWatch pipeline export of a version this server reads.";
        }

        if (manifest.SchemaVersion != PipelineStore.SchemaVersion)
        {
            return $"The export has schema version {manifest.SchemaVersion}; this server is at {PipelineStore.SchemaVersion}. " +
                   "Restore with the server version that made the export, then start the new version to upgrade.";
        }

        foreach (var file in manifest.Files)
        {
            if (zip.GetEntry(file.Name) is not { } entry)
            {
                return $"The export is incomplete: {file.Name} is missing.";
            }

            await using var stream = entry.Open();
            var (bytes, sha) = await HashAsync(stream, ct).ConfigureAwait(false);
            if (bytes != file.Bytes || !string.Equals(sha, file.Sha256, StringComparison.Ordinal))
            {
                return $"The export is damaged: {file.Name} doesn't match its checksum.";
            }
        }

        if (Tables.Any(t => zip.GetEntry($"data/{t}.jsonl") is null))
        {
            return "The export is incomplete: a data file is missing.";
        }

        return await store.WriteAsync<string?>((db, tx) =>
        {
            foreach (var table in Tables)
            {
                if (PipelineStore.Count(db, tx, $"SELECT COUNT(*) FROM (SELECT 1 FROM {table} LIMIT 1) AS t") > 0)
                {
                    return $"The schema \"{store.Schema}\" already holds data (table {table}). Restore only goes into an empty schema.";
                }
            }

            foreach (var table in Tables)
            {
                using var stream = zip.GetEntry($"data/{table}.jsonl")!.Open();
                using var reader = new StreamReader(stream, Encoding.UTF8);
                var batch = new List<string>(500);
                while (reader.ReadLine() is { } line)
                {
                    ct.ThrowIfCancellationRequested();
                    if (line.Length > 0)
                    {
                        batch.Add(line);
                    }

                    if (batch.Count == 500)
                    {
                        InsertBatch(db, tx, table, batch);
                    }
                }

                InsertBatch(db, tx, table, batch);
            }

            foreach (var (table, column) in Identities)
            {
                PipelineStore.Execute(db, tx,
                    $"SELECT setval(pg_get_serial_sequence('{table}', '{column}'), GREATEST((SELECT COALESCE(MAX({column}), 0) FROM {table}), 1))");
            }

            // A cache ID that can't match: the first pass restarts watching from now instead of taking the new cache's
            // ads (all stamped "first seen" when it fills) for new ones. The restored rows are all in this export.
            PipelineStore.SetMeta(db, tx, MetaKeys.CacheId, "restored");
            PipelineStore.SetMeta(db, tx, MetaKeys.ExportSeq, PipelineStore.Invariant(manifest.Seq));
            return null;
        }, ct).ConfigureAwait(false);
    }

    private static void InsertBatch(NpgsqlConnection db, NpgsqlTransaction tx, string table, List<string> lines)
    {
        if (lines.Count == 0)
        {
            return;
        }

        // Postgres turns each JSON object back into a row of the table's own types; keys it doesn't know are refused
        // by nothing and ignored, missing ones are NULL.
        PipelineStore.Execute(db, tx,
            $"INSERT INTO {table} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::{table}, @rows)",
            ("@rows", PipelineStore.Json("[" + string.Join(',', lines) + "]")));
        lines.Clear();
    }

    private static ExportFile Entry(ZipArchive zip, string name, Action<Stream> write, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var entry = zip.CreateEntry(name, CompressionLevel.Optimal);
        using var raw = entry.Open();
        using var hashing = new HashingStream(raw);
        write(hashing);
        return new ExportFile(name, hashing.Written, hashing.Digest());
    }

    private static long WriteJsonLines(NpgsqlConnection db, NpgsqlTransaction tx, string table, Stream stream, CancellationToken ct)
    {
        using var writer = new StreamWriter(stream, new UTF8Encoding(false), 64 * 1024, leaveOpen: true) { NewLine = "\n" };
        using var command = PipelineStore.Command(db, tx, $"SELECT row_to_json(t)::text FROM {table} AS t ORDER BY 1");
        using var reader = command.ExecuteReader();
        long rows = 0;
        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            writer.WriteLine(reader.GetString(0));
            rows++;
        }

        return rows;
    }

    private static void WriteProfileHistory(NpgsqlConnection db, NpgsqlTransaction tx, Stream stream)
    {
        using var writer = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true });
        writer.WriteStartArray();
        using var command = PipelineStore.Command(db, tx, "SELECT version, saved_utc, json::text, note FROM profile_version ORDER BY version");
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            writer.WriteStartObject();
            writer.WriteNumber("version", reader.GetInt32(0));
            writer.WriteString("savedUtc", PipelineStore.Time(reader, 1)!.Value);
            writer.WritePropertyName("profile");
            writer.WriteRawValue(reader.GetString(2));
            writer.WriteString("note", PipelineStore.Text(reader, 3));
            writer.WriteEndObject();
        }

        writer.WriteEndArray();
    }

    private static long WriteCandidates(NpgsqlConnection db, NpgsqlTransaction tx, Stream stream, CancellationToken ct) => WriteCsv(db, tx, stream, """
        SELECT ad_id, state, origin, added_utc, published_utc, deadline_utc, headline, employer, org_number, place, worktime,
               field_label, group_label, occupation_label, employment_type_label, duration_label,
               decision, decision_rule, decision_reason, duplicate_of, corrected_utc,
               rating, rating_reason, rating_gaps::text, rated_utc, doc_status, doc_folder, doc_note, applied_utc, unpublished_utc, acted_utc, url,
               (SELECT string_agg(m->>'name', '; ') FROM jsonb_array_elements(COALESCE(matched_searches, '[]')) m)
        FROM candidate ORDER BY added_utc, ad_id
        """,
        ["id", "state", "origin", "added", "published", "deadline", "headline", "employer", "org_number", "place", "worktime",
         "occupation_field", "occupation_group", "occupation", "employment_type", "duration",
         "decision", "rule", "reason", "duplicate_of", "corrected", "rating", "rating_reason", "rating_gaps", "rated",
         "documents", "folder", "documents_note", "applied", "unpublished", "acted", "url", "matched_searches"], ct);

    /// <summary>RFC 4180 CSV, UTF-8 with a BOM and CRLF, times in UTC ISO 8601, formula-like cells prefixed with '.</summary>
    internal static long WriteCsv(NpgsqlConnection db, NpgsqlTransaction tx, Stream stream, string sql, string[] header, CancellationToken ct, params (string, object?)[] parameters)
    {
        using var writer = new StreamWriter(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true), 64 * 1024, leaveOpen: true) { NewLine = "\r\n" };
        writer.WriteLine(string.Join(',', header));
        using var command = PipelineStore.Command(db, tx, sql, parameters);
        using var reader = command.ExecuteReader();
        long rows = 0;
        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            for (var i = 0; i < reader.FieldCount; i++)
            {
                if (i > 0)
                {
                    writer.Write(',');
                }

                if (reader.IsDBNull(i))
                {
                    continue;
                }

                var text = reader.GetValue(i) switch
                {
                    DateTime at => DateTime.SpecifyKind(at, DateTimeKind.Utc).ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
                    DateOnly day => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    bool flag => flag ? "true" : "false",
                    var other => Convert.ToString(other, CultureInfo.InvariantCulture) ?? string.Empty,
                };
                writer.Write(Csv(text));
            }

            writer.WriteLine();
            rows++;
        }

        return rows;
    }

    internal static string Csv(string value)
    {
        if (value.Length > 0 && value[0] is '=' or '+' or '-' or '@' or '\t' or '\r')
        {
            value = "'" + value;
        }

        return value.AsSpan().IndexOfAny(",\"\r\n") >= 0 ? "\"" + value.Replace("\"", "\"\"", StringComparison.Ordinal) + "\"" : value;
    }

    private static async Task<(long Bytes, string Sha)> HashAsync(Stream stream, CancellationToken ct)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[81920];
        long total = 0;
        int read;
        while ((read = await stream.ReadAsync(buffer, ct).ConfigureAwait(false)) > 0)
        {
            hash.AppendData(buffer, 0, read);
            total += read;
        }

        return (total, Convert.ToHexStringLower(hash.GetHashAndReset()));
    }

    /// <summary>Passes writes through, hashing and counting them.</summary>
    private sealed class HashingStream(Stream inner) : Stream
    {
        private readonly IncrementalHash _hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);

        public long Written { get; private set; }

        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => throw new NotSupportedException();

        public override long Position { get => Written; set => throw new NotSupportedException(); }

        public string Digest() => Convert.ToHexStringLower(_hash.GetHashAndReset());

        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            _hash.AppendData(buffer);
            Written += buffer.Length;
            inner.Write(buffer);
        }

        public override void Flush() => inner.Flush();

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _hash.Dispose();
            }

            base.Dispose(disposing);
        }
    }

    /// <summary>Counts what reaches the response.</summary>
    private sealed class CountingStream(Stream inner) : Stream
    {
        public long Written { get; private set; }

        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => throw new NotSupportedException();

        public override long Position { get => Written; set => throw new NotSupportedException(); }

        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            Written += buffer.Length;
            inner.Write(buffer);
        }

        public override void Flush() => inner.Flush();

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();
    }
}
