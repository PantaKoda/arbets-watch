using System.Globalization;
using System.Text.Json;
using Npgsql;

namespace ArbetsWatch.Web.Pipeline;

public sealed partial class PipelineStore
{
    /// <summary>Repost fingerprints outlive the longest repost window a profile can ask for (365 days).</summary>
    public static readonly TimeSpan FingerprintRetention = TimeSpan.FromDays(400);

    private static readonly TimeSpan ClaimRetention = TimeSpan.FromDays(2);

    /// <summary>A translation nobody has read for this long goes; reading it again would send it to DeepL again.</summary>
    private static readonly TimeSpan TranslationRetention = TimeSpan.FromDays(120);

    public Task<RetentionPolicy> GetRetentionAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) =>
            GetMeta(connection, transaction, MetaKeys.Retention) is { } json && JsonSerializer.Deserialize<RetentionPolicy>(json, StoredJson) is { IsValid: true } policy
                ? policy
                : new RetentionPolicy(), ct);

    public Task SetRetentionAsync(RetentionPolicy policy, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            SetMeta(connection, transaction, MetaKeys.Retention, JsonSerializer.Serialize(policy, StoredJson));
            NextSeq(connection, transaction);
            return 0;
        }, ct);

    /// <summary>The newest change number and when an export that covered it completed (null: never).</summary>
    public Task<(long Seq, long ExportedSeq, DateTimeOffset? ExportedUtc, long? ExportBytes)> ExportMarkAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => ExportMark(connection, transaction), ct);

    internal static (long Seq, long ExportedSeq, DateTimeOffset? ExportedUtc, long? ExportBytes) ExportMark(NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var seq = ParseLong(GetMeta(connection, transaction, MetaKeys.Seq)) ?? 0;
        var exported = ParseLong(GetMeta(connection, transaction, MetaKeys.ExportSeq)) ?? 0;
        var at = ParseLong(GetMeta(connection, transaction, MetaKeys.ExportUtc));
        return (seq, exported, at is { } ms ? FromMs(ms) : null, ParseLong(GetMeta(connection, transaction, MetaKeys.ExportBytes)));
    }

    /// <summary>An export that covered every change up to <paramref name="seq"/> was delivered completely.</summary>
    public Task MarkExportedAsync(long seq, long bytes, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var current = ParseLong(GetMeta(connection, transaction, MetaKeys.ExportSeq)) ?? 0;
            SetMeta(connection, transaction, MetaKeys.ExportSeq, Invariant(Math.Max(current, seq)));
            SetMeta(connection, transaction, MetaKeys.ExportUtc, Invariant(Ms(now)));
            SetMeta(connection, transaction, MetaKeys.ExportBytes, Invariant(bytes));
            return 0;
        }, ct);

    /// <summary>
    /// What <see cref="PruneAsync"/> would remove now. Only ads the owner never acted on are ever removed; rows changed
    /// since the last completed export are held back unless <paramref name="includeUnexported"/>, and
    /// <see cref="PrunePlan.HeldBackUnexported"/> counts them.
    /// </summary>
    public Task<PrunePlan> PlanPruneAsync(RetentionPolicy policy, DateTimeOffset now, bool includeUnexported, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => Plan(connection, transaction, policy, now, includeUnexported), ct);

    /// <summary>Removes what the plan lists, in one transaction. Postgres hands the space back by itself (autovacuum).</summary>
    public Task<PrunePlan> PruneAsync(RetentionPolicy policy, DateTimeOffset now, bool includeUnexported, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var plan = Plan(connection, transaction, policy, now, includeUnexported);
            var (gate, parameters) = Gate(connection, transaction, policy, now, includeUnexported);
            foreach (var (_, predicate) in RowClasses())
            {
                Execute(connection, transaction, $"DELETE FROM candidate WHERE ({predicate}){gate}", parameters);
            }

            Execute(connection, transaction, "DELETE FROM fingerprint WHERE at_utc < @fingerprintBefore", parameters);
            Execute(connection, transaction, "DELETE FROM claim WHERE created_utc < @claimBefore", parameters);
            Execute(connection, transaction, "DELETE FROM translation WHERE used_utc < @translationBefore", parameters);
            SetMeta(connection, transaction, MetaKeys.LastPruneUtc, Invariant(Ms(now)));
            return plan;
        }, ct);

    /// <summary>
    /// The two kinds of row that go: ads the rules dropped, and ads that sat in To review untouched until they were no
    /// longer published. Anything the owner acted on (prepare, skip, applied, keep, a history entry) is the data set and stays.
    /// </summary>
    private static IEnumerable<(string Name, string Predicate)> RowClasses() =>
    [
        ("dropped", "acted_utc IS NULL AND state IN ('filtered', 'duplicate') AND state_utc < @droppedBefore"),
        ("unpublished", "acted_utc IS NULL AND state IN ('pending', 'new', 'shortlisted', 'rejected') AND unpublished_utc < @unpublishedBefore"),
    ];

    private static PrunePlan Plan(NpgsqlConnection connection, NpgsqlTransaction transaction, RetentionPolicy policy, DateTimeOffset now, bool includeUnexported)
    {
        var (gate, parameters) = Gate(connection, transaction, policy, now, includeUnexported);
        var rows = RowClasses().ToDictionary(c => c.Name, c => (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE ({c.Predicate}){gate}", parameters));
        var heldBack = 0;
        if (!includeUnexported)
        {
            var all = RowClasses().Select(c => $"({c.Predicate})");
            heldBack = (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE ({string.Join(" OR ", all)}) AND seq > @exportSeq", parameters);
        }

        return new PrunePlan(
            rows["dropped"],
            rows["unpublished"],
            (int)Count(connection, transaction, "SELECT COUNT(*) FROM fingerprint WHERE at_utc < @fingerprintBefore", parameters),
            heldBack);
    }

    private static (string Gate, (string, object?)[] Parameters) Gate(
        NpgsqlConnection connection, NpgsqlTransaction transaction, RetentionPolicy policy, DateTimeOffset now, bool includeUnexported)
    {
        var exportSeq = ParseLong(GetMeta(connection, transaction, MetaKeys.ExportSeq)) ?? 0;
        (string, object?)[] parameters =
        [
            ("@exportSeq", exportSeq),
            ("@droppedBefore", now.AddDays(-policy.DroppedDays)),
            ("@unpublishedBefore", now.AddDays(-policy.UnpublishedDays)),
            ("@fingerprintBefore", now - FingerprintRetention),
            ("@claimBefore", now - ClaimRetention),
            ("@translationBefore", now - TranslationRetention),
        ];
        return (includeUnexported ? string.Empty : " AND seq <= @exportSeq", parameters);
    }

    /// <summary>Row counts per table, for the storage screen.</summary>
    public Task<IReadOnlyDictionary<string, long>> CountRowsAsync(CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, long>>((connection, transaction) => new Dictionary<string, long>(StringComparer.Ordinal)
        {
            ["candidates"] = Count(connection, transaction, "SELECT COUNT(*) FROM candidate"),
            ["actedOn"] = Count(connection, transaction, "SELECT COUNT(*) FROM candidate WHERE acted_utc IS NOT NULL"),
            ["withText"] = Count(connection, transaction, "SELECT COUNT(*) FROM candidate WHERE description IS NOT NULL"),
            ["applied"] = Count(connection, transaction, "SELECT COUNT(*) FROM applied_log"),
            ["corrections"] = Count(connection, transaction, "SELECT COUNT(*) FROM correction"),
            ["fingerprints"] = Count(connection, transaction, "SELECT COUNT(*) FROM fingerprint"),
            ["profileVersions"] = Count(connection, transaction, "SELECT COUNT(*) FROM profile_version"),
            ["translations"] = Count(connection, transaction, "SELECT COUNT(*) FROM translation"),
        }, ct);

    internal static long? ParseLong(string? text) =>
        long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value) ? value : null;

    internal static string Invariant(long value) => value.ToString(CultureInfo.InvariantCulture);
}
