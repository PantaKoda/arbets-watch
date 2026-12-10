using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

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
/// Everything the server holds that can't be downloaded again, as one zip written straight to the response:
/// a consistent copy of <c>pipeline.db</c> (SQLite's online backup), the current profile as importable JSON, the
/// profile history, the candidates with their decisions and ratings, the applied log and the corrections as CSV, and a
/// manifest with the schema version and a SHA-256 for every file. Only the database copy touches the disk (in the data
/// folder's tmp, deleted afterwards); nothing is built in memory.
/// </summary>
public static class PipelineExport
{
    public const string Format = "arbetswatch-pipeline-export";
    public const int FormatVersion = 1;
    public const string ManifestName = "manifest.json";
    public const string DatabaseName = "pipeline.db";

    private static readonly JsonSerializerOptions ManifestJson = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    /// <summary>Writes the zip and returns the change number it covers and the bytes written.</summary>
    public static async Task<(long Seq, long Bytes)> WriteAsync(Stream output, PipelineStore store, StorageLayout layout, string appVersion, DateTimeOffset now, CancellationToken ct)
    {
        Directory.CreateDirectory(layout.TempDirectory);
        var copy = Path.Combine(layout.TempDirectory, $"export-{Guid.NewGuid():N}.db");
        try
        {
            await store.BackupToAsync(copy, ct).ConfigureAwait(false);
            var builder = new SqliteConnectionStringBuilder { DataSource = copy, Mode = SqliteOpenMode.ReadOnly, Pooling = false };
            using var db = new SqliteConnection(builder.ToString());
            db.Open();

            var seq = long.TryParse(PipelineStore.GetMeta(db, null, MetaKeys.Seq), NumberStyles.None, CultureInfo.InvariantCulture, out var s) ? s : 0;
            var counting = new CountingStream(output);
            var files = new List<ExportFile>();
            var counts = new Dictionary<string, long>(StringComparer.Ordinal);

            // ZipArchive writes synchronously; the caller allows that for this one response.
            using (var zip = new ZipArchive(counting, ZipArchiveMode.Create, leaveOpen: true))
            {
                files.Add(Entry(zip, DatabaseName, stream =>
                {
                    using var source = File.OpenRead(copy);
                    source.CopyTo(stream);
                }, ct));

                files.Add(Entry(zip, "profile.json", stream =>
                {
                    var json = PipelineStore.Scalar(db, null, "SELECT json FROM profile_version ORDER BY version DESC LIMIT 1") as string ?? "null";
                    stream.Write(Encoding.UTF8.GetBytes(json));
                }, ct));

                files.Add(Entry(zip, "profile-versions.json", stream => WriteProfileHistory(db, stream), ct));
                files.Add(Entry(zip, "candidates.csv", stream => counts["candidates"] = WriteCandidates(db, stream, ct), ct));
                files.Add(Entry(zip, "applied.csv", stream => counts["applied"] = WriteCsv(db, stream,
                    "SELECT ad_id, applied_utc, headline, employer, url, folder, rating FROM applied_log ORDER BY applied_utc",
                    ["id", "applied", "headline", "employer", "url", "folder", "rating"], timeColumns: [1], ct), ct));
                files.Add(Entry(zip, "corrections.csv", stream => counts["corrections"] = WriteCsv(db, stream,
                    "SELECT ad_id, created_utc, rule, reason, headline, employer, profile_version FROM correction ORDER BY created_utc",
                    ["id", "created", "rule", "reason", "headline", "employer", "profile_version"], timeColumns: [1], ct), ct));

                var manifest = new ExportManifest(Format, FormatVersion, PipelineStore.SchemaVersion, appVersion, now, seq, counts, files);
                var entry = zip.CreateEntry(ManifestName, CompressionLevel.Optimal);
                using var manifestStream = entry.Open();
                JsonSerializer.Serialize(manifestStream, manifest, ManifestJson);
            }

            return (seq, counting.Written);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            TryDelete(copy);
        }
    }

    /// <summary>
    /// Restores an export into a fresh data folder: every checksum must match and no pipeline database may exist yet.
    /// The ad cache is not part of an export; it downloads again, and watching for new ads starts from the restore.
    /// </summary>
    public static async Task<string?> RestoreAsync(string zipPath, StorageLayout layout, CancellationToken ct = default)
    {
        if (File.Exists(layout.PipelineDatabase))
        {
            return $"{layout.PipelineDatabase} already exists. Restore only goes into a fresh data folder: move that file away first.";
        }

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

        if (manifest.SchemaVersion > PipelineStore.SchemaVersion)
        {
            return $"The export has database schema {manifest.SchemaVersion}; this server reads up to {PipelineStore.SchemaVersion}. Use a newer server.";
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

        Directory.CreateDirectory(layout.DataDirectory);
        var staging = layout.PipelineDatabase + ".restoring";
        await using (var source = zip.GetEntry(DatabaseName)!.Open())
        await using (var target = File.Create(staging))
        {
            await source.CopyToAsync(target, ct).ConfigureAwait(false);
        }

        File.Move(staging, layout.PipelineDatabase);
        using (var store = PipelineStore.Open(layout.PipelineDatabase))
        {
            // A cache ID that can't match: the first pass restarts watching from now instead of taking the new cache's
            // ads (all stamped "first seen" when it fills) for new ones. The restored rows are all in this export.
            await store.SetMetaAsync(MetaKeys.CacheId, "restored", ct).ConfigureAwait(false);
            await store.SetMetaAsync(MetaKeys.ExportSeq, PipelineStore.Invariant(manifest.Seq), ct).ConfigureAwait(false);
        }

        SqliteConnection.ClearAllPools();
        return null;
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

    private static void WriteProfileHistory(SqliteConnection db, Stream stream)
    {
        using var writer = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true });
        writer.WriteStartArray();
        using var command = PipelineStore.Command(db, null, "SELECT version, saved_utc, json, note FROM profile_version ORDER BY version");
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            writer.WriteStartObject();
            writer.WriteNumber("version", reader.GetInt32(0));
            writer.WriteString("savedUtc", PipelineStore.FromMs(reader.GetInt64(1)));
            writer.WritePropertyName("profile");
            writer.WriteRawValue(reader.GetString(2));
            writer.WriteString("note", reader.IsDBNull(3) ? null : reader.GetString(3));
            writer.WriteEndObject();
        }

        writer.WriteEndArray();
    }

    private static long WriteCandidates(SqliteConnection db, Stream stream, CancellationToken ct) => WriteCsv(db, stream, """
        SELECT ad_id, state, origin, added_utc, published_utc, deadline_utc, headline, employer, org_number, place, worktime,
               field_label, group_label, occupation_label, employment_type_label, duration_label,
               decision, decision_rule, decision_reason, duplicate_of, corrected_utc,
               rating, rating_reason, rating_gaps, rated_utc, doc_status, doc_folder, doc_note, applied_utc, unpublished_utc, url
        FROM candidate ORDER BY added_utc, ad_id
        """,
        ["id", "state", "origin", "added", "published", "deadline", "headline", "employer", "org_number", "place", "worktime",
         "occupation_field", "occupation_group", "occupation", "employment_type", "duration",
         "decision", "rule", "reason", "duplicate_of", "corrected", "rating", "rating_reason", "rating_gaps", "rated",
         "documents", "folder", "documents_note", "applied", "unpublished", "url"],
        timeColumns: [3, 4, 5, 20, 24, 28, 29], ct);

    /// <summary>RFC 4180 CSV, UTF-8 with a BOM and CRLF, times in UTC ISO 8601, formula-like cells prefixed with '.</summary>
    private static long WriteCsv(SqliteConnection db, Stream stream, string sql, string[] header, int[] timeColumns, CancellationToken ct)
    {
        using var writer = new StreamWriter(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true), 64 * 1024, leaveOpen: true) { NewLine = "\r\n" };
        writer.WriteLine(string.Join(',', header));
        using var command = PipelineStore.Command(db, null, sql);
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

                var text = timeColumns.Contains(i)
                    ? PipelineStore.FromMs(reader.GetInt64(i)).ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)
                    : Convert.ToString(reader.GetValue(i), CultureInfo.InvariantCulture) ?? string.Empty;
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

    private static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (IOException)
        {
            // Startup empties tmp anyway.
        }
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
