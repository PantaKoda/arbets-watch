using System.Text;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>What the hard filters see of one ad: where it is and its working hours.</summary>
public sealed record RuleInput
{
    public required string Id { get; init; }

    public required string Headline { get; init; }

    public string? Employer { get; init; }

    public string? CountryId { get; init; }

    public string? RegionId { get; init; }

    public string? MunicipalityId { get; init; }

    public string? PlaceLabel { get; init; }

    public string? WorktimeId { get; init; }

    public string? WorktimeLabel { get; init; }

    /// <summary>Publication time, or first sighting when the ad has none.</summary>
    public DateTimeOffset When { get; init; }

    /// <summary>Optional fetched details (no longer used for filtering, kept for compatibility).</summary>
    public AdFacts? Facts { get; init; }
}

public enum Verdict
{
    Kept,
    Dropped,
    Duplicate,
}

/// <summary>Kept for backward compatibility with stored candidate records and exports.</summary>
public sealed record SearchMatch(string Id, string Name);

/// <summary>One decision: kept or dropped, by which hard filter, and why in a sentence.</summary>
public sealed record RuleDecision(Verdict Verdict, string Rule, string Reason, string? DuplicateOf = null)
{
    public bool Kept => Verdict == Verdict.Kept;

    /// <summary>Always empty with hard-filter-only evaluation; kept for stored schema compatibility.</summary>
    public IReadOnlyList<SearchMatch> Matched { get; init; } = [];

    /// <summary>Always false: places and working hours are known from the ad cache alone.</summary>
    public bool Unsure { get; init; }
}

/// <summary>Kept for backward compatibility with store signatures.</summary>
public sealed record RepostMatch(string AdId, DateTimeOffset When);

/// <summary>Kept for backward compatibility with store signatures.</summary>
public delegate RepostMatch? RepostLookup(string adId, string orgNumber, string headlineKey, DateTimeOffset from, DateTimeOffset when);

/// <summary>
/// The hard filters from the JobTech API itself: places (län/municipalities) and working hours. Pure: the same input
/// always yields the same decision, with no dependence on fetched descriptions or soft keyword rules.
/// </summary>
public static class RuleEngine
{
    /// <summary>Rule IDs in evaluation order.</summary>
    public static readonly IReadOnlyList<(string Id, string Name)> Rules =
    [
        ("places", "Places"),
        ("worktime", "Working hours"),
    ];

    public static RuleDecision Evaluate(WatchProfile profile, RuleInput ad, PlaceCatalog places, RepostLookup? reposts = null)
    {
        var filter = profile.ToFilter();
        if (!AdMatcher.MatchesGeography(filter, ad.CountryId, ad.RegionId, ad.MunicipalityId))
        {
            return Drop("places", $"Dropped: {Quote(ad.PlaceLabel ?? "no place given")} is outside the chosen places ({PlaceNames(profile, places)}).");
        }

        if (!AdMatcher.MatchesWorktime(filter.Worktime, ad.WorktimeId))
        {
            return Drop("worktime", $"Dropped: working hours are {Quote(ad.WorktimeLabel ?? "not specified")}, not one of the chosen ({string.Join(", ", profile.Worktime.Select(WorktimeName))}).");
        }

        var reason = new StringBuilder("Kept: in ")
            .Append(ad.PlaceLabel ?? "the chosen places")
            .Append(", ")
            .Append(ad.WorktimeLabel ?? "working hours not specified")
            .Append('.');

        return new RuleDecision(Verdict.Kept, "kept", reason.ToString());
    }

    /// <summary>Normalised headline key (lower case, letters and digits only, single spaces).</summary>
    public static string HeadlineKey(string headline)
    {
        var builder = new StringBuilder(headline.Length);
        var space = false;
        foreach (var c in headline.Normalize(NormalizationForm.FormC).ToLowerInvariant())
        {
            if (char.IsLetterOrDigit(c))
            {
                if (space && builder.Length > 0)
                {
                    builder.Append(' ');
                }

                builder.Append(c);
                space = false;
            }
            else
            {
                space = true;
            }
        }

        return builder.ToString();
    }

    public static string Fold(string text) => text.Normalize(NormalizationForm.FormC).ToLowerInvariant();

    public static string RuleName(string id) => Rules.FirstOrDefault(r => r.Id == id).Name ?? (id == "kept" ? "Kept" : id);

    private static RuleDecision Drop(string rule, string reason) => new(Verdict.Dropped, rule, reason);

    private static string PlaceNames(WatchProfile profile, PlaceCatalog places)
    {
        if (profile.Places.AllSweden)
        {
            return "All of Sweden";
        }

        var names = profile.Places.Regions.Select(r => places.FindRegion(r)?.Label ?? r)
            .Concat(profile.Places.Municipalities.Select(m => places.FindMunicipality(m)?.Label ?? m))
            .ToList();
        return names.Count <= 4 ? string.Join(", ", names) : $"{string.Join(", ", names.Take(3))} and {names.Count - 3} more";
    }

    private static string WorktimeName(string w) => w switch
    {
        "full" => "Heltid",
        "part" => "Deltid",
        _ => "not specified",
    };

    private static string Quote(string? text) => $"“{text}”";
}
