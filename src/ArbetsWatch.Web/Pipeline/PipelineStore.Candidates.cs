using System.Globalization;
using System.Text.Json;
using ArbetsWatch.Core.Details;
using Npgsql;

namespace ArbetsWatch.Web.Pipeline;

public sealed partial class PipelineStore
{
    private const string CandidateColumns =
        "ad_id, origin, added_utc, first_seen_utc, published_utc, last_publication_utc, deadline_utc, headline, employer, org_number, " +
        "place, worktime, url, country_id, region_id, municipality_id, worktime_id, occupation_id, occupation_label, group_id, group_label, " +
        "field_id, field_label, employment_type_id, employment_type_label, duration_id, duration_label, driving_licence, experience, " +
        "description, requirements::text, text_dropped_utc, details_status, details_attempts, state, state_utc, lease_until_utc, undo_state, " +
        "decision, decision_rule, decision_reason, decision_version, duplicate_of, corrected_utc, rating, rating_reason, rating_gaps::text, rated_utc, " +
        "doc_status, doc_folder, doc_note, doc_utc, applied_utc, unpublished_utc, seq, acted_utc, " +
        "score, rating_model, preference_version, how_to_apply::text, redo_note, check_label, matched_searches::text";

    /// <summary>Retry delays for a details fetch that failed or found nothing yet (JobSearch can lag the stream a little).</summary>
    private static readonly TimeSpan[] DetailsBackoff =
        [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(15), TimeSpan.FromMinutes(30), TimeSpan.FromHours(1), TimeSpan.FromHours(2)];

    private static readonly JsonSerializerOptions StoredJson = new(JsonSerializerDefaults.Web);

    // ---- Intake -----------------------------------------------------------------------------------------

    /// <summary>Adds ads as pending candidates. An ad already in the pipeline is left as it is, so feeding twice changes nothing.</summary>
    public Task<int> InsertCandidatesAsync(IReadOnlyList<NewCandidate> ads, string origin, DateTimeOffset now, CancellationToken ct = default) =>
        InsertCandidatesAsync(ads, origin, now, null, ct);

    /// <summary>
    /// As above, with the instant each ad's details fall due: details are fetched in that order, so an earlier instant
    /// puts an ad ahead of the queue (a bring-in fetches the ads likely to be kept first). Null means now.
    /// </summary>
    public Task<int> InsertCandidatesAsync(IReadOnlyList<NewCandidate> ads, string origin, DateTimeOffset now, Func<NewCandidate, DateTimeOffset>? detailsDue,
        CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var inserted = 0;
            foreach (var ad in ads)
            {
                inserted += Insert(connection, transaction, ad, origin, States.Pending, now, detailsDue?.Invoke(ad));
            }

            return inserted;
        }, ct);

    /// <summary>Moves an ad still waiting for its details to the front of the queue. False when it isn't waiting.</summary>
    public Task<bool> HurryDetailsAsync(string id, DateTimeOffset front, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) => Execute(connection, transaction,
            "UPDATE candidate SET details_next_utc = @front WHERE ad_id = @id AND details_status = 'pending' AND details_next_utc > @front",
            ("@id", id), ("@front", front)) == 1
            || ReadCandidate(connection, transaction, id) is { DetailsStatus: "pending" }, ct);

    /// <summary>
    /// How many ads of the bring-in that started at <paramref name="started"/> still wait for their details, and how many
    /// of those were queued first as likely to be kept (due before the start).
    /// </summary>
    public Task<(int Left, int LikelyLeft)> BringInLeftAsync(DateTimeOffset started, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) =>
        {
            using var command = Command(connection, transaction, """
                SELECT COUNT(*), COUNT(*) FILTER (WHERE details_next_utc < @from) FROM candidate
                WHERE origin = 'backfill' AND details_status = 'pending' AND added_utc BETWEEN @from AND @to
                """, ("@from", started.AddMilliseconds(-1)), ("@to", started.AddMilliseconds(1)));
            using var reader = command.ExecuteReader();
            reader.Read();
            return ((int)reader.GetInt64(0), (int)reader.GetInt64(1));
        }, ct);

    /// <summary>
    /// "Prepare papers" from the full ad list. A new ad goes straight to approved (its details are fetched before a worker
    /// can claim it); one already in the pipeline is approved from wherever it is, as the Prepare action would.
    /// </summary>
    public Task<ActionResult> PrepareFromListAsync(NewCandidate ad, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            if (Insert(connection, transaction, ad, "manual", States.Approved, now) == 1)
            {
                Execute(connection, transaction,
                    "UPDATE candidate SET decision = 'manual', decision_rule = 'manual', decision_reason = 'Added by you from the full ad list.', acted_utc = @now WHERE ad_id = @id",
                    ("@id", ad.Id), ("@now", now));
                RecordDecision(connection, transaction, ad.Id, "prepare", "none", States.Approved, null, null, now, NextSeq(connection, transaction));
                return ActionResult.Done;
            }

            return Act(connection, transaction, ad.Id, "prepare", now);
        }, ct);

    private static int Insert(NpgsqlConnection connection, NpgsqlTransaction transaction, NewCandidate ad, string origin, string state, DateTimeOffset now,
        DateTimeOffset? detailsDue = null) =>
        Execute(connection, transaction, """
            INSERT INTO candidate (ad_id, origin, added_utc, first_seen_utc, published_utc, last_publication_utc, headline, employer, place,
                worktime, url, country_id, region_id, municipality_id, worktime_id, details_status, details_next_utc, state, state_utc, seq)
            VALUES (@id, @origin, @now, @firstSeen, @published, @last, @headline, @employer, @place, @worktime, @url, @country, @region,
                @municipality, @worktimeId, 'pending', @due, @state, @now, @seq)
            ON CONFLICT (ad_id) DO NOTHING
            """,
            ("@id", ad.Id), ("@origin", origin), ("@now", (now)), ("@firstSeen", (ad.FirstSeenUtc)), ("@published", (ad.PublishedUtc)),
            ("@last", (ad.LastPublicationUtc)), ("@headline", Cap(ad.Headline, 300)), ("@employer", Cap(ad.Employer, 200)),
            ("@place", Cap(ad.Place, 200)), ("@worktime", Cap(ad.Worktime, 80)), ("@url", Cap(ad.Url, 500)), ("@country", ad.CountryId),
            ("@region", ad.RegionId), ("@municipality", ad.MunicipalityId), ("@worktimeId", ad.WorktimeId), ("@state", state),
            ("@due", detailsDue ?? now), ("@seq", NextSeq(connection, transaction)));

    /// <summary>Candidates whose details are due to be fetched, oldest first.</summary>
    public Task<IReadOnlyList<string>> DueForDetailsAsync(DateTimeOffset now, int limit, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<string>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction,
                """
                SELECT ad_id FROM candidate WHERE details_status = 'pending' AND details_next_utc <= @now
                ORDER BY details_next_utc, COALESCE(published_utc, first_seen_utc, added_utc), ad_id LIMIT @limit
                """,
                ("@now", (now)), ("@limit", limit));
            return ReadStrings(command);
        }, ct);

    /// <summary>
    /// Stores an ad's facts, or (with <paramref name="facts"/> null) that JobSearch never had them, and decides it with
    /// <paramref name="decide"/> if it is still pending. A fingerprint for repost detection is recorded in the same
    /// transaction, before deciding, so the decision sees every earlier ad.
    /// </summary>
    public Task<Candidate?> CompleteDetailsAsync(
        string id,
        AdFacts? facts,
        Func<Candidate, RepostLookup, RuleDecision> decide,
        int profileVersion,
        DateTimeOffset now,
        CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            if (ReadCandidate(connection, transaction, id) is not { DetailsStatus: "pending" } before)
            {
                return null;
            }

            var seq = NextSeq(connection, transaction);
            if (facts is null)
            {
                Execute(connection, transaction, "UPDATE candidate SET details_status = 'missing', details_next_utc = NULL, seq = @seq WHERE ad_id = @id",
                    ("@id", id), ("@seq", seq));
            }
            else
            {
                Execute(connection, transaction, """
                    UPDATE candidate SET
                        headline = COALESCE(@headline, headline), employer = COALESCE(@employer, employer), org_number = @org, deadline_utc = @deadline,
                        occupation_id = @oid, occupation_label = @olabel, group_id = @gid, group_label = @glabel, field_id = @fid, field_label = @flabel,
                        employment_type_id = @eid, employment_type_label = @elabel, duration_id = @did, duration_label = @dlabel,
                        driving_licence = @licence, experience = @experience, description = @description, requirements = @requirements,
                        how_to_apply = @how, details_status = 'ok', details_next_utc = NULL, seq = @seq
                    WHERE ad_id = @id
                    """,
                    ("@id", id), ("@seq", seq), ("@headline", facts.Headline), ("@employer", facts.Employer), ("@org", facts.OrgNumber),
                    ("@deadline", (facts.ApplicationDeadline)), ("@oid", facts.Occupation?.Id), ("@olabel", facts.Occupation?.Label),
                    ("@gid", facts.OccupationGroup?.Id), ("@glabel", facts.OccupationGroup?.Label), ("@fid", facts.OccupationField?.Id),
                    ("@flabel", facts.OccupationField?.Label), ("@eid", facts.EmploymentType?.Id), ("@elabel", facts.EmploymentType?.Label),
                    ("@did", facts.Duration?.Id), ("@dlabel", facts.Duration?.Label), ("@licence", (facts.DrivingLicenceRequired)),
                    ("@experience", (facts.ExperienceRequired)), ("@description", facts.Description),
                    ("@requirements", Json(facts.Requirements.Count == 0 ? null : JsonSerializer.Serialize(facts.Requirements, StoredJson))),
                    ("@how", Json(facts.HowToApply is null ? null : JsonSerializer.Serialize(facts.HowToApply, StoredJson))));
            }

            var candidate = ReadCandidate(connection, transaction, id)!;
            RecordFingerprint(connection, transaction, candidate);
            if (before.State == States.Pending)
            {
                var decision = decide(candidate, Reposts(connection, transaction));
                ApplyDecision(connection, transaction, id, decision, profileVersion, now, seq, onlyFrom: [States.Pending]);
            }

            return ReadCandidate(connection, transaction, id);
        }, ct);

    /// <summary>A fetch failed (or found nothing yet): try again later, or give up and decide on the cache fields alone.</summary>
    public Task<bool> DetailsAttemptFailedAsync(string id, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var attempts = Count(connection, transaction, "SELECT details_attempts FROM candidate WHERE ad_id = @id AND details_status = 'pending'", ("@id", id));
            var giveUp = attempts >= DetailsBackoff.Length;
            if (!giveUp)
            {
                Execute(connection, transaction,
                    "UPDATE candidate SET details_attempts = details_attempts + 1, details_next_utc = @next WHERE ad_id = @id",
                    ("@id", id), ("@next", (now + DetailsBackoff[(int)attempts])));
            }

            return giveUp;
        }, ct);

    private static void RecordFingerprint(NpgsqlConnection connection, NpgsqlTransaction transaction, Candidate candidate)
    {
        if (candidate.OrgNumber is not { } org)
        {
            return;
        }

        Execute(connection, transaction, """
            INSERT INTO fingerprint (ad_id, org_number, headline_key, at_utc) VALUES (@id, @org, @key, @at)
            ON CONFLICT (ad_id) DO UPDATE SET org_number = excluded.org_number, headline_key = excluded.headline_key, at_utc = excluded.at_utc
            """,
            ("@id", candidate.Id), ("@org", org), ("@key", RuleEngine.HeadlineKey(candidate.Headline)),
            ("@at", (candidate.PublishedUtc ?? candidate.FirstSeenUtc ?? candidate.AddedUtc)));
    }

    /// <summary>The earliest other ad with the same employer and title key, at or before <c>when</c>; ties go to the lower ID.</summary>
    internal static RepostLookup Reposts(NpgsqlConnection connection, NpgsqlTransaction? transaction) =>
        (adId, org, key, from, when) =>
        {
            using var command = Command(connection, transaction, """
                SELECT ad_id, at_utc FROM fingerprint
                WHERE org_number = @org AND headline_key = @key AND ad_id <> @id AND at_utc >= @from
                  AND (at_utc < @when OR (at_utc = @when AND ad_id < @id))
                ORDER BY at_utc, ad_id LIMIT 1
                """,
                ("@org", org), ("@key", key), ("@id", adId), ("@from", (from)), ("@when", (when)));
            using var reader = command.ExecuteReader();
            return reader.Read() ? new RepostMatch(reader.GetString(0), reader.GetFieldValue<DateTimeOffset>(1)) : null;
        };

    private static bool ApplyDecision(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        string id,
        RuleDecision decision,
        int profileVersion,
        DateTimeOffset now,
        long seq,
        IReadOnlyList<string> onlyFrom)
    {
        var state = decision.Verdict switch
        {
            Verdict.Kept => States.New,
            Verdict.Duplicate => States.Duplicate,
            _ => States.Filtered,
        };
        var parameters = new List<(string, object?)>
        {
            ("@id", id), ("@state", state), ("@decision", decision.Verdict.ToString().ToLowerInvariant()), ("@rule", decision.Rule),
            ("@reason", decision.Reason), ("@version", profileVersion), ("@dup", decision.DuplicateOf), ("@now", (now)), ("@seq", seq),
            ("@from", onlyFrom.ToArray()),
            ("@matched", Json(decision.Matched.Count == 0 ? null : JsonSerializer.Serialize(decision.Matched, StoredJson))),
        };
        return Execute(connection, transaction, $"""
            UPDATE candidate SET
                state = @state, state_utc = CASE WHEN state = @state THEN state_utc ELSE @now END,
                decision = @decision, decision_rule = @rule, decision_reason = @reason, decision_version = @version, duplicate_of = @dup, seq = @seq,
                matched_searches = @matched
            WHERE ad_id = @id AND state = ANY(@from)
            """, [.. parameters]) == 1;
    }

    // ---- Re-evaluation ----------------------------------------------------------------------------------

    /// <summary>Candidates with known details (or known to have none) published, or first seen, at or after <paramref name="since"/>.</summary>
    public Task<IReadOnlyList<Candidate>> ListDecidableAsync(DateTimeOffset since, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<Candidate>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, $"""
                SELECT {CandidateColumns} FROM candidate
                WHERE details_status <> 'pending' AND COALESCE(published_utc, first_seen_utc, added_utc) >= @since
                ORDER BY COALESCE(published_utc, first_seen_utc, added_utc), ad_id
                """, ("@since", (since)));
            return ReadCandidates(command);
        }, ct);

    /// <summary>
    /// Decides every candidate of <see cref="ListDecidableAsync"/> with <paramref name="decide"/>, changing nothing: the
    /// rules screen's preview. Repost lookups read the same fingerprints the re-run reads.
    /// </summary>
    public Task<IReadOnlyList<(Candidate Candidate, RuleDecision Decision)>> EvaluateAsync(
        DateTimeOffset since,
        Func<Candidate, RepostLookup, RuleDecision> decide,
        CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<(Candidate, RuleDecision)>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, $"""
                SELECT {CandidateColumns} FROM candidate
                WHERE details_status <> 'pending' AND COALESCE(published_utc, first_seen_utc, added_utc) >= @since
                ORDER BY COALESCE(published_utc, first_seen_utc, added_utc), ad_id
                """, ("@since", (since)));
            var lookup = Reposts(connection, transaction);
            return [.. ReadCandidates(command).Select(c => (c, decide(c, lookup)))];
        }, ct);

    /// <summary>Candidates still waiting for their details, published (or first seen) at or after <paramref name="since"/>.</summary>
    public Task<IReadOnlyList<Candidate>> ListPendingAsync(DateTimeOffset since, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<Candidate>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, $"""
                SELECT {CandidateColumns} FROM candidate
                WHERE details_status = 'pending' AND COALESCE(published_utc, first_seen_utc, added_utc) >= @since
                ORDER BY COALESCE(published_utc, first_seen_utc, added_utc), ad_id
                """, ("@since", (since)));
            return ReadCandidates(command);
        }, ct);

    /// <summary>Runs <paramref name="work"/> with the repost lookup over the stored fingerprints, changing nothing.</summary>
    public Task<T> WithRepostsAsync<T>(Func<RepostLookup, T> work, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => work(Reposts(connection, transaction)), ct);

    /// <summary>Which of these IDs are already candidates.</summary>
    public Task<IReadOnlySet<string>> KnownIdsAsync(IReadOnlyCollection<string> ids, CancellationToken ct = default) =>
        ReadAsync<IReadOnlySet<string>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, "SELECT ad_id FROM candidate WHERE ad_id = ANY(@ids)", ("@ids", ids.ToArray()));
            return ReadStrings(command).ToHashSet(StringComparer.Ordinal);
        }, ct);

    /// <summary>
    /// The deliberate backfill: decides again every candidate in the window that nobody has acted on yet (new, filtered,
    /// duplicate), with the given profile. Ads rated, approved, skipped or applied keep their state.
    /// </summary>
    public Task<int> ReevaluateAsync(
        DateTimeOffset since,
        Func<Candidate, RepostLookup, RuleDecision> decide,
        int profileVersion,
        DateTimeOffset now,
        CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            using var command = Command(connection, transaction, $"""
                SELECT {CandidateColumns} FROM candidate
                WHERE details_status <> 'pending' AND state IN ('new', 'filtered', 'duplicate') AND corrected_utc IS NULL
                  AND COALESCE(published_utc, first_seen_utc, added_utc) >= @since
                ORDER BY COALESCE(published_utc, first_seen_utc, added_utc), ad_id
                """, ("@since", (since)));
            var candidates = ReadCandidates(command);
            var lookup = Reposts(connection, transaction);
            var changed = 0;
            foreach (var candidate in candidates)
            {
                var decision = decide(candidate, lookup);
                var state = decision.Verdict switch { Verdict.Kept => States.New, Verdict.Duplicate => States.Duplicate, _ => States.Filtered };
                if (state == candidate.State && decision.Reason == candidate.DecisionReason && SameSearches(decision.Matched, candidate.MatchedSearches))
                {
                    continue;
                }

                // Every reason is brought up to date; only ads that move between kept, dropped and duplicate are counted.
                if (ApplyDecision(connection, transaction, candidate.Id, decision, profileVersion, now, NextSeq(connection, transaction),
                        [States.New, States.Filtered, States.Duplicate]) && state != candidate.State)
                {
                    changed++;
                }
            }

            return changed;
        }, ct);

    private static bool SameSearches(IReadOnlyList<SearchMatch> a, IReadOnlyList<SearchMatch> b) => a.SequenceEqual(b);

    // ---- Reading ----------------------------------------------------------------------------------------

    public Task<Candidate?> GetAsync(string id, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => ReadCandidate(connection, transaction, id), ct);

    /// <summary>
    /// One tab's ads. To review: strongest rating first (a "no" last), then the highest score, then the nearest deadline,
    /// then the newest; the ads the hiding setting leaves out are in the "hidden" tab instead. Other tabs: most recently
    /// changed first.
    /// </summary>
    public Task<IReadOnlyList<Candidate>> ListTabAsync(string tab, int limit, int offset, CancellationToken ct = default, string? search = null) =>
        ReadAsync<IReadOnlyList<Candidate>>((connection, transaction) =>
        {
            var hidden = HiddenSql(ReadSettings(connection, transaction).Hide);
            var states = States.Tabs[tab];
            var filter = tab switch
            {
                "review" => $"state = ANY(@states) AND NOT {hidden}",
                "hidden" => hidden,
                _ => "state = ANY(@states)",
            };
            var order = tab is "review" or "progress" or "hidden"
                ? """
                  CASE rating WHEN 'strong' THEN 0 WHEN 'possible' THEN 1 WHEN 'no' THEN 3 ELSE 2 END, score DESC NULLS LAST,
                  CASE WHEN unpublished_utc IS NULL THEN 0 ELSE 1 END,
                  COALESCE(deadline_utc, last_publication_utc) NULLS LAST, published_utc DESC NULLS LAST, ad_id DESC
                  """
                : "state_utc DESC, ad_id DESC";

            // Only the ads one search kept: [{"id": "..."}] is contained in the recorded list when that search matched.
            if (search is not null)
            {
                filter += " AND matched_searches @> @match";
            }

            using var command = Command(connection, transaction,
                $"SELECT {CandidateColumns} FROM candidate WHERE {filter} ORDER BY {order} LIMIT @limit OFFSET @offset",
                ("@states", states), ("@limit", limit), ("@offset", offset),
                ("@match", Json(search is null ? null : JsonSerializer.Serialize(new[] { new { id = search } }))));
            return ReadCandidates(command);
        }, ct);

    /// <summary>How many ads each tab shows, with the hiding setting applied.</summary>
    public Task<IReadOnlyDictionary<string, int>> CountTabsAsync(CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, int>>((connection, transaction) =>
        {
            var hidden = HiddenSql(ReadSettings(connection, transaction).Hide);
            var counts = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var (tab, states) in States.Tabs)
            {
                var filter = tab switch
                {
                    "review" => $"state = ANY(@states) AND NOT {hidden}",
                    "hidden" => hidden,
                    _ => "state = ANY(@states)",
                };
                counts[tab] = (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE {filter}", ("@states", states));
            }

            return counts;
        }, ct);

    public Task<IReadOnlyDictionary<string, int>> CountStatesAsync(CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, int>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, "SELECT state, COUNT(*) FROM candidate GROUP BY state");
            using var reader = command.ExecuteReader();
            var counts = States.All.ToDictionary(s => s, _ => 0, StringComparer.Ordinal);
            while (reader.Read())
            {
                counts[reader.GetString(0)] = (int)reader.GetInt64(1);
            }

            return counts;
        }, ct);

    /// <summary>Occupation fields, groups, employment types and durations seen in recent candidates, with how many ads had each.</summary>
    public Task<IReadOnlyDictionary<string, IReadOnlyList<(Concept Concept, int Count)>>> ObservedConceptsAsync(DateTimeOffset since, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, IReadOnlyList<(Concept, int)>>>((connection, transaction) =>
        {
            var result = new Dictionary<string, IReadOnlyList<(Concept, int)>>(StringComparer.Ordinal);
            foreach (var (key, id, label) in new[]
            {
                ("occupationFields", "field_id", "field_label"), ("occupationGroups", "group_id", "group_label"),
                ("employmentTypes", "employment_type_id", "employment_type_label"), ("durations", "duration_id", "duration_label"),
            })
            {
                using var command = Command(connection, transaction, $"""
                    SELECT {id}, MAX({label}), COUNT(*) FROM candidate
                    WHERE {id} IS NOT NULL AND COALESCE(published_utc, first_seen_utc, added_utc) >= @since
                    GROUP BY {id} ORDER BY COUNT(*) DESC, MAX({label}) LIMIT 500
                    """, ("@since", (since)));
                using var reader = command.ExecuteReader();
                var list = new List<(Concept, int)>();
                while (reader.Read())
                {
                    list.Add((new Concept(reader.GetString(0), reader.IsDBNull(1) ? reader.GetString(0) : reader.GetString(1)), (int)reader.GetInt64(2)));
                }

                result[key] = list;
            }

            return result;
        }, ct);

    // ---- User actions -----------------------------------------------------------------------------------

    /// <summary>
    /// prepare, skip, undo, applied, keep ("should have been kept"), retry (documents failed), redo (ready papers back to be
    /// done again, with a note), reasons (skip tags on an ad already skipped) or check (a label on a hidden ad). Every one
    /// that changes something is logged in <c>decision</c>.
    /// </summary>
    public Task<ActionResult> ActAsync(string id, string action, int profileVersion, DateTimeOffset now, CancellationToken ct = default) =>
        ActAsync(id, action, ActionOptions.None, profileVersion, now, ct);

    public Task<ActionResult> ActAsync(string id, string action, ActionOptions options, int profileVersion, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) => Act(connection, transaction, id, action, now, profileVersion, options), ct);

    private static ActionResult Act(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string id, string action, DateTimeOffset now, int profileVersion = 0, ActionOptions? options = null)
    {
        options ??= ActionOptions.None;
        if (ReadCandidate(connection, transaction, id) is not { } c)
        {
            return ActionResult.NotFound;
        }

        var seq = NextSeq(connection, transaction);
        void Log(string to, IReadOnlyList<string>? reasons = null, string? note = null) =>
            RecordDecision(connection, transaction, id, action, c.State, to, reasons, note, now, seq);

        switch (action)
        {
            case "prepare":
                if (c.State is States.Approved or States.Generating or States.Ready)
                {
                    return ActionResult.Unchanged;
                }

                if (c.State is States.Applied or States.Pending)
                {
                    return ActionResult.NotAllowed;
                }

                Move(connection, transaction, id, States.Approved, c.State, now, seq, "doc_status = NULL, doc_note = NULL, redo_note = NULL");
                Log(States.Approved);
                return ActionResult.Done;

            case "skip":
                if (c.State == States.Skipped)
                {
                    return ActionResult.Unchanged;
                }

                if (c.State is not (States.New or States.Triaging or States.Shortlisted or States.Rejected or States.Approved or States.Ready))
                {
                    return ActionResult.NotAllowed;
                }

                Move(connection, transaction, id, States.Skipped, c.State, now, seq);
                Log(States.Skipped, options.Reasons, options.Note);
                return ActionResult.Done;

            case "reasons":
                // Tags added after a one-tap skip: they belong to that skip.
                if (c.State != States.Skipped)
                {
                    return ActionResult.NotAllowed;
                }

                return Execute(connection, transaction, """
                    UPDATE decision SET reasons = @reasons, note = @note, seq = @seq
                    WHERE id = (SELECT id FROM decision WHERE ad_id = @id AND action = 'skip' ORDER BY decided_utc DESC, id DESC LIMIT 1)
                    """, ("@id", id), ("@reasons", Json(JsonSerializer.Serialize(options.Reasons, StoredJson))), ("@note", options.Note), ("@seq", seq)) == 1
                    ? ActionResult.Done
                    : ActionResult.NotAllowed;

            case "applied":
                if (c.State == States.Applied)
                {
                    return ActionResult.Unchanged;
                }

                if (c.State is States.Pending or States.Filtered or States.Duplicate)
                {
                    return ActionResult.NotAllowed;
                }

                Move(connection, transaction, id, States.Applied, c.State, now, seq, "applied_utc = @now");
                Execute(connection, transaction, """
                    INSERT INTO applied_log (ad_id, applied_utc, headline, employer, url, folder, rating, seq)
                    VALUES (@id, @now, @headline, @employer, @url, @folder, @rating, @seq)
                    ON CONFLICT (ad_id) DO UPDATE SET applied_utc = excluded.applied_utc, folder = excluded.folder, seq = excluded.seq
                    """,
                    ("@id", id), ("@now", (now)), ("@headline", c.Headline), ("@employer", c.Employer), ("@url", c.Url),
                    ("@folder", c.DocFolder), ("@rating", c.Rating), ("@seq", seq));

                // The history's "applied" entry, dated today; the owner can change the date. Undo removes it (same seq).
                InsertOwnerEvent(connection, transaction, id, AppEvents.Applied, LocalDate(now), null, now, seq);
                Log(States.Applied);
                return ActionResult.Done;

            case "keep":
                if (c.State is not (States.Filtered or States.Duplicate))
                {
                    return c.CorrectedUtc is null ? ActionResult.NotAllowed : ActionResult.Unchanged;
                }

                Execute(connection, transaction, """
                    INSERT INTO correction (ad_id, created_utc, rule, reason, headline, employer, profile_version, seq)
                    VALUES (@id, @now, @rule, @reason, @headline, @employer, @version, @seq)
                    """,
                    ("@id", id), ("@now", (now)), ("@rule", c.DecisionRule), ("@reason", c.DecisionReason), ("@headline", c.Headline),
                    ("@employer", c.Employer), ("@version", c.DecisionVersion ?? profileVersion), ("@seq", seq));
                Move(connection, transaction, id, States.New, c.State, now, seq, "corrected_utc = @now");
                Log(States.New);
                return ActionResult.Done;

            case "retry":
                if (c.State != States.Approved || c.DocStatus != "failed")
                {
                    return ActionResult.NotAllowed;
                }

                Execute(connection, transaction, "UPDATE candidate SET doc_status = NULL, seq = @seq WHERE ad_id = @id", ("@id", id), ("@seq", seq));
                Log(States.Approved);
                return ActionResult.Done;

            case "redo":
                if (c.State != States.Ready || options.Note is null)
                {
                    return ActionResult.NotAllowed;
                }

                Execute(connection, transaction, """
                    UPDATE candidate SET state = 'approved', state_utc = @now, undo_state = 'ready', doc_status = NULL, redo_note = @note, seq = @seq
                    WHERE ad_id = @id
                    """, ("@id", id), ("@now", now), ("@note", options.Note), ("@seq", seq));
                Log(States.Approved, note: options.Note);
                return ActionResult.Done;

            case "check":
                if (c.State != States.Shortlisted || options.Label is not (CheckLabels.HideOk or CheckLabels.ShouldShow))
                {
                    return ActionResult.NotAllowed;
                }

                if (c.CheckLabel == options.Label)
                {
                    return ActionResult.Unchanged;
                }

                Execute(connection, transaction, """
                    UPDATE candidate SET check_label = @label, acted_utc = COALESCE(acted_utc, @now), seq = @seq WHERE ad_id = @id
                    """, ("@id", id), ("@label", options.Label), ("@now", now), ("@seq", seq));
                Log(c.State, [options.Label]);
                return ActionResult.Done;

            case "undo":
                if (c.UndoState is not { } back || c.State is States.Generating or States.Triaging)
                {
                    return ActionResult.NotAllowed;
                }

                // A leased state can't be returned to without its lease: go back to where the lease started.
                back = back switch
                {
                    States.Triaging => States.New,
                    States.Generating => States.Approved,
                    _ => back,
                };

                if (c.State == States.Applied)
                {
                    Execute(connection, transaction, "DELETE FROM applied_log WHERE ad_id = @id", ("@id", id));
                    Execute(connection, transaction, "DELETE FROM app_event WHERE ad_id = @id AND kind = 'applied' AND source = 'owner' AND seq = @seq",
                        ("@id", id), ("@seq", c.Seq));
                }

                if (c.CorrectedUtc is not null && back is States.Filtered or States.Duplicate)
                {
                    Execute(connection, transaction, "DELETE FROM correction WHERE ad_id = @id AND created_utc = @at", ("@id", id), ("@at", (c.CorrectedUtc)));
                    Execute(connection, transaction, "UPDATE candidate SET corrected_utc = NULL WHERE ad_id = @id", ("@id", id));
                }

                // Back to ready from a redo: the papers it had are still there.
                var readyAgain = back == States.Ready && c.State == States.Approved && c.RedoNote is not null;
                Execute(connection, transaction, """
                    UPDATE candidate SET state = @back, state_utc = @now, undo_state = NULL, seq = @seq,
                        applied_utc = CASE WHEN @back = 'applied' THEN applied_utc ELSE NULL END,
                        doc_status = CASE WHEN @ready THEN 'ready' ELSE doc_status END,
                        redo_note = CASE WHEN @ready THEN NULL ELSE redo_note END
                    WHERE ad_id = @id
                    """, ("@id", id), ("@back", back), ("@now", (now)), ("@seq", seq), ("@ready", readyAgain));
                Log(back);
                return ActionResult.Done;

            default:
                return ActionResult.NotAllowed;
        }
    }

    private static void Move(NpgsqlConnection connection, NpgsqlTransaction transaction, string id, string to, string from, DateTimeOffset now, long seq, string? extra = null) =>
        Execute(connection, transaction, $"""
            UPDATE candidate SET state = @to, state_utc = @now, undo_state = @from, lease_until_utc = NULL, lease_state = NULL, lease_claim = NULL,
                acted_utc = COALESCE(acted_utc, @now), seq = @seq{(extra is null ? string.Empty : ", " + extra)}
            WHERE ad_id = @id
            """, ("@id", id), ("@to", to), ("@from", from), ("@now", (now)), ("@seq", seq));

    // ---- Publication ------------------------------------------------------------------------------------

    /// <summary>Candidates someone may still act on, for the "no longer published" check.</summary>
    public Task<IReadOnlyList<string>> ListOpenIdsAsync(CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<string>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction,
                "SELECT ad_id FROM candidate WHERE state IN ('pending', 'new', 'triaging', 'shortlisted', 'approved', 'generating', 'ready')");
            return ReadStrings(command);
        }, ct);

    /// <summary>Flags the ads no longer published, and unflags any that came back.</summary>
    public Task<int> MarkPublicationAsync(IReadOnlyCollection<string> open, IReadOnlySet<string> published, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var changed = 0;
            foreach (var id in open)
            {
                changed += published.Contains(id)
                    ? Execute(connection, transaction, "UPDATE candidate SET unpublished_utc = NULL WHERE ad_id = @id AND unpublished_utc IS NOT NULL", ("@id", id))
                    : Unpublished(connection, transaction, id, now);
            }

            return changed;
        }, ct);

    /// <summary>Flags an ad as no longer published; on an ad the owner acted on, that goes into its history too.</summary>
    private static int Unpublished(NpgsqlConnection connection, NpgsqlTransaction transaction, string id, DateTimeOffset now)
    {
        if (Execute(connection, transaction, "UPDATE candidate SET unpublished_utc = @now WHERE ad_id = @id AND unpublished_utc IS NULL", ("@id", id), ("@now", now)) == 0)
        {
            return 0;
        }

        if (Count(connection, transaction, "SELECT COUNT(*) FROM candidate WHERE ad_id = @id AND acted_utc IS NOT NULL", ("@id", id)) == 1)
        {
            AddSystemEvent(connection, transaction, id, "unpublished", null, now, NextSeq(connection, transaction));
        }

        return 1;
    }

    // ---- Row mapping ------------------------------------------------------------------------------------

    internal static Candidate? ReadCandidate(NpgsqlConnection connection, NpgsqlTransaction? transaction, string id)
    {
        using var command = Command(connection, transaction, $"SELECT {CandidateColumns} FROM candidate WHERE ad_id = @id", ("@id", id));
        return ReadCandidates(command).FirstOrDefault();
    }

    internal static List<Candidate> ReadCandidates(NpgsqlCommand command)
    {
        var list = new List<Candidate>();
        using var r = command.ExecuteReader();
        while (r.Read())
        {
            list.Add(new Candidate
            {
                Id = r.GetString(0),
                Origin = r.GetString(1),
                AddedUtc = Time(r, 2)!.Value,
                FirstSeenUtc = Time(r, 3),
                PublishedUtc = Time(r, 4),
                LastPublicationUtc = Time(r, 5),
                DeadlineUtc = Time(r, 6),
                Headline = r.GetString(7),
                Employer = Text(r, 8),
                OrgNumber = Text(r, 9),
                Place = Text(r, 10),
                Worktime = Text(r, 11),
                Url = Text(r, 12),
                CountryId = Text(r, 13),
                RegionId = Text(r, 14),
                MunicipalityId = Text(r, 15),
                WorktimeId = Text(r, 16),
                Occupation = ConceptAt(r, 17),
                OccupationGroup = ConceptAt(r, 19),
                OccupationField = ConceptAt(r, 21),
                EmploymentType = ConceptAt(r, 23),
                Duration = ConceptAt(r, 25),
                DrivingLicenceRequired = r.IsDBNull(27) ? null : r.GetBoolean(27),
                ExperienceRequired = r.IsDBNull(28) ? null : r.GetBoolean(28),
                Description = Text(r, 29),
                Requirements = Text(r, 30) is { } requirements ? JsonSerializer.Deserialize<List<AdRequirement>>(requirements, StoredJson) ?? [] : [],
                TextDroppedUtc = Time(r, 31),
                DetailsStatus = r.GetString(32),
                DetailsAttempts = r.GetInt32(33),
                State = r.GetString(34),
                StateUtc = Time(r, 35)!.Value,
                LeaseUntilUtc = Time(r, 36),
                UndoState = Text(r, 37),
                Decision = Text(r, 38),
                DecisionRule = Text(r, 39),
                DecisionReason = Text(r, 40),
                DecisionVersion = r.IsDBNull(41) ? null : r.GetInt32(41),
                DuplicateOf = Text(r, 42),
                CorrectedUtc = Time(r, 43),
                Rating = Text(r, 44),
                RatingReason = Text(r, 45),
                RatingGaps = Text(r, 46) is { } gaps ? JsonSerializer.Deserialize<List<string>>(gaps, StoredJson) ?? [] : [],
                RatedUtc = Time(r, 47),
                DocStatus = Text(r, 48),
                DocFolder = Text(r, 49),
                DocNote = Text(r, 50),
                DocUtc = Time(r, 51),
                AppliedUtc = Time(r, 52),
                UnpublishedUtc = Time(r, 53),
                Seq = r.GetInt64(54),
                ActedUtc = Time(r, 55),
                Score = r.IsDBNull(56) ? null : r.GetInt32(56),
                RatingModel = Text(r, 57),
                PreferenceVersion = r.IsDBNull(58) ? null : r.GetInt32(58),
                HowToApply = Text(r, 59) is { } how ? JsonSerializer.Deserialize<HowToApply>(how, StoredJson) : null,
                RedoNote = Text(r, 60),
                CheckLabel = Text(r, 61),
                MatchedSearches = Text(r, 62) is { } matched ? JsonSerializer.Deserialize<List<SearchMatch>>(matched, StoredJson) ?? [] : [],
            });
        }

        return list;
    }

    internal static List<string> ReadStrings(NpgsqlCommand command)
    {
        var list = new List<string>();
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            list.Add(reader.GetString(0));
        }

        return list;
    }

    private static Concept? ConceptAt(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : new Concept(r.GetString(i), Text(r, i + 1) ?? r.GetString(i));

    internal static string? Cap(string? text, int max) => text is not null && text.Length > max ? text[..max] : text;
}
