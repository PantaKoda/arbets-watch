using System.Globalization;
using System.Text;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>What the rules see of one ad: where and when from the ad cache, the rest from <see cref="AdFacts"/>.</summary>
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

    /// <summary>Publication time, or first sighting when the ad has none: the clock repost detection uses.</summary>
    public DateTimeOffset When { get; init; }

    /// <summary>Null when the details could not be fetched: rules that need them are then not applied, and say so.</summary>
    public AdFacts? Facts { get; init; }
}

public enum Verdict
{
    Kept,
    Dropped,
    Duplicate,
}

/// <summary>One decision: kept or dropped, by which rule, why in a sentence, and for a repost the first ad.</summary>
public sealed record RuleDecision(Verdict Verdict, string Rule, string Reason, string? DuplicateOf = null)
{
    public bool Kept => Verdict == Verdict.Kept;
}

/// <summary>An earlier ad by the same employer with the same normalised title.</summary>
public sealed record RepostMatch(string AdId, DateTimeOffset When);

/// <summary>Finds the earliest other ad with this organisation number and title key, at or before <c>when</c> and within the window.</summary>
public delegate RepostMatch? RepostLookup(string adId, string orgNumber, string headlineKey, DateTimeOffset from, DateTimeOffset when);

/// <summary>
/// The keep/drop rules, applied in a fixed order; the first rule that drops an ad decides, so each dropped ad has exactly
/// one responsible rule. Rules that need details the ad doesn't have are skipped, never guessed. Pure: the same input
/// gives the same decision, which is what makes the preview equal to the applied result.
/// </summary>
public static class RuleEngine
{
    /// <summary>Rule IDs in evaluation order, with the names the rules screen shows.</summary>
    public static readonly IReadOnlyList<(string Id, string Name)> Rules =
    [
        ("places", "Places"),
        ("worktime", "Working hours"),
        ("occupationField", "Occupation field"),
        ("occupationGroup", "Occupation group"),
        ("employmentType", "Employment type"),
        ("duration", "Duration"),
        ("employer", "Excluded employer"),
        ("drivingLicence", "Driving licence required"),
        ("experience", "Experience required"),
        ("titleExclude", "Title excludes"),
        ("titleRequire", "Title requires"),
        ("descriptionExclude", "Description excludes"),
        ("descriptionRequire", "Description requires"),
        ("repost", "Repost"),
    ];

    public static RuleDecision Evaluate(WatchProfile profile, RuleInput ad, PlaceCatalog places, RepostLookup? reposts)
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

        var facts = ad.Facts;
        var notes = new List<string>();
        var checks = new List<string>();

        if (ConceptCheck(profile.OccupationFields, facts?.OccupationField, facts is null, "occupationField", "occupation field", notes, checks) is { } field)
        {
            return field;
        }

        if (ConceptCheck(profile.OccupationGroups, facts?.OccupationGroup, facts is null, "occupationGroup", "occupation group", notes, checks) is { } group)
        {
            return group;
        }

        if (ConceptCheck(profile.EmploymentTypes, facts?.EmploymentType, facts is null, "employmentType", "employment type", notes, checks) is { } employment)
        {
            return employment;
        }

        if (ConceptCheck(profile.Durations, facts?.Duration, facts is null, "duration", "duration", notes, checks) is { } duration)
        {
            return duration;
        }

        if (profile.ExcludeEmployers.Count > 0)
        {
            var name = Fold(facts?.Employer ?? ad.Employer ?? string.Empty);
            foreach (var entry in profile.ExcludeEmployers)
            {
                if (AdFactsParser.OrgNumber(entry) is { } org)
                {
                    if (facts?.OrgNumber == org)
                    {
                        return Drop("employer", $"Dropped: the employer's organisation number {FormatOrg(org)} is on the exclude list.");
                    }
                }
                else if (name.Length > 0 && name.Contains(Fold(entry), StringComparison.Ordinal))
                {
                    return Drop("employer", $"Dropped: the employer {Quote(facts?.Employer ?? ad.Employer)} matches {Quote(entry)} on the exclude list.");
                }
            }

            checks.Add("employer not excluded");
        }

        if (profile.DropIfDrivingLicenceRequired)
        {
            if (facts is null)
            {
                notes.Add("driving licence not checked");
            }
            else if (facts.DrivingLicenceRequired == true)
            {
                return Drop("drivingLicence", "Dropped: the ad requires a driving licence.");
            }
            else
            {
                checks.Add("no driving licence required");
            }
        }

        if (profile.DropIfExperienceRequired)
        {
            if (facts is null)
            {
                notes.Add("experience not checked");
            }
            else if (facts.ExperienceRequired == true)
            {
                return Drop("experience", "Dropped: the ad requires previous experience.");
            }
            else
            {
                checks.Add("no experience required");
            }
        }

        var title = Fold(facts?.Headline ?? ad.Headline);
        if (profile.Title.Exclude.FirstOrDefault(w => title.Contains(Fold(w), StringComparison.Ordinal)) is { } titleBad)
        {
            return Drop("titleExclude", $"Dropped: the title contains {Quote(titleBad)}.");
        }

        if (profile.Title.Require.Count > 0)
        {
            if (profile.Title.Require.FirstOrDefault(w => title.Contains(Fold(w), StringComparison.Ordinal)) is { } titleGood)
            {
                checks.Add($"title has {Quote(titleGood)}");
            }
            else
            {
                return Drop("titleRequire", $"Dropped: the title has none of {List(profile.Title.Require)}.");
            }
        }

        if (profile.Description.Exclude.Count > 0 || profile.Description.Require.Count > 0)
        {
            if (facts?.Description is null)
            {
                notes.Add("description not checked");
            }
            else
            {
                var text = Fold(facts.Description);
                if (profile.Description.Exclude.FirstOrDefault(w => text.Contains(Fold(w), StringComparison.Ordinal)) is { } bad)
                {
                    return Drop("descriptionExclude", $"Dropped: the description contains {Quote(bad)}.");
                }

                if (profile.Description.Require.Count > 0)
                {
                    if (profile.Description.Require.FirstOrDefault(w => text.Contains(Fold(w), StringComparison.Ordinal)) is { } good)
                    {
                        checks.Add($"description has {Quote(good)}");
                    }
                    else
                    {
                        return Drop("descriptionRequire", $"Dropped: the description has none of {List(profile.Description.Require)}.");
                    }
                }
            }
        }

        if (profile.Repost.Enabled && reposts is not null)
        {
            if (facts?.OrgNumber is not { } org)
            {
                notes.Add("repost not checked (no organisation number)");
            }
            else if (reposts(ad.Id, org, HeadlineKey(facts.Headline ?? ad.Headline), ad.When.AddDays(-profile.Repost.Days), ad.When) is { } first)
            {
                return new RuleDecision(Verdict.Duplicate, "repost",
                    $"Duplicate: the same employer ({FormatOrg(org)}) posted {Quote(facts.Headline ?? ad.Headline)} as ad {first.AdId} on {Day(first.When)}, within {profile.Repost.Days} days.",
                    first.AdId);
            }
        }

        var reason = new StringBuilder("Kept: in ")
            .Append(ad.PlaceLabel ?? "the chosen places")
            .Append(", ")
            .Append(ad.WorktimeLabel ?? "working hours not specified");
        foreach (var check in checks)
        {
            reason.Append(", ").Append(check);
        }

        reason.Append('.');
        if (facts is null)
        {
            reason.Append(" The details couldn't be fetched, so only place, working hours and title were checked.");
        }
        else if (notes.Count > 0)
        {
            reason.Append(" Not checked: ").Append(string.Join(", ", notes)).Append('.');
        }

        return new RuleDecision(Verdict.Kept, "kept", reason.ToString());
    }

    /// <summary>The title as repost detection compares it: lower case, letters and digits only, single spaces.</summary>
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

    private static RuleDecision? ConceptCheck(ConceptRule rule, Concept? value, bool noDetails, string id, string what, List<string> notes, List<string> checks)
    {
        if (!rule.Active)
        {
            return null;
        }

        if (noDetails)
        {
            notes.Add($"{what} not checked");
            return null;
        }

        var listed = value is not null && rule.Concepts.Any(c => c.Id == value.Id);
        if (rule.Mode == ConceptMode.KeepOnly)
        {
            if (listed)
            {
                checks.Add($"{what} {Quote(value!.Label)}");
                return null;
            }

            return Drop(id, value is null
                ? $"Dropped: the ad has no {what}, and only {List(rule.Concepts.Select(c => c.Label))} are kept."
                : $"Dropped: the {what} {Quote(value.Label)} isn't one of {List(rule.Concepts.Select(c => c.Label))}.");
        }

        if (listed)
        {
            return Drop(id, $"Dropped: the {what} {Quote(value!.Label)} is excluded.");
        }

        return null;
    }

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

    private static string List(IEnumerable<string> items)
    {
        var all = items.Select(Quote).ToList();
        return all.Count <= 5 ? string.Join(", ", all) : $"{string.Join(", ", all.Take(5))} (+{all.Count - 5})";
    }

    private static string Quote(string? text) => $"“{text}”";

    private static string FormatOrg(string org) => $"{org[..6]}-{org[6..]}";

    private static string Day(DateTimeOffset when) =>
        Core.Time.SwedishTime.ToLocal(when).ToString("d MMM yyyy", CultureInfo.InvariantCulture);
}
