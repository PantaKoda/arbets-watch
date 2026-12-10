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
        ["review"] = [New, Triaging, Shortlisted, Pending],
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

public sealed record RatingInput(string Id, string Verdict, string Reason, IReadOnlyList<string> Gaps);

public sealed record ItemResult(string Id, string Result);

/// <summary>How long each class of data is kept (days). App policy; docs/pipeline.md, "Retention".</summary>
public sealed record RetentionPolicy
{
    public int DroppedDays { get; init; } = 30;

    public int RejectedDays { get; init; } = 30;

    public int UnpublishedDays { get; init; } = 30;

    public int TextDays { get; init; } = 14;

    public int AppliedRowDays { get; init; } = 180;

    public int CorrectionDays { get; init; } = 365;

    public bool IsValid =>
        new[] { DroppedDays, RejectedDays, UnpublishedDays, TextDays, AppliedRowDays, CorrectionDays }.All(d => d is >= 1 and <= 3650);
}

/// <summary>What a prune would delete (or did), per class.</summary>
public sealed record PrunePlan(
    int DroppedRows,
    int RejectedRows,
    int UnpublishedRows,
    int AppliedRows,
    int TextsDropped,
    int Corrections,
    int Fingerprints,
    int HeldBackUnexported)
{
    public int Total => DroppedRows + RejectedRows + UnpublishedRows + AppliedRows + TextsDropped + Corrections;
}
