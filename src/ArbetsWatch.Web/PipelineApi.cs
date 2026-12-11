using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using ArbetsWatch.Web.Pipeline;
using Microsoft.AspNetCore.Http.Features;

namespace ArbetsWatch.Web;

internal sealed record CandidateItem(
    string Id,
    string State,
    string Headline,
    string? Employer,
    string? Place,
    string? Worktime,
    DateTimeOffset? PublishedUtc,
    DateTimeOffset? DeadlineUtc,
    string? Url,
    string? Rating,
    int? Score,
    string? RatingReason,
    IReadOnlyList<string> RatingGaps,
    string? RatingModel,
    string? DecisionRule,
    string? DecisionRuleName,
    string? DecisionReason,
    string? DuplicateOf,
    bool Corrected,
    string? DocStatus,
    string? DocFolder,
    string? DocNote,
    DateTimeOffset? AppliedUtc,
    bool Unpublished,
    bool CanUndo,
    DateTimeOffset StateUtc,
    string? RedoNote,
    string? CheckLabel,
    IReadOnlyList<SearchMatch> MatchedSearches,
    string? HeadlineEnglish = null)
{
    public static CandidateItem From(Candidate c) => From(c, (string?)null);

    /// <summary>With the English title when translation is on and DeepL has given one (omitted from the JSON otherwise).</summary>
    public static CandidateItem From(Candidate c, IReadOnlyDictionary<string, string>? english) => From(c, english?.GetValueOrDefault(c.Headline.Trim()));

    public static CandidateItem From(Candidate c, string? headlineEnglish) => new(
        c.Id, c.State, c.Headline, c.Employer, c.Place, c.Worktime, c.PublishedUtc, c.DeadlineUtc, c.Url, c.Rating, c.Score, c.RatingReason, c.RatingGaps, c.RatingModel,
        c.DecisionRule, c.DecisionRule is null ? null : RuleEngine.RuleName(c.DecisionRule), c.DecisionReason, c.DuplicateOf, c.CorrectedUtc is not null,
        c.DocStatus, c.DocFolder, c.DocNote, c.AppliedUtc, c.UnpublishedUtc is not null,
        c.UndoState is not null && c.State is not (States.Generating or States.Triaging), c.StateUtc, c.RedoNote, c.CheckLabel, c.MatchedSearches,
        headlineEnglish);
}

internal sealed record CandidateDetail(
    CandidateItem Item,
    string? OrgNumber,
    Concept? Occupation,
    Concept? OccupationGroup,
    Concept? OccupationField,
    Concept? EmploymentType,
    Concept? Duration,
    bool? DrivingLicenceRequired,
    bool? ExperienceRequired,
    string DetailsStatus,
    string? Description,
    IReadOnlyList<Core.Details.AdRequirement> Requirements,
    bool TextDropped,
    string Origin,
    HowToApply? HowToApply,
    IReadOnlyList<RatingRecord> Ratings,
    IReadOnlyList<DecisionRecord> Decisions,
    IReadOnlyList<AppEvent> Events);

internal sealed record ActionRequest(string? Action, IReadOnlyList<string>? Reasons, string? Note, string? Label);

internal sealed record TicketRequest(string? Kind);

internal sealed record IdRequest(string? Id);

/// <summary>A save; with <c>BringInDays</c> (1 to 90) the saved rules also bring in the ads of that many days, as a re-run would.</summary>
internal sealed record ProfileSaveRequest(JsonElement Profile, int BaseVersion, string? Note, int? BringInDays = null);

internal sealed record PreviewRequest(JsonElement Profile, int Days);

internal sealed record DaysRequest(int Days);

internal sealed record ClearRequest(bool IncludeUnexported);

internal sealed record ConfirmRequest(string? Confirm);

internal sealed record TranslationModeRequest(string? Mode);

/// <summary>
/// The browser's pipeline API: the inbox, the rules screen and the storage screen. Same origin only, with the page's
/// header (<see cref="RequestGuardMiddleware"/>); every write is on the guard's list with a small JSON body.
/// </summary>
internal static partial class PipelineApi
{
    internal const int MaxDays = 90;
    internal const int MaxPage = 200;

    private static readonly TimeSpan TicketLifetime = TimeSpan.FromMinutes(2);
    private static readonly string[] Actions = ["prepare", "skip", "undo", "applied", "keep", "retry", "redo", "reasons", "check"];

    /// <summary>What a download ticket is for: the full export, the data set alone, or the activity report.</summary>
    private static readonly string[] TicketKinds = ["export", "dataset", "activity"];

    public static void Map(WebApplication app, WebAppDependencies deps, PipelineService pipeline)
    {
        var api = app.MapGroup("/api/pipeline").RequireRateLimiting(WebApp.ApiPolicy);
        var tickets = new ConcurrentDictionary<string, (DateTimeOffset Expires, string Kind)>(StringComparer.Ordinal);
        var english = new AdTranslator(deps.DeepL ?? NoDeepL.Instance, deps.DeepL is null ? () => null : deps.DeepLKey, pipeline.Store, deps.Time,
            app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("ArbetsWatch.Web.Translation"));
        MapDecisions(api, deps, pipeline);
        MapTranslation(api, pipeline, english);

        api.MapGet("/status", (CancellationToken ct) => StatusAsync(deps, pipeline, english, ct));
        api.MapGet("/candidates", async (HttpRequest request, CancellationToken ct) =>
        {
            var tab = request.Query["tab"].ToString();
            var search = request.Query["search"].ToString();
            if (!States.Tabs.ContainsKey(tab) ||
                !TryInt(request.Query["offset"], 0, 0, 100_000, out var offset) ||
                !TryInt(request.Query["limit"], 100, 1, MaxPage, out var limit) ||
                (search.Length > 0 && !SearchId().IsMatch(search)))
            {
                return BadRequest("Unknown tab or search, or a number out of range.");
            }

            var items = await pipeline.Store.ListTabAsync(tab, limit + 1, offset, ct, search.Length > 0 ? search : null).ConfigureAwait(false);
            var page = items.Take(limit).ToList();
            var titles = await TitlesAsync(english, page, ct).ConfigureAwait(false);
            return Results.Json(new { items = page.Select(c => CandidateItem.From(c, titles)), more = items.Count > limit });
        });
        api.MapGet("/candidates/{id}", async (string id, CancellationToken ct) =>
        {
            if (!AdId().IsMatch(id))
            {
                return BadRequest("Not an ad ID.");
            }

            if (await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false) is not { } c)
            {
                return NotFound();
            }

            var titles = await TitlesAsync(english, [c], ct).ConfigureAwait(false);
            return Results.Json(await DetailAsync(pipeline.Store, c, titles, ct).ConfigureAwait(false));
        });
        api.MapPost("/candidates/{id}/action", async (string id, HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<ActionRequest>(request, ct).ConfigureAwait(false);
            if (!AdId().IsMatch(id) || body?.Action is not { } action || !Actions.Contains(action))
            {
                return BadRequest("Unknown ad or action.");
            }

            if (!TryActionOptions(body, out var options, out var error))
            {
                return BadRequest(error);
            }

            var version = (await pipeline.Store.GetProfileAsync(ct).ConfigureAwait(false))?.Version ?? 0;
            var result = await pipeline.Store.ActAsync(id, action, options, version, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
            return await ActionAnswerAsync(english, result, await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false), ct).ConfigureAwait(false);
        });
        api.MapPost("/candidates/{id}/fetch", async (string id, CancellationToken ct) =>
            !AdId().IsMatch(id)
                ? BadRequest("Not an ad ID.")
                : Results.Json(new { waiting = await pipeline.HurryDetailsAsync(id, ct).ConfigureAwait(false) }));
        api.MapPost("/prepare", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<IdRequest>(request, ct).ConfigureAwait(false) is not { Id: { } id } || !AdId().IsMatch(id))
            {
                return BadRequest("Not an ad ID.");
            }

            var result = await pipeline.PrepareFromListAsync(id, ct).ConfigureAwait(false);
            return result is null
                ? Results.Json(new ApiError("That ad is no longer published."), statusCode: StatusCodes.Status404NotFound)
                : await ActionAnswerAsync(english, result.Value, await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false), ct).ConfigureAwait(false);
        });

        api.MapGet("/profile", async (CancellationToken ct) =>
        {
            var current = await pipeline.Store.GetProfileAsync(ct).ConfigureAwait(false);
            return Results.Json(new
            {
                version = current?.Version ?? 0,
                savedUtc = current?.SavedUtc,
                // Older versions are stored as written; they are sent in today's form (schema 1 becomes one search).
                profile = current is null ? (JsonElement?)null : JsonDocument.Parse(
                    WatchProfile.TryParse(current.Json, deps.Places, out var migrated, out _) ? migrated.ToJson() : current.Json).RootElement,
                rules = RuleEngine.Rules.Select(r => new { id = r.Id, name = r.Name }),
            });
        });
        api.MapGet("/profile/versions", async (CancellationToken ct) =>
            Results.Json((await pipeline.Store.ListProfilesAsync(50, ct).ConfigureAwait(false))
                .Select(v => new { version = v.Version, savedUtc = v.SavedUtc, note = v.Note })));
        api.MapPost("/profile", async (HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<ProfileSaveRequest>(request, ct).ConfigureAwait(false);
            if (body is null || body.Profile.ValueKind != JsonValueKind.Object || body.Note is { Length: > 200 })
            {
                return BadRequest("Send a profile to save.");
            }

            if (body.BringInDays is < 1 or > MaxDays)
            {
                return BadRequest($"Bringing in covers 1 to {MaxDays} days.");
            }

            if (!WatchProfile.TryParse(body.Profile.GetRawText(), deps.Places, out var profile, out var error))
            {
                return BadRequest(error);
            }

            var saved = await pipeline.Store.SaveProfileAsync(profile.ToJson(), body.BaseVersion, body.Note?.Trim(), deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
            if (saved is null)
            {
                return Results.Json(new ApiError("The rules were changed elsewhere since you opened them. Reload to see the latest version."),
                    statusCode: StatusCodes.Status409Conflict);
            }

            // Saved first: a bring-in that fails leaves the saved rules in place, and the answer says so.
            var bringIn = body.BringInDays is { } days ? await pipeline.RerunAsync(days, ct).ConfigureAwait(false) : null;
            pipeline.Wake();
            return Results.Json(new { version = saved.Version, savedUtc = saved.SavedUtc, bringIn = bringIn is null ? null : BringInJson(bringIn) });
        });
        api.MapPost("/profile/preview", async (HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<PreviewRequest>(request, ct).ConfigureAwait(false);
            if (body is null || body.Profile.ValueKind != JsonValueKind.Object || body.Days is < 1 or > MaxDays)
            {
                return BadRequest($"Send a profile and a number of days from 1 to {MaxDays}.");
            }

            if (!WatchProfile.TryParse(body.Profile.GetRawText(), deps.Places, out var profile, out var error))
            {
                return BadRequest(error);
            }

            var preview = await pipeline.PreviewAsync(profile, body.Days, ct).ConfigureAwait(false);
            return Results.Json(new
            {
                preview.Days,
                preview.Evaluated,
                preview.Kept,
                preview.Dropped,
                preview.Duplicates,
                perRule = preview.PerRule.Select(r => new { rule = r.Rule, name = RuleEngine.RuleName(r.Rule), count = r.Count }),
                preview.WouldChange,
                preview.AlreadyHandled,
                preview.AwaitingDetails,
                preview.NotYetCandidates,
                keptSamples = preview.KeptSamples.Select(SampleJson),
                droppedSamples = preview.DroppedSamples.Select(SampleJson),
                earlier = new
                {
                    ads = preview.Earlier.Ads,
                    kept = preview.Earlier.Kept,
                    perRule = preview.Earlier.PerRule.Select(r => new { rule = r.Rule, name = RuleEngine.RuleName(r.Rule), count = r.Count }),
                    droppedSamples = preview.Earlier.DroppedSamples.Select(SampleJson),
                },
                total = new
                {
                    ads = preview.Total.Ads,
                    kept = preview.Total.Kept,
                    unsure = preview.Total.Unsure,
                    dropped = preview.Total.Dropped,
                    duplicates = preview.Total.Duplicates,
                    perRule = preview.Total.PerRule.Select(r => new { rule = r.Rule, name = RuleEngine.RuleName(r.Rule), count = r.Count }),
                    perSearch = preview.Total.PerSearch.Select(s => new { id = s.Id, name = s.Name, kept = s.Kept }),
                    factsUnknown = preview.Total.FactsUnknown,
                    textUnknown = preview.Total.TextUnknown,
                    keptSamples = preview.Total.KeptSamples.Select(SampleJson),
                },
            });
        });
        api.MapPost("/profile/rerun", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<DaysRequest>(request, ct).ConfigureAwait(false) is not { Days: >= 1 and <= MaxDays } body)
            {
                return BadRequest($"Re-run covers 1 to {MaxDays} days.");
            }

            return Results.Json(BringInJson(await pipeline.RerunAsync(body.Days, ct).ConfigureAwait(false)));
        });
        api.MapGet("/occupations", async (HttpRequest request, CancellationToken ct) =>
        {
            if (!TryInt(request.Query["days"], 30, 1, 400, out var days))
            {
                return BadRequest("Days out of range.");
            }

            var seen = await pipeline.Store.ObservedConceptsAsync(deps.Time.GetUtcNow().AddDays(-days), ct).ConfigureAwait(false);
            return Results.Json(seen.ToDictionary(k => k.Key, k => k.Value.Select(c => new { id = c.Concept.Id, label = c.Concept.Label, count = c.Count })));
        });

        api.MapGet("/storage", (CancellationToken ct) => StorageAsync(deps, pipeline, ct));
        api.MapGet("/storage/clear-preview", async (HttpRequest request, CancellationToken ct) =>
        {
            var policy = await pipeline.Store.GetRetentionAsync(ct).ConfigureAwait(false);
            var plan = await pipeline.Store.PlanPruneAsync(policy, deps.Time.GetUtcNow(), request.Query["includeUnexported"] == "1", ct).ConfigureAwait(false);
            return Results.Json(plan);
        });
        api.MapPost("/storage/clear", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<ClearRequest>(request, ct).ConfigureAwait(false) is not { } body)
            {
                return BadRequest("Say whether rows not yet exported may go.");
            }

            var policy = await pipeline.Store.GetRetentionAsync(ct).ConfigureAwait(false);
            var done = await pipeline.Store.PruneAsync(policy, deps.Time.GetUtcNow(), body.IncludeUnexported, ct).ConfigureAwait(false);
            return Results.Json(done);
        });
        api.MapPost("/storage/retention", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<RetentionPolicy>(request, ct).ConfigureAwait(false) is not { IsValid: true } policy)
            {
                return BadRequest("Each retention period is 1 to 3650 days.");
            }

            await pipeline.Store.SetRetentionAsync(policy, ct).ConfigureAwait(false);
            return Results.Json(policy);
        });
        api.MapPost("/storage/clear-logs", () =>
        {
            deps.FileLog?.Clear();
            return Results.Json(new { cleared = true });
        });
        api.MapPost("/storage/reset-cache", async (HttpRequest request, IHostApplicationLifetime lifetime, CancellationToken ct) =>
        {
            if (await ReadAsync<ConfirmRequest>(request, ct).ConfigureAwait(false) is not { Confirm: "reset" })
            {
                return BadRequest("Confirm with \"reset\".");
            }

            // The cache is open and being written; it is deleted at the next start, before anything opens it.
            await File.WriteAllTextAsync(pipeline.Layout.ResetCacheMarker, deps.Time.GetUtcNow().ToString("O", CultureInfo.InvariantCulture), ct).ConfigureAwait(false);
            _ = Task.Delay(TimeSpan.FromSeconds(1), CancellationToken.None).ContinueWith(_ => lifetime.StopApplication(), TaskScheduler.Default);
            return Results.Json(new { restarting = true });
        });

        api.MapPost("/export-ticket", async (HttpRequest request, CancellationToken ct) =>
        {
            // An empty or bodiless request asks for the full export, as it always has.
            var kind = (await ReadAsync<TicketRequest>(request, ct).ConfigureAwait(false))?.Kind ?? "export";
            if (!TicketKinds.Contains(kind))
            {
                return BadRequest("A download is an export, the data set or the activity report.");
            }

            var now = deps.Time.GetUtcNow();
            foreach (var old in tickets.Where(t => t.Value.Expires < now).Select(t => t.Key).ToList())
            {
                tickets.TryRemove(old, out _);
            }

            var ticket = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
            tickets[ticket] = (now + TicketLifetime, kind);
            return Results.Json(new { url = $"/export/{ticket}" });
        });

        // Opened by navigation so the browser's own download handles it; the ticket is single-use and short-lived.
        app.MapGet("/export/{ticket}", async (string ticket, HttpContext context) =>
        {
            if (!Ticket().IsMatch(ticket) || !tickets.TryRemove(ticket, out var granted) || granted.Expires < deps.Time.GetUtcNow())
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            if (granted.Kind == "export")
            {
                await StreamExportAsync(context, deps, pipeline).ConfigureAwait(false);
                return;
            }

            // The data set or the activity report alone: not a backup, so it doesn't count as an export.
            var stamp = $"{Core.Time.SwedishTime.ToLocal(deps.Time.GetUtcNow()):yyyy-MM-dd}";
            var dataset = granted.Kind == "dataset";
            context.Response.ContentType = dataset ? "application/x-ndjson; charset=utf-8" : "text/csv; charset=utf-8";
            context.Response.Headers.ContentDisposition = dataset
                ? $"attachment; filename=\"arbetswatch-dataset-{stamp}.jsonl\""
                : $"attachment; filename=\"arbetswatch-activity-report-{stamp}.csv\"";
            if (context.Features.Get<IHttpBodyControlFeature>() is { } control)
            {
                control.AllowSynchronousIO = true; // The writers write synchronously inside one snapshot; this response only.
            }

            _ = dataset
                ? await PipelineDataset.WriteDatasetAsync(context.Response.Body, pipeline.Store, deps.Places, context.RequestAborted).ConfigureAwait(false)
                : await PipelineDataset.WriteActivityAsync(context.Response.Body, pipeline.Store, context.RequestAborted).ConfigureAwait(false);
        }).RequireRateLimiting(WebApp.UpstreamPolicy);
    }

    /// <summary>Streams an export and, if every byte went out, records which changes it covered.</summary>
    internal static async Task StreamExportAsync(HttpContext context, WebAppDependencies deps, PipelineService pipeline)
    {
        // Streamed from one read-only snapshot of the schema: nothing touches the server's disk, so low disk is no obstacle.
        var now = deps.Time.GetUtcNow();
        context.Response.ContentType = "application/zip";
        context.Response.Headers.ContentDisposition =
            $"attachment; filename=\"arbetswatch-export-{Core.Time.SwedishTime.ToLocal(now):yyyy-MM-dd-HHmm}.zip\"";
        if (context.Features.Get<IHttpBodyControlFeature>() is { } body)
        {
            body.AllowSynchronousIO = true; // ZipArchive writes synchronously; this response only.
        }

        var (seq, bytes) = await PipelineExport.WriteAsync(context.Response.Body, pipeline.Store, deps.AppVersion, now, context.RequestAborted, deps.Places)
            .ConfigureAwait(false);
        await context.Response.Body.FlushAsync(context.RequestAborted).ConfigureAwait(false);
        if (!context.RequestAborted.IsCancellationRequested)
        {
            await pipeline.Store.MarkExportedAsync(seq, bytes, deps.Time.GetUtcNow(), CancellationToken.None).ConfigureAwait(false);
        }
    }

    private static object BringInJson(BringInResult r) =>
        new { changed = r.Changed, added = r.Added, likely = r.Likely, startedUtc = r.StartedUtc };

    private static async Task<IResult> StatusAsync(WebAppDependencies deps, PipelineService pipeline, AdTranslator english, CancellationToken ct)
    {
        var counts = await pipeline.Store.CountStatesAsync(ct).ConfigureAwait(false);
        var tabs = await pipeline.Store.CountTabsAsync(ct).ConfigureAwait(false);
        var settings = await pipeline.Store.GetSettingsAsync(ct).ConfigureAwait(false);
        var now = deps.Time.GetUtcNow();
        var followUps = await pipeline.Store.FollowUpsAsync(PipelineStore.LocalDate(now), settings.NoReplyWeeks, ct).ConfigureAwait(false);
        var check = await pipeline.Store.CheckAsync(now, ct).ConfigureAwait(false);
        var sync = await deps.Store.ReadSyncStateAsync(ct).ConfigureAwait(false);
        var profile = await pipeline.Store.GetProfileAsync(ct).ConfigureAwait(false);
        var mark = await pipeline.Store.ExportMarkAsync(ct).ConfigureAwait(false);
        var workers = new Dictionary<string, DateTimeOffset?>(StringComparer.Ordinal);
        foreach (var scope in new[] { "triage", "documents", "backup" })
        {
            var text = await pipeline.Store.GetMetaAsync(MetaKeys.WorkerSeenPrefix + scope, ct).ConfigureAwait(false);
            workers[scope] = long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var ms) ? PipelineStore.FromMs(ms) : null;
        }

        return Results.Json(new
        {
            tabs,
            states = counts,
            lastRefreshUtc = sync.LastSuccessUtc,
            // Whichever of the owner's scripts called last: they all run on the PC.
            pcLastSeenUtc = workers.Values.Max(),
            hideMode = settings.Hide.Mode,
            followUps = followUps.Count,
            checkDue = check.Due,
            profileVersion = profile?.Version ?? 0,
            lowDisk = pipeline.LowDisk,
            freeBytes = pipeline.FreeBytes,
            lastExportUtc = mark.ExportedUtc,
            unexportedChanges = mark.Seq > mark.ExportedSeq,
            workers,
            translation = await TranslationStatusAsync(english, ct).ConfigureAwait(false),
            bringIn = await pipeline.BringInProgressAsync(ct).ConfigureAwait(false) is { } progress
                ? new
                {
                    startedUtc = progress.StartedUtc,
                    days = progress.Days,
                    changed = progress.Changed,
                    added = progress.Added,
                    likely = progress.Likely,
                    left = progress.Left,
                    likelyLeft = progress.LikelyLeft,
                }
                : null,
        });
    }

    private static async Task<IResult> StorageAsync(WebAppDependencies deps, PipelineService pipeline, CancellationToken ct)
    {
        var layout = pipeline.Layout;
        pipeline.CheckDisk();
        var mark = await pipeline.Store.ExportMarkAsync(ct).ConfigureAwait(false);
        var policy = await pipeline.Store.GetRetentionAsync(ct).ConfigureAwait(false);
        var lastPrune = await pipeline.Store.GetMetaAsync(MetaKeys.LastPruneUtc, ct).ConfigureAwait(false);
        return Results.Json(new
        {
            cacheBytes = StorageLayout.DatabaseBytes(layout.CacheDatabase),
            // As Postgres counts it; the free space of the volume under the database can't be seen from here.
            pipelineBytes = await pipeline.Store.SchemaBytesAsync(ct).ConfigureAwait(false),
            pipelineSchema = pipeline.Store.Schema,
            logBytes = StorageLayout.DirectoryBytes(layout.LogDirectory),
            freeBytes = pipeline.FreeBytes,
            minFreeBytes = pipeline.MinFreeBytes,
            lowDisk = pipeline.LowDisk,
            lastExportUtc = mark.ExportedUtc,
            lastExportBytes = mark.ExportBytes,
            unexportedChanges = mark.Seq > mark.ExportedSeq,
            lastPruneUtc = long.TryParse(lastPrune, NumberStyles.None, CultureInfo.InvariantCulture, out var ms) ? PipelineStore.FromMs(ms) : (DateTimeOffset?)null,
            rows = await pipeline.Store.CountRowsAsync(ct).ConfigureAwait(false),
            retention = policy,
            cacheAds = await deps.Store.CountCurrentAsync(deps.Time.GetUtcNow(), ct).ConfigureAwait(false),
        });
    }

    /// <summary>The ad after an action, with its English title if one is cached (nothing is sent to DeepL here).</summary>
    private static async Task<IResult> ActionAnswerAsync(AdTranslator english, ActionResult result, Candidate? candidate, CancellationToken ct) => result switch
    {
        ActionResult.NotFound => NotFound(),
        ActionResult.NotAllowed => Results.Json(new ApiError("That can't be done to this ad in its current state."), statusCode: StatusCodes.Status409Conflict),
        _ => Results.Json(new
        {
            result = result.ToString().ToLowerInvariant(),
            item = candidate is null
                ? null
                : CandidateItem.From(candidate, await english.ModeAsync(ct).ConfigureAwait(false) == TranslationModes.Off
                    ? null
                    : await english.CachedTitleAsync(candidate.Headline, ct).ConfigureAwait(false)),
        }),
    };

    private static async Task<CandidateDetail> DetailAsync(PipelineStore store, Candidate c, IReadOnlyDictionary<string, string>? titles, CancellationToken ct) => new(
        CandidateItem.From(c, titles), c.OrgNumber, c.Occupation, c.OccupationGroup, c.OccupationField, c.EmploymentType, c.Duration,
        c.DrivingLicenceRequired, c.ExperienceRequired, c.DetailsStatus, c.Description, c.Requirements, c.TextDroppedUtc is not null, c.Origin,
        c.HowToApply,
        await store.ListRatingsAsync(c.Id, ct).ConfigureAwait(false),
        await store.ListDecisionsAsync(c.Id, ct).ConfigureAwait(false),
        await store.ListEventsAsync(c.Id, ct).ConfigureAwait(false));

    /// <summary>Skip reasons and note (skip, reasons), a redo note (redo), a check label (check); nothing else carries any.</summary>
    private static bool TryActionOptions(ActionRequest body, out ActionOptions options, out string error)
    {
        options = ActionOptions.None;
        error = string.Empty;
        var reasons = body.Reasons ?? [];
        var note = PlainText(body.Note) is { Length: > 0 } n ? n : null;
        if (body.Note is { } raw && PlainText(raw) is null)
        {
            error = "The note has control characters.";
            return false;
        }

        switch (body.Action)
        {
            case "skip" or "reasons":
                if (reasons.Count > SkipReasons.All.Count || reasons.Any(r => r is null || !SkipReasons.All.Contains(r)) ||
                    reasons.Distinct(StringComparer.Ordinal).Count() != reasons.Count || note is { Length: > SkipReasons.MaxNote })
                {
                    error = $"Skip reasons are {string.Join(", ", SkipReasons.All)}, each once, with a note of at most {SkipReasons.MaxNote} characters.";
                    return false;
                }

                if (reasons.Contains(SkipReasons.Other) && note is null)
                {
                    error = "\"Other\" needs a note.";
                    return false;
                }

                options = new ActionOptions(reasons, note, null);
                return true;

            case "redo":
                if (note is null || note.Length > ActionOptions.MaxRedoNote)
                {
                    error = $"Say what to change, in at most {ActionOptions.MaxRedoNote} characters.";
                    return false;
                }

                options = new ActionOptions([], note, null);
                return true;

            case "check":
                if (body.Label is not (CheckLabels.HideOk or CheckLabels.ShouldShow))
                {
                    error = $"The label is {CheckLabels.HideOk} or {CheckLabels.ShouldShow}.";
                    return false;
                }

                options = new ActionOptions([], null, body.Label);
                return true;

            default:
                if (reasons.Count > 0 || note is not null || body.Label is not null)
                {
                    error = "That action takes no reasons, note or label.";
                    return false;
                }

                return true;
        }
    }

    private static object SampleJson(PreviewSample s) =>
        new { id = s.Id, headline = s.Headline, employer = s.Employer, place = s.Place, rule = s.Rule, ruleName = RuleEngine.RuleName(s.Rule), reason = s.Reason };

    internal static async Task<T?> ReadAsync<T>(HttpRequest request, CancellationToken ct)
        where T : class
    {
        try
        {
            return await request.ReadFromJsonAsync<T>(WatchProfile.Json, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is JsonException or BadHttpRequestException or InvalidOperationException or NotSupportedException)
        {
            return null;
        }
    }

    internal static bool TryInt(string? text, int fallback, int min, int max, out int value)
    {
        value = fallback;
        return string.IsNullOrEmpty(text) ||
               (int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value) && value >= min && value <= max);
    }

    internal static IResult BadRequest(string message) => Results.Json(new ApiError(message), statusCode: StatusCodes.Status400BadRequest);

    private static IResult NotFound() => Results.Json(new ApiError("No such ad in the pipeline."), statusCode: StatusCodes.Status404NotFound);

    [GeneratedRegex(@"^[0-9A-Za-z_-]{1,40}\z")]
    internal static partial Regex AdId();

    [GeneratedRegex(@"^[a-z0-9][a-z0-9-]{0,39}\z")]
    private static partial Regex SearchId();

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex Ticket();
}
