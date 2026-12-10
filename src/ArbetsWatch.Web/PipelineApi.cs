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
    string? RatingReason,
    IReadOnlyList<string> RatingGaps,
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
    DateTimeOffset StateUtc)
{
    public static CandidateItem From(Candidate c) => new(
        c.Id, c.State, c.Headline, c.Employer, c.Place, c.Worktime, c.PublishedUtc, c.DeadlineUtc, c.Url, c.Rating, c.RatingReason, c.RatingGaps,
        c.DecisionRule, c.DecisionRule is null ? null : RuleEngine.RuleName(c.DecisionRule), c.DecisionReason, c.DuplicateOf, c.CorrectedUtc is not null,
        c.DocStatus, c.DocFolder, c.DocNote, c.AppliedUtc, c.UnpublishedUtc is not null,
        c.UndoState is not null && c.State is not (States.Generating or States.Triaging), c.StateUtc);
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
    string Origin);

internal sealed record ActionRequest(string? Action);

internal sealed record IdRequest(string? Id);

internal sealed record ProfileSaveRequest(JsonElement Profile, int BaseVersion, string? Note);

internal sealed record PreviewRequest(JsonElement Profile, int Days);

internal sealed record DaysRequest(int Days);

internal sealed record ClearRequest(bool IncludeUnexported);

internal sealed record ConfirmRequest(string? Confirm);

/// <summary>
/// The browser's pipeline API: the inbox, the rules screen and the storage screen. Same origin only, with the page's
/// header (<see cref="RequestGuardMiddleware"/>); every write is on the guard's list with a small JSON body.
/// </summary>
internal static partial class PipelineApi
{
    internal const int MaxDays = 90;
    internal const int MaxPage = 200;

    private static readonly TimeSpan TicketLifetime = TimeSpan.FromMinutes(2);
    private static readonly string[] Actions = ["prepare", "skip", "undo", "applied", "keep", "retry"];

    public static void Map(WebApplication app, WebAppDependencies deps, PipelineService pipeline)
    {
        var api = app.MapGroup("/api/pipeline").RequireRateLimiting(WebApp.ApiPolicy);
        var tickets = new ConcurrentDictionary<string, DateTimeOffset>(StringComparer.Ordinal);

        api.MapGet("/status", (CancellationToken ct) => StatusAsync(pipeline, ct));
        api.MapGet("/candidates", async (HttpRequest request, CancellationToken ct) =>
        {
            var tab = request.Query["tab"].ToString();
            if (!States.Tabs.ContainsKey(tab) ||
                !TryInt(request.Query["offset"], 0, 0, 100_000, out var offset) ||
                !TryInt(request.Query["limit"], 100, 1, MaxPage, out var limit))
            {
                return BadRequest("Unknown tab or a number out of range.");
            }

            var items = await pipeline.Store.ListTabAsync(tab, limit + 1, offset, ct).ConfigureAwait(false);
            return Results.Json(new { items = items.Take(limit).Select(CandidateItem.From), more = items.Count > limit });
        });
        api.MapGet("/candidates/{id}", async (string id, CancellationToken ct) =>
            !AdId().IsMatch(id)
                ? BadRequest("Not an ad ID.")
                : await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false) is { } c
                    ? Results.Json(Detail(c))
                    : NotFound());
        api.MapPost("/candidates/{id}/action", async (string id, HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<ActionRequest>(request, ct).ConfigureAwait(false);
            if (!AdId().IsMatch(id) || body?.Action is not { } action || !Actions.Contains(action))
            {
                return BadRequest("Unknown ad or action.");
            }

            var version = (await pipeline.Store.GetProfileAsync(ct).ConfigureAwait(false))?.Version ?? 0;
            var result = await pipeline.Store.ActAsync(id, action, version, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
            return ActionAnswer(result, await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false));
        });
        api.MapPost("/prepare", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<IdRequest>(request, ct).ConfigureAwait(false) is not { Id: { } id } || !AdId().IsMatch(id))
            {
                return BadRequest("Not an ad ID.");
            }

            var result = await pipeline.PrepareFromListAsync(id, ct).ConfigureAwait(false);
            return result is null
                ? Results.Json(new ApiError("That ad is no longer published."), statusCode: StatusCodes.Status404NotFound)
                : ActionAnswer(result.Value, await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false));
        });

        api.MapGet("/profile", async (CancellationToken ct) =>
        {
            var current = await pipeline.Store.GetProfileAsync(ct).ConfigureAwait(false);
            return Results.Json(new
            {
                version = current?.Version ?? 0,
                savedUtc = current?.SavedUtc,
                profile = current is null ? (JsonElement?)null : JsonDocument.Parse(current.Json).RootElement,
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

            pipeline.Wake();
            return Results.Json(new { version = saved.Version, savedUtc = saved.SavedUtc });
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
            });
        });
        api.MapPost("/profile/rerun", async (HttpRequest request, CancellationToken ct) =>
        {
            if (await ReadAsync<DaysRequest>(request, ct).ConfigureAwait(false) is not { Days: >= 1 and <= MaxDays } body)
            {
                return BadRequest($"Re-run covers 1 to {MaxDays} days.");
            }

            var (changed, added) = await pipeline.RerunAsync(body.Days, ct).ConfigureAwait(false);
            return Results.Json(new { changed, added });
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

        api.MapPost("/export-ticket", () =>
        {
            var now = deps.Time.GetUtcNow();
            foreach (var old in tickets.Where(t => t.Value < now).Select(t => t.Key).ToList())
            {
                tickets.TryRemove(old, out _);
            }

            var ticket = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
            tickets[ticket] = now + TicketLifetime;
            return Results.Json(new { url = $"/export/{ticket}" });
        });

        // Opened by navigation so the browser's own download handles it; the ticket is single-use and short-lived.
        app.MapGet("/export/{ticket}", async (string ticket, HttpContext context) =>
        {
            if (!Ticket().IsMatch(ticket) || !tickets.TryRemove(ticket, out var expires) || expires < deps.Time.GetUtcNow())
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            await StreamExportAsync(context, deps, pipeline).ConfigureAwait(false);
        }).RequireRateLimiting(WebApp.UpstreamPolicy);
    }

    /// <summary>Streams an export and, if every byte went out, records which changes it covered.</summary>
    internal static async Task StreamExportAsync(HttpContext context, WebAppDependencies deps, PipelineService pipeline)
    {
        var needed = StorageLayout.DatabaseBytes(pipeline.Layout.PipelineDatabase) * 2;
        if (pipeline.FreeBytes is { } free && free < needed)
        {
            context.Response.StatusCode = StatusCodes.Status507InsufficientStorage;
            await context.Response.WriteAsJsonAsync(new ApiError("Not enough free disk space to copy the database for an export.")).ConfigureAwait(false);
            return;
        }

        var now = deps.Time.GetUtcNow();
        context.Response.ContentType = "application/zip";
        context.Response.Headers.ContentDisposition =
            $"attachment; filename=\"arbetswatch-export-{Core.Time.SwedishTime.ToLocal(now):yyyy-MM-dd-HHmm}.zip\"";
        if (context.Features.Get<IHttpBodyControlFeature>() is { } body)
        {
            body.AllowSynchronousIO = true; // ZipArchive writes synchronously; this response only.
        }

        var (seq, bytes) = await PipelineExport.WriteAsync(context.Response.Body, pipeline.Store, pipeline.Layout, deps.AppVersion, now, context.RequestAborted)
            .ConfigureAwait(false);
        await context.Response.Body.FlushAsync(context.RequestAborted).ConfigureAwait(false);
        if (!context.RequestAborted.IsCancellationRequested)
        {
            await pipeline.Store.MarkExportedAsync(seq, bytes, deps.Time.GetUtcNow(), CancellationToken.None).ConfigureAwait(false);
        }
    }

    private static async Task<IResult> StatusAsync(PipelineService pipeline, CancellationToken ct)
    {
        var counts = await pipeline.Store.CountStatesAsync(ct).ConfigureAwait(false);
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
            tabs = States.Tabs.ToDictionary(t => t.Key, t => t.Value.Sum(s => counts[s])),
            states = counts,
            profileVersion = profile?.Version ?? 0,
            lowDisk = pipeline.LowDisk,
            freeBytes = pipeline.FreeBytes,
            lastExportUtc = mark.ExportedUtc,
            unexportedChanges = mark.Seq > mark.ExportedSeq,
            workers,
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
            pipelineBytes = StorageLayout.DatabaseBytes(layout.PipelineDatabase),
            logBytes = StorageLayout.DirectoryBytes(layout.LogDirectory),
            tempBytes = StorageLayout.DirectoryBytes(layout.TempDirectory),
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

    private static IResult ActionAnswer(ActionResult result, Candidate? candidate) => result switch
    {
        ActionResult.NotFound => NotFound(),
        ActionResult.NotAllowed => Results.Json(new ApiError("That can't be done to this ad in its current state."), statusCode: StatusCodes.Status409Conflict),
        _ => Results.Json(new { result = result.ToString().ToLowerInvariant(), item = candidate is null ? null : CandidateItem.From(candidate) }),
    };

    private static CandidateDetail Detail(Candidate c) => new(
        CandidateItem.From(c), c.OrgNumber, c.Occupation, c.OccupationGroup, c.OccupationField, c.EmploymentType, c.Duration,
        c.DrivingLicenceRequired, c.ExperienceRequired, c.DetailsStatus, c.Description, c.Requirements, c.TextDroppedUtc is not null, c.Origin);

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

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex Ticket();
}
