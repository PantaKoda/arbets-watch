namespace ArbetsWatch.Web.Pipeline;

/// <summary>The cache of English translations (<c>translation</c>), keyed by the SHA-256 of the Swedish text.</summary>
public sealed partial class PipelineStore
{
    /// <summary>A used translation is marked used again at most this often, so reading lists rarely writes.</summary>
    private static readonly TimeSpan TranslationTouch = TimeSpan.FromDays(1);

    /// <summary>The cached English for each hash that has one; those read now are marked used, at most once a day.</summary>
    public async Task<IReadOnlyDictionary<string, string>> GetTranslationsAsync(IReadOnlyCollection<string> hashes, DateTimeOffset now, CancellationToken ct = default)
    {
        if (hashes.Count == 0)
        {
            return new Dictionary<string, string>(StringComparer.Ordinal);
        }

        var keys = hashes.Distinct(StringComparer.Ordinal).ToArray();
        var (found, stale) = await ReadAsync((connection, transaction) =>
        {
            var english = new Dictionary<string, string>(StringComparer.Ordinal);
            var old = new List<string>();
            using var command = Command(connection, transaction, "SELECT hash, english, used_utc FROM translation WHERE hash = ANY(@hashes)", ("@hashes", keys));
            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                english[reader.GetString(0)] = reader.GetString(1);
                if (reader.GetFieldValue<DateTimeOffset>(2) < now - TranslationTouch)
                {
                    old.Add(reader.GetString(0));
                }
            }

            return (english, old);
        }, ct).ConfigureAwait(false);

        if (stale.Count > 0)
        {
            await WriteAsync((connection, transaction) =>
                Execute(connection, transaction, "UPDATE translation SET used_utc = @now WHERE hash = ANY(@hashes)", ("@now", now), ("@hashes", stale.ToArray())), ct)
                .ConfigureAwait(false);
        }

        return found;
    }

    public Task SaveTranslationsAsync(IReadOnlyList<(string Hash, string English, int Chars)> items, DateTimeOffset now, CancellationToken ct = default) =>
        items.Count == 0
            ? Task.CompletedTask
            : WriteAsync((connection, transaction) =>
            {
                foreach (var (hash, english, chars) in items)
                {
                    Execute(connection, transaction, """
                        INSERT INTO translation (hash, english, chars, created_utc, used_utc) VALUES (@hash, @english, @chars, @now, @now)
                        ON CONFLICT (hash) DO UPDATE SET english = EXCLUDED.english, used_utc = EXCLUDED.used_utc
                        """, ("@hash", hash), ("@english", english), ("@chars", chars), ("@now", now));
                }

                return 0;
            }, ct);
}
