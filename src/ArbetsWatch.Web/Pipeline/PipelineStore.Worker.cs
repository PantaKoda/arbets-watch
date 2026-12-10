using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace ArbetsWatch.Web.Pipeline;

public sealed partial class PipelineStore
{
    /// <summary>How long a claimed ad stays with a worker before it goes back to where it was.</summary>
    public static readonly TimeSpan LeaseTime = TimeSpan.FromMinutes(20);

    /// <summary>
    /// Returns every ad whose lease has run out to the state it was claimed from: a worker that went offline simply gets
    /// it again later (or another one does).
    /// </summary>
    public Task<int> ExpireLeasesAsync(DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) => ExpireLeases(connection, transaction, now), ct);

    private static int ExpireLeases(SqliteConnection connection, SqliteTransaction transaction, DateTimeOffset now) =>
        Execute(connection, transaction, """
            UPDATE candidate SET state = lease_state, state_utc = $now, lease_state = NULL, lease_until_utc = NULL, lease_claim = NULL
            WHERE lease_until_utc IS NOT NULL AND lease_until_utc <= $now AND state IN ('triaging', 'generating') AND lease_state IS NOT NULL
            """, ("$now", Ms(now)));

    /// <summary>
    /// Claims up to <paramref name="max"/> ads for a worker: unrated new ads for <c>triage</c>, approved ads with details
    /// for <c>documents</c>. Nearest deadline first. The same <paramref name="claimId"/> again returns the ads that claim
    /// still holds instead of claiming more, so a retried request is harmless.
    /// </summary>
    public Task<IReadOnlyList<Candidate>> ClaimAsync(string scope, string claimId, int max, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync<IReadOnlyList<Candidate>>((connection, transaction) =>
        {
            ExpireLeases(connection, transaction, now);
            var (from, to) = scope == "triage" ? (States.New, States.Triaging) : (States.Approved, States.Generating);

            if (Scalar(connection, transaction, "SELECT ad_ids FROM claim WHERE claim_id = $claim AND scope = $scope", ("$claim", claimId), ("$scope", scope)) is string existing)
            {
                var ids = JsonSerializer.Deserialize<List<string>>(existing) ?? [];
                return [.. ids.Select(id => ReadCandidate(connection, transaction, id)).OfType<Candidate>().Where(c => c.State == to && c.LeaseUntilUtc > now)];
            }

            var extra = scope == "triage" ? "AND rating IS NULL" : "AND doc_status IS NULL";
            using var select = Command(connection, transaction, $"""
                SELECT ad_id FROM candidate
                WHERE state = $from AND details_status <> 'pending' AND unpublished_utc IS NULL {extra}
                ORDER BY COALESCE(deadline_utc, last_publication_utc, 9223372036854775807), state_utc, ad_id
                LIMIT $max
                """, ("$from", from), ("$max", max));
            var claimed = ReadStrings(select);
            var until = now + LeaseTime;
            foreach (var id in claimed)
            {
                Execute(connection, transaction, """
                    UPDATE candidate SET state = $to, lease_state = $from, lease_until_utc = $until, lease_claim = $claim
                    WHERE ad_id = $id
                    """, ("$id", id), ("$to", to), ("$from", from), ("$until", Ms(until)), ("$claim", claimId));
            }

            Execute(connection, transaction, "INSERT INTO claim (claim_id, scope, created_utc, ad_ids) VALUES ($claim, $scope, $now, $ids)",
                ("$claim", claimId), ("$scope", scope), ("$now", Ms(now)), ("$ids", JsonSerializer.Serialize(claimed)));
            return [.. claimed.Select(id => ReadCandidate(connection, transaction, id)!)];
        }, ct);

    /// <summary>
    /// Stores ratings. The first rating of an ad wins: the same rating again is <c>unchanged</c>, a different one is a
    /// <c>conflict</c> and changes nothing. A rating moves the ad only while it is new or being rated
    /// (strong/possible → shortlisted, no → rejected); if the owner already acted on it, the rating is kept for
    /// information (<c>stored</c>) and the state stays.
    /// </summary>
    public Task<IReadOnlyList<ItemResult>> RateAsync(IReadOnlyList<RatingInput> ratings, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync<IReadOnlyList<ItemResult>>((connection, transaction) =>
        {
            ExpireLeases(connection, transaction, now);
            var results = new List<ItemResult>(ratings.Count);
            foreach (var rating in ratings)
            {
                var gaps = JsonSerializer.Serialize(rating.Gaps, StoredJson);
                if (ReadCandidate(connection, transaction, rating.Id) is not { } c)
                {
                    results.Add(new(rating.Id, "unknown"));
                    continue;
                }

                if (c.Rating is not null)
                {
                    var same = c.Rating == rating.Verdict && c.RatingReason == rating.Reason && c.RatingGaps.SequenceEqual(rating.Gaps, StringComparer.Ordinal);
                    results.Add(new(rating.Id, same ? "unchanged" : "conflict"));
                    continue;
                }

                var seq = NextSeq(connection, transaction);
                Execute(connection, transaction,
                    "UPDATE candidate SET rating = $verdict, rating_reason = $reason, rating_gaps = $gaps, rated_utc = $now, seq = $seq WHERE ad_id = $id",
                    ("$id", rating.Id), ("$verdict", rating.Verdict), ("$reason", rating.Reason), ("$gaps", gaps), ("$now", Ms(now)), ("$seq", seq));

                if (c.State is States.New or States.Triaging)
                {
                    var to = rating.Verdict == Ratings.No ? States.Rejected : States.Shortlisted;
                    Execute(connection, transaction, """
                        UPDATE candidate SET state = $to, state_utc = $now, lease_state = NULL, lease_until_utc = NULL, lease_claim = NULL
                        WHERE ad_id = $id
                        """, ("$id", rating.Id), ("$to", to), ("$now", Ms(now)));
                    results.Add(new(rating.Id, "applied"));
                }
                else
                {
                    results.Add(new(rating.Id, "stored"));
                }
            }

            return results;
        }, ct);

    /// <summary>
    /// A worker's report on an approved ad's papers. <c>ready</c> moves it to Ready with the folder name; <c>failed</c>
    /// returns it to approved with the note, and it isn't claimed again until the owner chooses "Try again".
    /// </summary>
    public Task<ItemResult> ReportDocumentsAsync(string id, string status, string? folder, string? note, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            ExpireLeases(connection, transaction, now);
            if (ReadCandidate(connection, transaction, id) is not { } c)
            {
                return new ItemResult(id, "unknown");
            }

            if (c.DocStatus == status && c.DocFolder == folder && c.DocNote == note)
            {
                return new ItemResult(id, "unchanged");
            }

            var seq = NextSeq(connection, transaction);
            var active = c.State is States.Generating or States.Approved;
            var to = !active ? c.State : status == "ready" ? States.Ready : States.Approved;
            Execute(connection, transaction, """
                UPDATE candidate SET doc_status = $status, doc_folder = $folder, doc_note = $note, doc_utc = $now, seq = $seq,
                    state = $to, state_utc = CASE WHEN state = $to THEN state_utc ELSE $now END,
                    lease_state = CASE WHEN $active = 1 THEN NULL ELSE lease_state END,
                    lease_until_utc = CASE WHEN $active = 1 THEN NULL ELSE lease_until_utc END,
                    lease_claim = CASE WHEN $active = 1 THEN NULL ELSE lease_claim END
                WHERE ad_id = $id
                """,
                ("$id", id), ("$status", status), ("$folder", folder), ("$note", note), ("$now", Ms(now)), ("$seq", seq), ("$to", to),
                ("$active", active ? 1 : 0));
            return new ItemResult(id, active ? "applied" : "stored");
        }, ct);
}
