using ArbetsWatch.Core.Details;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>Candidate states (docs/pipeline.md, "States").</summary>
public static class States
{
    /// <summary>Waiting for its details from JobSearch; the rules run once they arrive.</summary>
    public const string Pending = "pending";
    public const string New = "new";
    public const string Triaging = "triaging";
    public const string Shortlisted = "shortlisted";
    public const string Rejected = "rejected";
    public const string Approved = "approved";
    public const string Skipped = "skipped";
    public const string Generating = "generating";
    public const string Ready = "ready";
    public const string Applied = "applied";
    public const string Filtered = "filtered";
    public const string Duplicate = "duplicate";

    public static readonly IReadOnlyList<string> All =
        [Pending, New, Triaging, Shortlisted, Rejected, Approved, Skipped, Generating, Ready, Applied, Filtered, Duplicate];

    /// <summary>The browser's tabs and the states each shows.</summary>
    public static readonly IReadOnlyDictionary<string, string[]> Tabs = new Dictionary<string, string[]>(StringComparer.Ordinal)
    {
        // Ads still waiting for their details are not listed: most are dropped once read. Their count is in the status.
        ["review"] = [New, Triaging, Shortlisted],
        ["hidden"] = [Shortlisted],
        ["progress"] = [Approved, Generating, Ready],
        ["applied"] = [Applied],
        ["rejected"] = [Rejected, Skipped],
        ["filtered"] = [Filtered, Duplicate],
    };
}

public static class Ratings
{
    public const string Strong = "strong";
    public const string Possible = "possible";
    public const string No = "no";

    public const int MaxReason = 200;
    public const int MaxGaps = 3;
    public const int MaxGap = 80;
}

/// <summary>One ad in the pipeline, as stored.</summary>
public sealed record Candidate
{
    public required string Id { get; init; }

    /// <summary>feed (new ad), backfill (re-run) or manual ("Prepare papers" from the full list).</summary>
    public required string Origin { get; init; }

    public DateTimeOffset AddedUtc { get; init; }

    public DateTimeOffset? FirstSeenUtc { get; init; }

    public DateTimeOffset? PublishedUtc { get; init; }

    public DateTimeOffset? LastPublicationUtc { get; init; }

    public DateTimeOffset? DeadlineUtc { get; init; }

    public required string Headline { get; init; }

    public string? Employer { get; init; }

    public string? OrgNumber { get; init; }

    public string? Place { get; init; }

    public string? Worktime { get; init; }

    public string? Url { get; init; }

    public string? CountryId { get; init; }

    public string? RegionId { get; init; }

    public string? MunicipalityId { get; init; }

    public string? WorktimeId { get; init; }

    public Concept? Occupation { get; init; }

    public Concept? OccupationGroup { get; init; }

    public Concept? OccupationField { get; init; }

    public Concept? EmploymentType { get; init; }

    public Concept? Duration { get; init; }

    public bool? DrivingLicenceRequired { get; init; }

    public bool? ExperienceRequired { get; init; }

    public string? Description { get; init; }

    public IReadOnlyList<AdRequirement> Requirements { get; init; } = [];

    public DateTimeOffset? TextDroppedUtc { get; init; }

    /// <summary>pending, ok or missing (JobSearch never had it; only cache fields are known).</summary>
    public required string DetailsStatus { get; init; }

    public int DetailsAttempts { get; init; }

    public required string State { get; init; }

    public DateTimeOffset StateUtc { get; init; }

    public DateTimeOffset? LeaseUntilUtc { get; init; }

    public string? UndoState { get; init; }

    public string? Decision { get; init; }

    public string? DecisionRule { get; init; }

    public string? DecisionReason { get; init; }

    public int? DecisionVersion { get; init; }

    public string? DuplicateOf { get; init; }

    public DateTimeOffset? CorrectedUtc { get; init; }

    public string? Rating { get; init; }

    public string? RatingReason { get; init; }

    public IReadOnlyList<string> RatingGaps { get; init; } = [];

    public DateTimeOffset? RatedUtc { get; init; }

    public string? DocStatus { get; init; }

    public string? DocFolder { get; init; }

    public string? DocNote { get; init; }

    public DateTimeOffset? DocUtc { get; init; }

    public DateTimeOffset? AppliedUtc { get; init; }

    public DateTimeOffset? UnpublishedUtc { get; init; }

    public long Seq { get; init; }

    /// <summary>When the owner first acted on this ad (prepare, skip, applied, keep). Such ads are kept for good.</summary>
    public DateTimeOffset? ActedUtc { get; init; }

    /// <summary>The latest rating's score, 0–100.</summary>
    public int? Score { get; init; }

    /// <summary>The model label the worker gave with the latest rating.</summary>
    public string? RatingModel { get; init; }

    /// <summary>The preference text version the latest rating was made against (0: there was none).</summary>
    public int? PreferenceVersion { get; init; }

    public HowToApply? HowToApply { get; init; }

    /// <summary>The owner's note when sending ready papers back to be done again; delivered with the documents claim.</summary>
    public string? RedoNote { get; init; }

    /// <summary>The owner's label from a weekly check of hidden ads: hide_ok or should_show.</summary>
    public string? CheckLabel { get; init; }

    /// <summary>The searches the ad passed when it was last decided (all of them); empty with no searches, or when dropped.</summary>
    public IReadOnlyList<SearchMatch> MatchedSearches { get; init; } = [];

    /// <summary>What the rules see; facts only when JobSearch answered.</summary>
    public RuleInput ToRuleInput() => new()
    {
        Id = Id,
        Headline = Headline,
        Employer = Employer,
        CountryId = CountryId,
        RegionId = RegionId,
        MunicipalityId = MunicipalityId,
        PlaceLabel = Place,
        WorktimeId = WorktimeId,
        WorktimeLabel = Worktime,
        When = PublishedUtc ?? FirstSeenUtc ?? AddedUtc,
        Facts = DetailsStatus == "ok"
            ? new AdFacts
            {
                Id = Id,
                Headline = Headline,
                Employer = Employer,
                OrgNumber = OrgNumber,
                Occupation = Occupation,
                OccupationGroup = OccupationGroup,
                OccupationField = OccupationField,
                EmploymentType = EmploymentType,
                Duration = Duration,
                DrivingLicenceRequired = DrivingLicenceRequired,
                ExperienceRequired = ExperienceRequired,
                ApplicationDeadline = DeadlineUtc,
                Description = Description,
                Requirements = Requirements,
            }
            : null,
    };
}

/// <summary>An ad from the cache that becomes a candidate: where and when, before its details are known.</summary>
public sealed record NewCandidate(
    string Id,
    string Headline,
    string? Employer,
    string? Url,
    string? CountryId,
    string? RegionId,
    string? MunicipalityId,
    string? Place,
    string? WorktimeId,
    string? Worktime,
    DateTimeOffset? PublishedUtc,
    DateTimeOffset? LastPublicationUtc,
    DateTimeOffset FirstSeenUtc)
{
    /// <summary>What the rules can see before the details are fetched.</summary>
    public RuleInput ToRuleInput() => new()
    {
        Id = Id,
        Headline = Headline,
        Employer = Employer,
        CountryId = CountryId,
        RegionId = RegionId,
        MunicipalityId = MunicipalityId,
        PlaceLabel = Place,
        WorktimeId = WorktimeId,
        WorktimeLabel = Worktime,
        When = PublishedUtc ?? FirstSeenUtc,
    };
}

public sealed record ProfileVersion(int Version, DateTimeOffset SavedUtc, string Json, string? Note);

public enum ActionResult
{
    Done,
    Unchanged,
    NotFound,
    NotAllowed,
}

/// <summary>A worker's rating. <paramref name="PreferenceVersion"/> is 0 when the owner had written no preference text.</summary>
public sealed record RatingInput(string Id, string Verdict, int Score, string Reason, IReadOnlyList<string> Gaps, string Model, int PreferenceVersion);

/// <summary>How to apply, as the ad publishes it: plain text and a checked link, shown as text only.</summary>
public sealed record HowToApply(string? Url, string? Email, string? Reference, string? Information, string? Other, bool ViaPlatsbanken)
{
    public static HowToApply? From(Core.Details.AdApplication a)
    {
        var how = new HowToApply(
            Cap(a.Link?.AbsoluteUri, 500), Cap(a.Email, 200), Cap(a.Reference, 200), Cap(a.Information, 2000), Cap(a.Other, 2000), a.ViaPlatsbanken);
        return a.HasAny || how.Reference is not null ? how : null;
    }

    private static string? Cap(string? text, int max) => text is not null && text.Length > max ? text[..max] : text;
}

public sealed record ItemResult(string Id, string Result);

/// <summary>
/// How long ads the owner never acted on are kept (days). Ads acted on are the data set and are never pruned. App
/// policy; docs/pipeline.md, "Retention".
/// </summary>
public sealed record RetentionPolicy
{
    /// <summary>Ads the rules dropped (filtered out, reposts).</summary>
    public int DroppedDays { get; init; } = 30;

    /// <summary>Ads left untouched in To review after they stopped being published.</summary>
    public int UnpublishedDays { get; init; } = 30;

    public bool IsValid => DroppedDays is >= 1 and <= 3650 && UnpublishedDays is >= 1 and <= 3650;
}

/// <summary>What a prune would delete (or did).</summary>
public sealed record PrunePlan(int DroppedRows, int UnpublishedRows, int Fingerprints, int HeldBackUnexported)
{
    public int Total => DroppedRows + UnpublishedRows;
}

/// <summary>
/// Which rated ads To review leaves out: none (off, the default: a "no" is only sorted last), those rated "no", or those
/// scored below a threshold. Computed when listing, so changing it changes nothing stored.
/// </summary>
public sealed record HideSetting(string Mode, int BelowScore)
{
    public const string Off = "off";
    public const string No = "no";
    public const string Below = "below";

    public static readonly HideSetting Default = new(Off, 40);

    public bool IsValid => Mode is Off or No or Below && BelowScore is >= 0 and <= 100;

    /// <summary>A SQL condition on the candidate row; the score is a checked integer, so it is safe to inline.</summary>
    internal string Sql => Mode switch
    {
        No => "rating = 'no'",
        Below => $"score < {BelowScore}",
        _ => "FALSE",
    };

    public override string ToString() => Mode == Below ? $"below:{BelowScore}" : Mode;

    public static HideSetting Parse(string? text)
    {
        if (text is No)
        {
            return Default with { Mode = No };
        }

        return text is { } t && t.StartsWith("below:", StringComparison.Ordinal) &&
               int.TryParse(t.AsSpan(6), System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var score) && score <= 100
            ? new HideSetting(Below, score)
            : Default;
    }
}

public sealed record PipelineSettings(HideSetting Hide, int NoReplyWeeks)
{
    public const int DefaultNoReplyWeeks = 4;
    public const int MinWeeks = 1;
    public const int MaxWeeks = 52;
}

/// <summary>The owner's plain-text preferences, versioned. Stored on the server and sent to the triage worker.</summary>
public sealed record PreferenceText(int Version, DateTimeOffset SavedUtc, string Wants, string Avoids, string DealBreakers, string? Note)
{
    public const int MaxField = 4000;
}

public sealed record DecisionRecord(long Id, DateTimeOffset DecidedUtc, string Action, string From, string To, IReadOnlyList<string> Reasons, string? Note, string HideSetting);

public sealed record RatingRecord(DateTimeOffset RatedUtc, string Verdict, int Score, string Reason, IReadOnlyList<string> Gaps, string Model, int PreferenceVersion);

/// <summary>One of the owner's recent decisions, as an example for the triage worker.</summary>
public sealed record DecisionExample(
    string Id, string Outcome, string Headline, string? Employer, string? Occupation, string? OccupationField, string? Place, string? Worktime,
    string? EmploymentType, DateTimeOffset DecidedUtc, IReadOnlyList<string> Reasons, string? Note);

public sealed record WhatIfItem(string Id, string Headline, string? Employer, string Verdict, int Score);

public sealed record WhatIf(string Setting, int Prepared, int Rated, int WouldHide, IReadOnlyList<WhatIfItem> Items);

public sealed record HiddenCheck(bool Due, DateTimeOffset? LastCheckUtc, int Hidden, IReadOnlyList<Candidate> Items)
{
    public const int Size = 5;
}

/// <summary>A dated event in an ad's application history. The owner's carry <see cref="Date"/>; the server's <see cref="AtUtc"/>.</summary>
public sealed record AppEvent(long Id, string Kind, string Source, DateOnly? Date, DateTimeOffset? AtUtc, string? Note, DateTimeOffset CreatedUtc);

public sealed record FollowUp(string Id, string Headline, string? Employer, DateOnly Applied);

public static class AppEvents
{
    public const string Applied = "applied";
    public const string NotApplying = "not_applying";
    public const int MaxNote = 500;

    /// <summary>What the owner can record.</summary>
    public static readonly IReadOnlySet<string> OwnerKinds = new HashSet<string>(StringComparer.Ordinal)
    {
        Applied, "interview", "rejection", "offer", "no_reply", NotApplying,
    };

    /// <summary>Events that answer an application: after one of these, no "no reply" is suggested.</summary>
    public static readonly IReadOnlySet<string> Outcomes = new HashSet<string>(StringComparer.Ordinal) { "interview", "rejection", "offer", "no_reply" };
}

public static class SkipReasons
{
    public const string Other = "other";
    public const int MaxNote = 300;

    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.Ordinal)
    {
        "wrong_field", "wrong_level", "too_far", "language", "employer", Other,
    };
}

public static class CheckLabels
{
    public const string HideOk = "hide_ok";
    public const string ShouldShow = "should_show";
}

/// <summary>What an action may carry: skip reasons and note, a redo note, or a check label.</summary>
public sealed record ActionOptions(IReadOnlyList<string> Reasons, string? Note, string? Label)
{
    public static readonly ActionOptions None = new([], null, null);

    public const int MaxRedoNote = 500;
}
