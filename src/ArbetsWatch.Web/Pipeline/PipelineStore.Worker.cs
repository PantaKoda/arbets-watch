using System.Text.Json;
using Npgsql;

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

    private static int ExpireLeases(NpgsqlConnection connection, NpgsqlTransaction transaction, DateTimeOffset now) =>
        Execute(connection, transaction, """
            UPDATE candidate SET state = lease_state, state_utc = @now, lease_state = NULL, lease_until_utc = NULL, lease_claim = NULL
            WHERE lease_until_utc IS NOT NULL AND lease_until_utc <= @now AND state IN ('triaging', 'generating') AND lease_state IS NOT NULL
            """, ("@now", (now)));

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

            if (Scalar(connection, transaction, "SELECT ad_ids::text FROM claim WHERE claim_id = @claim AND scope = @scope", ("@claim", claimId), ("@scope", scope)) is string existing)
            {
                var ids = JsonSerializer.Deserialize<List<string>>(existing) ?? [];
                return [.. ids.Select(id => ReadCandidate(connection, transaction, id)).OfType<Candidate>().Where(c => c.State == to && c.LeaseUntilUtc > now)];
            }

            var extra = scope == "triage" ? "AND rating IS NULL" : "AND doc_status IS NULL";
            using var select = Command(connection, transaction, $"""
                SELECT ad_id FROM candidate
                WHERE state = @from AND details_status <> 'pending' AND unpublished_utc IS NULL {extra}
                ORDER BY COALESCE(deadline_utc, last_publication_utc) NULLS LAST, state_utc, ad_id
                LIMIT @max
                """, ("@from", from), ("@max", max));
            var claimed = ReadStrings(select);
            var until = now + LeaseTime;
            foreach (var id in claimed)
            {
                Execute(connection, transaction, """
                    UPDATE candidate SET state = @to, lease_state = @from, lease_until_utc = @until, lease_claim = @claim
                    WHERE ad_id = @id
                    """, ("@id", id), ("@to", to), ("@from", from), ("@until", (until)), ("@claim", claimId));
            }

            Execute(connection, transaction, "INSERT INTO claim (claim_id, scope, created_utc, ad_ids) VALUES (@claim, @scope, @now, @ids)",
                ("@claim", claimId), ("@scope", scope), ("@now", (now)), ("@ids", Json(JsonSerializer.Serialize(claimed))));
            return [.. claimed.Select(id => ReadCandidate(connection, transaction, id)!)];
        }, ct);

    /// <summary>
    /// Stores ratings; every one is kept, and the candidate shows the latest. One model rates an ad once per preference
    /// text version: the same rating again is <c>unchanged</c>, a different one a <c>conflict</c> that changes nothing. A
    /// rating takes an ad out of new or triaging into shortlisted (<c>applied</c>), whatever the verdict: hiding is decided
    /// when listing, by the owner's setting. Otherwise the rating is kept for information (<c>stored</c>).
    /// A preference version that doesn't exist is <c>unknown-preference</c>.
    /// </summary>
    public Task<IReadOnlyList<ItemResult>> RateAsync(IReadOnlyList<RatingInput> ratings, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync<IReadOnlyList<ItemResult>>((connection, transaction) =>
        {
            ExpireLeases(connection, transaction, now);
            var latestPreference = (int)Count(connection, transaction, "SELECT COALESCE(MAX(version), 0) FROM preference_version");
            var results = new List<ItemResult>(ratings.Count);
            foreach (var rating in ratings)
            {
                var gaps = JsonSerializer.Serialize(rating.Gaps, StoredJson);
                if (ReadCandidate(connection, transaction, rating.Id) is not { } c)
                {
                    results.Add(new(rating.Id, "unknown"));
                    continue;
                }

                if (rating.PreferenceVersion > latestPreference)
                {
                    results.Add(new(rating.Id, "unknown-preference"));
                    continue;
                }

                using (var existing = Command(connection, transaction, """
                    SELECT verdict, score, reason, gaps::text FROM rating WHERE ad_id = @id AND model = @model AND preference_version = @version
                    """, ("@id", rating.Id), ("@model", rating.Model), ("@version", rating.PreferenceVersion)))
                using (var r = existing.ExecuteReader())
                {
                    if (r.Read())
                    {
                        var same = r.GetString(0) == rating.Verdict && r.GetInt32(1) == rating.Score && r.GetString(2) == rating.Reason &&
                                   (JsonSerializer.Deserialize<List<string>>(r.GetString(3), StoredJson) ?? []).SequenceEqual(rating.Gaps, StringComparer.Ordinal);
                        results.Add(new(rating.Id, same ? "unchanged" : "conflict"));
                        continue;
                    }
                }

                var seq = NextSeq(connection, transaction);
                Execute(connection, transaction, """
                    INSERT INTO rating (ad_id, rated_utc, verdict, score, reason, gaps, model, preference_version, seq)
                    VALUES (@id, @now, @verdict, @score, @reason, @gaps, @model, @version, @seq)
                    """,
                    ("@id", rating.Id), ("@now", now), ("@verdict", rating.Verdict), ("@score", rating.Score), ("@reason", rating.Reason),
                    ("@gaps", Json(gaps)), ("@model", rating.Model), ("@version", rating.PreferenceVersion), ("@seq", seq));
                Execute(connection, transaction, """
                    UPDATE candidate SET rating = @verdict, rating_reason = @reason, rating_gaps = @gaps, rated_utc = @now, score = @score,
                        rating_model = @model, preference_version = @version, seq = @seq
                    WHERE ad_id = @id
                    """,
                    ("@id", rating.Id), ("@verdict", rating.Verdict), ("@reason", rating.Reason), ("@gaps", Json(gaps)), ("@now", now),
                    ("@score", rating.Score), ("@model", rating.Model), ("@version", rating.PreferenceVersion), ("@seq", seq));

                if (c.State is States.New or States.Triaging)
                {
                    Execute(connection, transaction, """
                        UPDATE candidate SET state = 'shortlisted', state_utc = @now, lease_state = NULL, lease_until_utc = NULL, lease_claim = NULL
                        WHERE ad_id = @id
                        """, ("@id", rating.Id), ("@now", now));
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
            AddSystemEvent(connection, transaction, id, status == "ready" ? "papers_ready" : "papers_failed", status == "ready" ? folder : note, now, seq);
            Execute(connection, transaction, """
                UPDATE candidate SET doc_status = @status, doc_folder = @folder, doc_note = @note, doc_utc = @now, seq = @seq,
                    redo_note = CASE WHEN @status = 'ready' AND @active THEN NULL ELSE redo_note END,
                    state = @to, state_utc = CASE WHEN state = @to THEN state_utc ELSE @now END,
                    lease_state = CASE WHEN @active THEN NULL ELSE lease_state END,
                    lease_until_utc = CASE WHEN @active THEN NULL ELSE lease_until_utc END,
                    lease_claim = CASE WHEN @active THEN NULL ELSE lease_claim END
                WHERE ad_id = @id
                """,
                ("@id", id), ("@status", status), ("@folder", folder), ("@note", note), ("@now", (now)), ("@seq", seq), ("@to", to),
                ("@active", active));
            return new ItemResult(id, active ? "applied" : "stored");
        }, ct);
}
