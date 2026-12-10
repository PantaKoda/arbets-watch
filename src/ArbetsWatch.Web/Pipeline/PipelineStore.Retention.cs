using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace ArbetsWatch.Web.Pipeline;

public sealed partial class PipelineStore
{
    /// <summary>Repost fingerprints outlive the longest repost window a profile can ask for (365 days).</summary>
    public static readonly TimeSpan FingerprintRetention = TimeSpan.FromDays(400);

    private static readonly TimeSpan ClaimRetention = TimeSpan.FromDays(2);

    public Task<RetentionPolicy> GetRetentionAsync(CancellationToken ct = default) =>
        ReadAsync(connection =>
            GetMeta(connection, null, MetaKeys.Retention) is { } json && JsonSerializer.Deserialize<RetentionPolicy>(json, StoredJson) is { IsValid: true } policy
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
        ReadAsync(connection =>
        {
            var seq = ParseLong(GetMeta(connection, null, MetaKeys.Seq)) ?? 0;
            var exported = ParseLong(GetMeta(connection, null, MetaKeys.ExportSeq)) ?? 0;
            var at = ParseLong(GetMeta(connection, null, MetaKeys.ExportUtc));
            return (seq, exported, at is { } ms ? FromMs(ms) : (DateTimeOffset?)null, ParseLong(GetMeta(connection, null, MetaKeys.ExportBytes)));
        }, ct);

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
    /// What <see cref="PruneAsync"/> would remove now. Rows changed since the last completed export are held back unless
    /// <paramref name="includeUnexported"/>; <see cref="PrunePlan.HeldBackUnexported"/> counts them.
    /// </summary>
    public Task<PrunePlan> PlanPruneAsync(RetentionPolicy policy, DateTimeOffset now, bool includeUnexported, CancellationToken ct = default) =>
        ReadAsync(connection => Plan(connection, null, policy, now, includeUnexported), ct);

    /// <summary>Removes what the plan lists, in one transaction, then gives the space back to the file system.</summary>
    public async Task<PrunePlan> PruneAsync(RetentionPolicy policy, DateTimeOffset now, bool includeUnexported, CancellationToken ct = default)
    {
        var done = await WriteAsync((connection, transaction) =>
        {
            var plan = Plan(connection, transaction, policy, now, includeUnexported);
            var (gate, parameters) = Gate(connection, transaction, policy, now, includeUnexported);
            foreach (var (_, predicate) in RowClasses())
            {
                Execute(connection, transaction, $"DELETE FROM candidate WHERE ({predicate}){gate}", parameters);
            }

            Execute(connection, transaction, $"""
                UPDATE candidate SET description = NULL, requirements = NULL, text_dropped_utc = $now
                WHERE ({TextPredicate})
                """, parameters);
            Execute(connection, transaction, $"DELETE FROM correction WHERE created_utc < $correctionBefore{gate}", parameters);
            Execute(connection, transaction, "DELETE FROM fingerprint WHERE at_utc < $fingerprintBefore", parameters);
            Execute(connection, transaction, "DELETE FROM claim WHERE created_utc < $claimBefore", parameters);
            SetMeta(connection, transaction, MetaKeys.LastPruneUtc, Invariant(Ms(now)));
            return plan;
        }, ct).ConfigureAwait(false);

        await ReclaimSpaceAsync(ct).ConfigureAwait(false);
        return done;
    }

    private const string TextPredicate =
        "description IS NOT NULL AND state IN ('rejected', 'skipped', 'ready', 'applied') AND state_utc < $textBefore";

    private static IEnumerable<(string Name, string Predicate)> RowClasses() =>
    [
        ("dropped", "state IN ('filtered', 'duplicate') AND state_utc < $droppedBefore"),
        ("rejected", "state IN ('rejected', 'skipped') AND state_utc < $rejectedBefore"),
        ("unpublished", "state IN ('pending', 'new', 'shortlisted') AND unpublished_utc < $unpublishedBefore"),
        ("applied", "state = 'applied' AND state_utc < $appliedBefore"),
    ];

    private static PrunePlan Plan(SqliteConnection connection, SqliteTransaction? transaction, RetentionPolicy policy, DateTimeOffset now, bool includeUnexported)
    {
        var (gate, parameters) = Gate(connection, transaction, policy, now, includeUnexported);
        var rows = RowClasses().ToDictionary(c => c.Name, c => (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE ({c.Predicate}){gate}", parameters));
        var heldBack = 0;
        if (!includeUnexported)
        {
            var all = RowClasses().Select(c => $"({c.Predicate})");
            heldBack = (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE ({string.Join(" OR ", all)}) AND seq > $exportSeq", parameters) +
                       (int)Count(connection, transaction, "SELECT COUNT(*) FROM correction WHERE created_utc < $correctionBefore AND seq > $exportSeq", parameters);
        }

        return new PrunePlan(
            rows["dropped"],
            rows["rejected"],
            rows["unpublished"],
            rows["applied"],
            (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE {TextPredicate}", parameters),
            (int)Count(connection, transaction, $"SELECT COUNT(*) FROM correction WHERE created_utc < $correctionBefore{gate}", parameters),
            (int)Count(connection, transaction, "SELECT COUNT(*) FROM fingerprint WHERE at_utc < $fingerprintBefore", parameters),
            heldBack);
    }

    private static (string Gate, (string, object?)[] Parameters) Gate(
        SqliteConnection connection, SqliteTransaction? transaction, RetentionPolicy policy, DateTimeOffset now, bool includeUnexported)
    {
        var exportSeq = ParseLong(GetMeta(connection, transaction, MetaKeys.ExportSeq)) ?? 0;
        (string, object?)[] parameters =
        [
            ("$now", Ms(now)),
            ("$exportSeq", exportSeq),
            ("$droppedBefore", Ms(now.AddDays(-policy.DroppedDays))),
            ("$rejectedBefore", Ms(now.AddDays(-policy.RejectedDays))),
            ("$unpublishedBefore", Ms(now.AddDays(-policy.UnpublishedDays))),
            ("$appliedBefore", Ms(now.AddDays(-policy.AppliedRowDays))),
            ("$textBefore", Ms(now.AddDays(-policy.TextDays))),
            ("$correctionBefore", Ms(now.AddDays(-policy.CorrectionDays))),
            ("$fingerprintBefore", Ms(now - FingerprintRetention)),
            ("$claimBefore", Ms(now - ClaimRetention)),
        ];
        return (includeUnexported ? string.Empty : " AND seq <= $exportSeq", parameters);
    }

    /// <summary>Row counts per table, for the storage screen.</summary>
    public Task<IReadOnlyDictionary<string, long>> CountRowsAsync(CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, long>>(connection => new Dictionary<string, long>(StringComparer.Ordinal)
        {
            ["candidates"] = Count(connection, null, "SELECT COUNT(*) FROM candidate"),
            ["withText"] = Count(connection, null, "SELECT COUNT(*) FROM candidate WHERE description IS NOT NULL"),
            ["applied"] = Count(connection, null, "SELECT COUNT(*) FROM applied_log"),
            ["corrections"] = Count(connection, null, "SELECT COUNT(*) FROM correction"),
            ["fingerprints"] = Count(connection, null, "SELECT COUNT(*) FROM fingerprint"),
            ["profileVersions"] = Count(connection, null, "SELECT COUNT(*) FROM profile_version"),
        }, ct);

    private static long? ParseLong(string? text) =>
        long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value) ? value : null;
}
