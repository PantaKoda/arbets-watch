using System.Text.RegularExpressions;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Web.Hosting;
using ArbetsWatch.Web.Pipeline;

namespace ArbetsWatch.Web;

internal sealed record ClaimRequest(string? ClaimId, int Max);

internal sealed record RatingItem(string? Id, string? Verdict, int? Score, string? Reason, IReadOnlyList<string>? Gaps, string? Model, int? PreferenceVersion);

internal sealed record RatingsRequest(IReadOnlyList<RatingItem>? Ratings);

internal sealed record DocumentStatusRequest(string? Id, string? Status, string? Folder, string? Note);

internal sealed record WorkerRating(string Verdict, int? Score, string? Reason, IReadOnlyList<string> Gaps, string? Model, int? PreferenceVersion);

/// <summary>The owner's preference text as the triage worker gets it; version 0 and empty fields when none was written.</summary>
internal sealed record WorkerPreferences(int Version, string Wants, string Avoids, string DealBreakers)
{
    public static WorkerPreferences From(PreferenceText? p) =>
        p is null ? new(0, string.Empty, string.Empty, string.Empty) : new(p.Version, p.Wants, p.Avoids, p.DealBreakers);
}

/// <summary>An ad as a worker gets it: everything needed to rate it or write papers for it, nothing about the owner.</summary>
internal sealed record WorkerAd(
    string Id,
    string Headline,
    string? Employer,
    string? OrgNumber,
    string? Place,
    string? Worktime,
    DateTimeOffset? PublishedUtc,
    DateTimeOffset? DeadlineUtc,
    DateTimeOffset? LastPublicationUtc,
    string? Url,
    Concept? Occupation,
    Concept? OccupationGroup,
    Concept? OccupationField,
    Concept? EmploymentType,
    Concept? Duration,
    bool? DrivingLicenceRequired,
    bool? ExperienceRequired,
    string? Description,
    IReadOnlyList<AdRequirement> Requirements,
    string? KeptBecause,
    WorkerRating? Rating,
    HowToApply? HowToApply,
    string? RedoNote,
    DateTimeOffset? LeaseUntilUtc,
    IReadOnlyList<SearchMatch> MatchedSearches)
{
    public static WorkerAd From(Candidate c) => new(
        c.Id, c.Headline, c.Employer, c.OrgNumber, c.Place, c.Worktime, c.PublishedUtc, c.DeadlineUtc, c.LastPublicationUtc, c.Url,
        c.Occupation, c.OccupationGroup, c.OccupationField, c.EmploymentType, c.Duration, c.DrivingLicenceRequired, c.ExperienceRequired,
        c.Description, c.Requirements, c.DecisionReason,
        c.Rating is null ? null : new WorkerRating(c.Rating, c.Score, c.RatingReason, c.RatingGaps, c.RatingModel, c.PreferenceVersion),
        c.HowToApply, c.RedoNote, c.LeaseUntilUtc, c.MatchedSearches);
}

/// <summary>
/// The API for the owner's own scripts (docs/pipeline.md, "Worker API"). Bearer tokens, one scope each: triage, documents,
/// backup. A missing or unknown token gets 401, a token of another scope 403, both without detail. Every write is
/// idempotent: a retried claim returns the same ads, a repeated rating or status is <c>unchanged</c>.
/// </summary>
internal static partial class WorkerApi
{
    internal const string Policy = "worker";
    internal const int MaxTriageClaim = 25;
    internal const int MaxDocumentClaim = 5;
    internal const int MaxRatings = 50;
    internal const int MaxFolder = 120;
    internal const int MaxNote = 500;
    internal const int MaxModel = 80;

    /// <summary>Recent decisions sent with a triage claim: this many "wanted" and as many "not wanted".</summary>
    internal const int ExamplesEach = 4;

    public static void Map(WebApplication app, WebAppDependencies deps, PipelineService pipeline, WorkerAuth auth)
    {
        var worker = app.MapGroup("/api/worker").RequireRateLimiting(Policy);

        worker.MapPost("/triage/claim", (HttpRequest request, CancellationToken ct) =>
            ClaimAsync(request, "triage", MaxTriageClaim, deps, pipeline, ct)).AddEndpointFilter(Require(auth, WorkerScope.Triage, pipeline, deps));
        worker.MapPost("/triage/ratings", (HttpRequest request, CancellationToken ct) =>
            RateAsync(request, deps, pipeline, ct)).AddEndpointFilter(Require(auth, WorkerScope.Triage, pipeline, deps));
        worker.MapPost("/documents/claim", (HttpRequest request, CancellationToken ct) =>
            ClaimAsync(request, "documents", MaxDocumentClaim, deps, pipeline, ct)).AddEndpointFilter(Require(auth, WorkerScope.Documents, pipeline, deps));
        worker.MapPost("/documents/status", (HttpRequest request, CancellationToken ct) =>
            DocumentStatusAsync(request, deps, pipeline, ct)).AddEndpointFilter(Require(auth, WorkerScope.Documents, pipeline, deps));
        worker.MapGet("/backup/status", async (CancellationToken ct) =>
        {
            var mark = await pipeline.Store.ExportMarkAsync(ct).ConfigureAwait(false);
            return Results.Json(new { lastExportUtc = mark.ExportedUtc, lastExportBytes = mark.ExportBytes, unexportedChanges = mark.Seq > mark.ExportedSeq });
        }).AddEndpointFilter(Require(auth, WorkerScope.Backup, pipeline, deps));
        worker.MapGet("/backup/export", async (HttpContext context) =>
        {
            await PipelineApi.StreamExportAsync(context, deps, pipeline).ConfigureAwait(false);
            return Results.Empty;
        }).AddEndpointFilter(Require(auth, WorkerScope.Backup, pipeline, deps));
    }

    private static Func<EndpointFilterInvocationContext, EndpointFilterDelegate, ValueTask<object?>> Require(
        WorkerAuth auth, WorkerScope scope, PipelineService pipeline, WebAppDependencies deps) =>
        async (context, next) =>
        {
            var granted = auth.Authenticate(context.HttpContext.Request);
            if (granted is null)
            {
                context.HttpContext.Response.Headers.WWWAuthenticate = "Bearer";
                return Results.Json(new ApiError("A valid worker token is needed."), statusCode: StatusCodes.Status401Unauthorized);
            }

            if (granted != scope)
            {
                return Results.Json(new ApiError("This token isn't for that."), statusCode: StatusCodes.Status403Forbidden);
            }

            await pipeline.Store.SetMetaAsync(MetaKeys.WorkerSeenPrefix + scope.ToString().ToLowerInvariant(),
                PipelineStore.Invariant(PipelineStore.Ms(deps.Time.GetUtcNow()))).ConfigureAwait(false);
            return await next(context).ConfigureAwait(false);
        };

    private static async Task<IResult> ClaimAsync(HttpRequest request, string scope, int maxClaim, WebAppDependencies deps, PipelineService pipeline, CancellationToken ct)
    {
        var body = await PipelineApi.ReadAsync<ClaimRequest>(request, ct).ConfigureAwait(false);
        if (body?.ClaimId is not { } claimId || !ClaimId().IsMatch(claimId) || body.Max < 1 || body.Max > maxClaim)
        {
            return PipelineApi.BadRequest($"Send a claimId (8–64 letters, digits, '-' or '_') and max from 1 to {maxClaim}.");
        }

        var ads = await pipeline.Store.ClaimAsync(scope, claimId, body.Max, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
        var leaseUntilUtc = ads.Count == 0 ? (DateTimeOffset?)null : ads.Min(a => a.LeaseUntilUtc);
        if (scope != "triage")
        {
            return Results.Json(new { claimId, leaseUntilUtc, items = ads.Select(WorkerAd.From) });
        }

        // What the rating should be made against: the preference text (its version goes back with each rating) and a
        // small, balanced set of the owner's own recent decisions.
        var (preferences, examples) = await pipeline.Store.WorkerContextAsync(ExamplesEach, ct).ConfigureAwait(false);
        return Results.Json(new
        {
            claimId,
            leaseUntilUtc,
            items = ads.Select(WorkerAd.From),
            preferences = WorkerPreferences.From(preferences),
            examples,
        });
    }

    private static async Task<IResult> RateAsync(HttpRequest request, WebAppDependencies deps, PipelineService pipeline, CancellationToken ct)
    {
        var body = await PipelineApi.ReadAsync<RatingsRequest>(request, ct).ConfigureAwait(false);
        if (body?.Ratings is not { Count: > 0 and <= MaxRatings } items)
        {
            return PipelineApi.BadRequest($"Send 1 to {MaxRatings} ratings.");
        }

        var ratings = new List<RatingInput>(items.Count);
        foreach (var item in items)
        {
            if (item?.Id is not { } id || !PipelineApi.AdId().IsMatch(id))
            {
                return PipelineApi.BadRequest("Every rating needs an ad ID.");
            }

            if (item.Verdict is not (Ratings.Strong or Ratings.Possible or Ratings.No))
            {
                return PipelineApi.BadRequest($"Ad {id}: the verdict is strong, possible or no.");
            }

            var reason = Clean(item.Reason);
            if (reason is null || reason.Length > Ratings.MaxReason || HasControl(item.Reason))
            {
                return PipelineApi.BadRequest($"Ad {id}: the reason is 1 to {Ratings.MaxReason} characters.");
            }

            var gaps = (item.Gaps ?? []).Select(Clean).ToList();
            if (gaps.Count > Ratings.MaxGaps || gaps.Any(g => g is null || g.Length > Ratings.MaxGap) || (item.Gaps ?? []).Any(HasControl))
            {
                return PipelineApi.BadRequest($"Ad {id}: at most {Ratings.MaxGaps} gaps of 1 to {Ratings.MaxGap} characters.");
            }

            if (item.Score is not (>= 0 and <= 100))
            {
                return PipelineApi.BadRequest($"Ad {id}: the score is a whole number from 0 to 100.");
            }

            var model = Clean(item.Model);
            if (model is null || model.Length > MaxModel || !Model().IsMatch(model))
            {
                return PipelineApi.BadRequest($"Ad {id}: the model label is 1 to {MaxModel} letters, digits, spaces and . _ - : / @ +.");
            }

            if (item.PreferenceVersion is not { } preferenceVersion || preferenceVersion is < 0 or > 1_000_000)
            {
                return PipelineApi.BadRequest($"Ad {id}: send the preferenceVersion the rating was made against (0 if there was none).");
            }

            ratings.Add(new RatingInput(id, item.Verdict, item.Score.Value, reason, [.. gaps.OfType<string>()], model, preferenceVersion));
        }

        if (ratings.Select(r => r.Id).Distinct(StringComparer.Ordinal).Count() != ratings.Count)
        {
            return PipelineApi.BadRequest("Each ad may be rated once per request.");
        }

        var results = await pipeline.Store.RateAsync(ratings, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
        return Results.Json(new { results });
    }

    private static async Task<IResult> DocumentStatusAsync(HttpRequest request, WebAppDependencies deps, PipelineService pipeline, CancellationToken ct)
    {
        var body = await PipelineApi.ReadAsync<DocumentStatusRequest>(request, ct).ConfigureAwait(false);
        if (body?.Id is not { } id || !PipelineApi.AdId().IsMatch(id) || body.Status is not ("ready" or "failed"))
        {
            return PipelineApi.BadRequest("Send an ad ID and a status of ready or failed.");
        }

        var folder = Clean(body.Folder);
        if (body.Status == "ready" && folder is null)
        {
            return PipelineApi.BadRequest("A ready status needs the folder name.");
        }

        if (folder is not null && (folder.Length > MaxFolder || HasControl(body.Folder) || !Folder().IsMatch(folder) || folder is "." or ".."))
        {
            return PipelineApi.BadRequest($"The folder is a name of up to {MaxFolder} letters, digits, spaces and . _ - ( ), not a path.");
        }

        var note = Clean(body.Note);
        if (note is { Length: > MaxNote } || HasControl(body.Note))
        {
            return PipelineApi.BadRequest($"The note is at most {MaxNote} characters.");
        }

        var result = await pipeline.Store.ReportDocumentsAsync(id, body.Status, folder, note, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
        return result.Result == "unknown"
            ? Results.Json(new ApiError("No such ad in the pipeline."), statusCode: StatusCodes.Status404NotFound)
            : Results.Json(result);
    }

    /// <summary>Line breaks become spaces, then trimmed; empty is null.</summary>
    private static string? Clean(string? text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.ReplaceLineEndings(" ").Trim();

    /// <summary>Text with control characters (other than line breaks) is refused outright.</summary>
    private static bool HasControl(string? text) => text is not null && text.ReplaceLineEndings(" ").Any(char.IsControl);

    [GeneratedRegex(@"^[A-Za-z0-9_-]{8,64}\z")]
    private static partial Regex ClaimId();

    [GeneratedRegex(@"^[\p{L}\p{N} ._()\-]+\z")]
    private static partial Regex Folder();

    [GeneratedRegex(@"^[A-Za-z0-9 ._:/@+\-]+\z")]
    private static partial Regex Model();
}
