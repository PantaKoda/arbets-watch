using System.Globalization;
using System.Text.Json;
using ArbetsWatch.Core.Time;
using Npgsql;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// What the owner decides and records, kept as the data set for tuning AI rating (docs/pipeline.md, "Ratings, decisions
/// and history"): the preference text, the hiding setting, every decision with its reasons, and the application history.
/// </summary>
public sealed partial class PipelineStore
{
    // ---- Settings -----------------------------------------------------------------------------------------

    public Task<PipelineSettings> GetSettingsAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => ReadSettings(connection, transaction), ct);

    public Task SaveSettingsAsync(PipelineSettings settings, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            SetMeta(connection, transaction, MetaKeys.HideSetting, settings.Hide.ToString());
            SetMeta(connection, transaction, MetaKeys.NoReplyWeeks, settings.NoReplyWeeks.ToString(CultureInfo.InvariantCulture));
            return 0;
        }, ct);

    internal static PipelineSettings ReadSettings(NpgsqlConnection connection, NpgsqlTransaction? transaction) => new(
        HideSetting.Parse(GetMeta(connection, transaction, MetaKeys.HideSetting)),
        int.TryParse(GetMeta(connection, transaction, MetaKeys.NoReplyWeeks), NumberStyles.None, CultureInfo.InvariantCulture, out var weeks) &&
        weeks is >= PipelineSettings.MinWeeks and <= PipelineSettings.MaxWeeks
            ? weeks
            : PipelineSettings.DefaultNoReplyWeeks);

    /// <summary>Rated ads in To review that the setting hides. Never an ad the owner acted on, or one they said should show.</summary>
    internal static string HiddenSql(HideSetting hide) =>
        $"(state = 'shortlisted' AND check_label IS DISTINCT FROM 'should_show' AND {hide.Sql})";

    // ---- Preference text -----------------------------------------------------------------------------------

    public Task<PreferenceText?> GetPreferencesAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => ReadPreferences(connection, transaction), ct);

    internal static PreferenceText? ReadPreferences(NpgsqlConnection connection, NpgsqlTransaction? transaction)
    {
        using var command = Command(connection, transaction,
            "SELECT version, saved_utc, wants, avoids, deal_breakers, note FROM preference_version ORDER BY version DESC LIMIT 1");
        return ReadPreferenceRows(command).FirstOrDefault();
    }

    public Task<IReadOnlyList<PreferenceText>> ListPreferencesAsync(int limit, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<PreferenceText>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction,
                "SELECT version, saved_utc, wants, avoids, deal_breakers, note FROM preference_version ORDER BY version DESC LIMIT @limit", ("@limit", limit));
            return ReadPreferenceRows(command);
        }, ct);

    /// <summary>Saves a new version, unless <paramref name="baseVersion"/> is no longer the latest (then null: someone saved in between).</summary>
    public Task<PreferenceText?> SavePreferencesAsync(
        string wants, string avoids, string dealBreakers, int baseVersion, string? note, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            var current = (int)Count(connection, transaction, "SELECT COALESCE(MAX(version), 0) FROM preference_version");
            if (current != baseVersion)
            {
                return null;
            }

            Execute(connection, transaction, """
                INSERT INTO preference_version (version, saved_utc, wants, avoids, deal_breakers, note)
                VALUES (@version, @now, @wants, @avoids, @breakers, @note)
                """, ("@version", current + 1), ("@now", now), ("@wants", wants), ("@avoids", avoids), ("@breakers", dealBreakers), ("@note", note));
            NextSeq(connection, transaction);
            return ReadPreferences(connection, transaction);
        }, ct);

    private static List<PreferenceText> ReadPreferenceRows(NpgsqlCommand command)
    {
        var list = new List<PreferenceText>();
        using var r = command.ExecuteReader();
        while (r.Read())
        {
            list.Add(new PreferenceText(r.GetInt32(0), Time(r, 1)!.Value, r.GetString(2), r.GetString(3), r.GetString(4), Text(r, 5)));
        }

        return list;
    }

    // ---- Decisions -----------------------------------------------------------------------------------------

    private static void RecordDecision(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string id, string action, string from, string to,
        IReadOnlyList<string>? reasons, string? note, DateTimeOffset now, long seq) =>
        Execute(connection, transaction, """
            INSERT INTO decision (ad_id, decided_utc, action, from_state, to_state, reasons, note, hide_setting, seq)
            VALUES (@id, @now, @action, @from, @to, @reasons, @note, @hide, @seq)
            """,
            ("@id", id), ("@now", now), ("@action", action), ("@from", from), ("@to", to),
            ("@reasons", Json(JsonSerializer.Serialize(reasons ?? [], StoredJson))), ("@note", note),
            ("@hide", ReadSettings(connection, transaction).Hide.ToString()), ("@seq", seq));

    public Task<IReadOnlyList<DecisionRecord>> ListDecisionsAsync(string id, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<DecisionRecord>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, """
                SELECT id, decided_utc, action, from_state, to_state, reasons::text, note, hide_setting
                FROM decision WHERE ad_id = @id ORDER BY decided_utc, id
                """, ("@id", id));
            var list = new List<DecisionRecord>();
            using var r = command.ExecuteReader();
            while (r.Read())
            {
                list.Add(new DecisionRecord(r.GetInt64(0), Time(r, 1)!.Value, r.GetString(2), r.GetString(3), r.GetString(4),
                    JsonSerializer.Deserialize<List<string>>(r.GetString(5), StoredJson) ?? [], Text(r, 6), r.GetString(7)));
            }

            return list;
        }, ct);

    public Task<IReadOnlyList<RatingRecord>> ListRatingsAsync(string id, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<RatingRecord>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, """
                SELECT rated_utc, verdict, score, reason, gaps::text, model, preference_version
                FROM rating WHERE ad_id = @id ORDER BY rated_utc, id
                """, ("@id", id));
            var list = new List<RatingRecord>();
            using var r = command.ExecuteReader();
            while (r.Read())
            {
                list.Add(new RatingRecord(Time(r, 0)!.Value, r.GetString(1), r.GetInt32(2), r.GetString(3),
                    JsonSerializer.Deserialize<List<string>>(r.GetString(4), StoredJson) ?? [], r.GetString(5), r.GetInt32(6)));
            }

            return list;
        }, ct);

    /// <summary>
    /// For the triage worker: up to <paramref name="each"/> of the owner's most recent "wanted" decisions (papers asked for,
    /// applied, or a hidden ad they said should show) and as many "not wanted" (skipped, or hidden rightly), so a rating
    /// prompt sees both sides. An undone decision no longer counts: the ad's current state decides.
    /// </summary>
    internal static List<DecisionExample> Examples(NpgsqlConnection connection, NpgsqlTransaction? transaction, int each)
    {
        var examples = new List<DecisionExample>();
        foreach (var (outcome, condition) in new[]
        {
            ("wanted", "c.state IN ('approved', 'generating', 'ready', 'applied') OR c.check_label = 'should_show'"),
            ("not_wanted", "c.state = 'skipped' OR (c.check_label = 'hide_ok' AND c.state = 'shortlisted')"),
        })
        {
            using var command = Command(connection, transaction, $"""
                SELECT c.ad_id, c.headline, c.employer, c.occupation_label, c.field_label, c.place, c.worktime, c.employment_type_label,
                       d.decided_utc, d.reasons::text, d.note
                FROM candidate c
                JOIN LATERAL (SELECT decided_utc, reasons, note FROM decision WHERE ad_id = c.ad_id AND action <> 'undo'
                              ORDER BY decided_utc DESC, id DESC LIMIT 1) d ON TRUE
                WHERE {condition}
                ORDER BY d.decided_utc DESC, c.ad_id
                LIMIT @each
                """, ("@each", each));
            using var r = command.ExecuteReader();
            while (r.Read())
            {
                examples.Add(new DecisionExample(r.GetString(0), outcome, r.GetString(1), Text(r, 2), Text(r, 3), Text(r, 4), Text(r, 5), Text(r, 6),
                    Text(r, 7), Time(r, 8)!.Value, JsonSerializer.Deserialize<List<string>>(r.GetString(9), StoredJson) ?? [], Text(r, 10)));
            }
        }

        return examples;
    }

    public Task<(PreferenceText? Preferences, IReadOnlyList<DecisionExample> Examples)> WorkerContextAsync(int each, CancellationToken ct = default) =>
        ReadAsync<(PreferenceText?, IReadOnlyList<DecisionExample>)>((connection, transaction) =>
            (ReadPreferences(connection, transaction), Examples(connection, transaction, each)), ct);

    /// <summary>
    /// Of the ads the owner sent to "Prepare papers", how many the given setting would have hidden, judged by the rating
    /// each had when the owner decided (an ad rated only later counts as unrated).
    /// </summary>
    public Task<WhatIf> WhatIfAsync(HideSetting hide, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) =>
        {
            var hides = hide.Mode switch
            {
                HideSetting.No => "r.verdict = 'no'",
                HideSetting.Below => $"r.score < {hide.BelowScore}",
                _ => "FALSE",
            };
            using var command = Command(connection, transaction, $"""
                SELECT p.ad_id, c.headline, c.employer, r.verdict, r.score, ({hides}) AS hidden
                FROM (SELECT d.ad_id, MIN(d.decided_utc) AS at FROM decision d
                      WHERE d.action = 'prepare'
                        -- A prepare taken straight back was a slip, not a choice.
                        AND NOT EXISTS (SELECT 1 FROM decision n WHERE n.ad_id = d.ad_id AND n.action = 'undo'
                                        AND n.id = (SELECT MIN(x.id) FROM decision x WHERE x.ad_id = d.ad_id AND x.id > d.id))
                      GROUP BY d.ad_id) p
                JOIN candidate c ON c.ad_id = p.ad_id
                LEFT JOIN LATERAL (SELECT verdict, score FROM rating WHERE ad_id = p.ad_id AND rated_utc <= p.at
                                   ORDER BY rated_utc DESC, id DESC LIMIT 1) r ON TRUE
                ORDER BY p.at DESC, p.ad_id
                """);
            var items = new List<WhatIfItem>();
            var (prepared, rated) = (0, 0);
            using var r = command.ExecuteReader();
            while (r.Read())
            {
                prepared++;
                if (r.IsDBNull(3))
                {
                    continue;
                }

                rated++;
                if (!r.IsDBNull(5) && r.GetBoolean(5))
                {
                    items.Add(new WhatIfItem(r.GetString(0), r.GetString(1), Text(r, 2), r.GetString(3), r.GetInt32(4)));
                }
            }

            return new WhatIf(hide.ToString(), prepared, rated, items.Count, items);
        }, ct);

    // ---- Weekly check of hidden ads ---------------------------------------------------------------------------

    /// <summary>
    /// A few hidden ads, the same ones all week (chosen by a hash of the ad ID and the ISO week), that the owner hasn't
    /// labelled yet. Due when hiding is on and no label was given in the last seven days.
    /// </summary>
    public Task<HiddenCheck> CheckAsync(DateTimeOffset now, CancellationToken ct = default) =>
        ReadAsync((connection, transaction) =>
        {
            var hide = ReadSettings(connection, transaction).Hide;
            var local = SwedishTime.ToLocal(now);
            var week = $"{ISOWeek.GetYear(local.DateTime)}-{ISOWeek.GetWeekOfYear(local.DateTime)}";
            var last = Scalar(connection, transaction, "SELECT MAX(decided_utc) FROM decision WHERE action = 'check'") is DateTime at
                ? new DateTimeOffset(DateTime.SpecifyKind(at, DateTimeKind.Utc))
                : (DateTimeOffset?)null;
            var hidden = (int)Count(connection, transaction, $"SELECT COUNT(*) FROM candidate WHERE {HiddenSql(hide)}");
            using var command = Command(connection, transaction, $"""
                SELECT {CandidateColumns} FROM candidate
                WHERE {HiddenSql(hide)} AND check_label IS NULL
                ORDER BY md5(ad_id || @week), ad_id
                LIMIT @size
                """, ("@week", week), ("@size", HiddenCheck.Size));
            var items = ReadCandidates(command);
            var due = hide.Mode != HideSetting.Off && items.Count > 0 && (last is null || now - last >= TimeSpan.FromDays(7));
            return new HiddenCheck(due, last, hidden, items);
        }, ct);

    // ---- Application history ---------------------------------------------------------------------------------

    public Task<IReadOnlyList<AppEvent>> ListEventsAsync(string id, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<AppEvent>>((connection, transaction) => ReadEvents(connection, transaction, id), ct);

    internal static List<AppEvent> ReadEvents(NpgsqlConnection connection, NpgsqlTransaction? transaction, string id)
    {
        using var command = Command(connection, transaction, """
            SELECT id, kind, source, event_date, event_utc, note, created_utc FROM app_event WHERE ad_id = @id
            ORDER BY COALESCE(event_date, (event_utc AT TIME ZONE 'Europe/Stockholm')::date), created_utc, id
            """, ("@id", id));
        var list = new List<AppEvent>();
        using var r = command.ExecuteReader();
        while (r.Read())
        {
            list.Add(new AppEvent(r.GetInt64(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetFieldValue<DateOnly>(3), Time(r, 4),
                Text(r, 5), Time(r, 6)!.Value));
        }

        return list;
    }

    /// <summary>Adds one of the owner's events. Any ad in the pipeline may have them; it is then kept for good.</summary>
    public Task<long?> AddEventAsync(string id, string kind, DateOnly date, string? note, DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync<long?>((connection, transaction) =>
        {
            if (ReadCandidate(connection, transaction, id) is null)
            {
                return null;
            }

            var seq = NextSeq(connection, transaction);
            Execute(connection, transaction, "UPDATE candidate SET acted_utc = COALESCE(acted_utc, @now), seq = @seq WHERE ad_id = @id",
                ("@id", id), ("@now", now), ("@seq", seq));
            return InsertOwnerEvent(connection, transaction, id, kind, date, note, now, seq);
        }, ct);

    private static long InsertOwnerEvent(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string id, string kind, DateOnly date, string? note, DateTimeOffset now, long seq) =>
        (long)Scalar(connection, transaction, """
            INSERT INTO app_event (ad_id, kind, source, event_date, note, created_utc, seq)
            VALUES (@id, @kind, 'owner', @date, @note, @now, @seq) RETURNING id
            """, ("@id", id), ("@kind", kind), ("@date", date), ("@note", note), ("@now", now), ("@seq", seq))!;

    internal static void AddSystemEvent(NpgsqlConnection connection, NpgsqlTransaction transaction, string id, string kind, string? note, DateTimeOffset now, long seq) =>
        Execute(connection, transaction, """
            INSERT INTO app_event (ad_id, kind, source, event_utc, note, created_utc, seq)
            VALUES (@id, @kind, 'system', @now, @note, @now, @seq)
            """, ("@id", id), ("@kind", kind), ("@note", note), ("@now", now), ("@seq", seq));

    /// <summary>Changes the date and note of one of the owner's events. The server's own events can't be changed.</summary>
    public Task<ActionResult> EditEventAsync(string id, long eventId, DateOnly date, string? note, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            // A change for the export's count; the row keeps the seq of the change that created it, which undo matches on.
            NextSeq(connection, transaction);
            return Execute(connection, transaction, """
                UPDATE app_event SET event_date = @date, note = @note WHERE id = @event AND ad_id = @id AND source = 'owner'
                """, ("@id", id), ("@event", eventId), ("@date", date), ("@note", note)) == 1
                ? ActionResult.Done
                : ActionResult.NotFound;
        }, ct);

    public Task<ActionResult> RemoveEventAsync(string id, long eventId, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
        {
            NextSeq(connection, transaction);
            return Execute(connection, transaction, "DELETE FROM app_event WHERE id = @event AND ad_id = @id AND source = 'owner'",
                ("@id", id), ("@event", eventId)) == 1
                ? ActionResult.Done
                : ActionResult.NotFound;
        }, ct);

    /// <summary>
    /// Ads applied for at least <paramref name="weeks"/> weeks ago (by the latest "applied" date) with no reply recorded
    /// since: a suggestion to record "no reply", which only the owner confirms.
    /// </summary>
    public Task<IReadOnlyList<FollowUp>> FollowUpsAsync(DateOnly today, int weeks, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyList<FollowUp>>((connection, transaction) =>
        {
            using var command = Command(connection, transaction, """
                SELECT c.ad_id, c.headline, c.employer, a.applied
                FROM candidate c
                JOIN (SELECT ad_id, MAX(event_date) AS applied FROM app_event WHERE kind = 'applied' GROUP BY ad_id) a ON a.ad_id = c.ad_id
                WHERE a.applied <= @cutoff
                  AND NOT EXISTS (SELECT 1 FROM app_event o WHERE o.ad_id = c.ad_id AND o.kind = ANY(@outcomes)
                                  AND COALESCE(o.event_date, (o.event_utc AT TIME ZONE 'Europe/Stockholm')::date) >= a.applied)
                ORDER BY a.applied, c.ad_id
                LIMIT 200
                """, ("@cutoff", today.AddDays(-7 * weeks)), ("@outcomes", AppEvents.Outcomes.ToArray()));
            var list = new List<FollowUp>();
            using var r = command.ExecuteReader();
            while (r.Read())
            {
                list.Add(new FollowUp(r.GetString(0), r.GetString(1), Text(r, 2), r.GetFieldValue<DateOnly>(3)));
            }

            return list;
        }, ct);

    internal static DateOnly LocalDate(DateTimeOffset instant) => DateOnly.FromDateTime(SwedishTime.ToLocal(instant).DateTime);
}
