using System.Text.Json;
using System.Text.Json.Serialization;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>Off, keep only the listed concepts, or drop the listed concepts.</summary>
public enum ConceptMode
{
    Off,
    KeepOnly,
    Exclude,
}

public sealed record ConceptRule
{
    public ConceptMode Mode { get; init; } = ConceptMode.Off;

    public IReadOnlyList<Concept> Concepts { get; init; } = [];

    public bool Active => Mode != ConceptMode.Off && Concepts.Count > 0;
}

/// <summary>Keywords; a keyword matches anywhere in the folded text (so "lärare" also matches "förskollärare").</summary>
public sealed record KeywordRule
{
    /// <summary>At least one of these must appear. Empty: no requirement.</summary>
    public IReadOnlyList<string> Require { get; init; } = [];

    /// <summary>None of these may appear.</summary>
    public IReadOnlyList<string> Exclude { get; init; } = [];
}

public sealed record RepostRule
{
    public bool Enabled { get; init; } = true;

    public int Days { get; init; } = 30;
}

public sealed record PlaceChoice
{
    public bool AllSweden { get; init; }

    public IReadOnlyList<string> Regions { get; init; } = [];

    public IReadOnlyList<string> Municipalities { get; init; } = [];
}

/// <summary>
/// What the pipeline keeps: places and working hours (the same rules as the ad list), then the keep/drop rules.
/// Stored on the server as versioned JSON; saving makes a new version. Docs: docs/pipeline.md, "Rules".
/// </summary>
public sealed record WatchProfile
{
    public const int CurrentSchema = 1;
    public const int MaxListItems = 100;
    public const int MaxKeywordLength = 80;

    public int Schema { get; init; } = CurrentSchema;

    public PlaceChoice Places { get; init; } = new();

    /// <summary>"full", "part" and/or "none" (not specified), as in the ad list.</summary>
    public IReadOnlyList<string> Worktime { get; init; } = ["full", "part", "none"];

    public ConceptRule OccupationFields { get; init; } = new();

    public ConceptRule OccupationGroups { get; init; } = new();

    public KeywordRule Title { get; init; } = new();

    public KeywordRule Description { get; init; } = new();

    /// <summary>Employer names (matched anywhere in the name) or organisation numbers (ten digits, dash optional).</summary>
    public IReadOnlyList<string> ExcludeEmployers { get; init; } = [];

    public bool DropIfDrivingLicenceRequired { get; init; }

    public bool DropIfExperienceRequired { get; init; }

    public ConceptRule EmploymentTypes { get; init; } = new();

    public ConceptRule Durations { get; init; } = new();

    public RepostRule Repost { get; init; } = new();

    public static JsonSerializerOptions Json { get; } = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase, allowIntegerValues: false) },
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        WriteIndented = true,
        MaxDepth = 16,
    };

    /// <summary>The profile's places and working hours as the ad list's filter, so the cache can be queried with it.</summary>
    public AdFilter ToFilter() => new()
    {
        AllSweden = Places.AllSweden,
        RegionIds = new HashSet<string>(Places.Regions, StringComparer.Ordinal),
        MunicipalityIds = new HashSet<string>(Places.Municipalities, StringComparer.Ordinal),
        Worktime = Worktime.Aggregate(WorktimeSet.None, (set, w) => set | w switch
        {
            "full" => WorktimeSet.FullTime,
            "part" => WorktimeSet.PartTime,
            "none" => WorktimeSet.NotSpecified,
            _ => WorktimeSet.None,
        }),
    };

    public string ToJson() => JsonSerializer.Serialize(this, Json);

    /// <summary>
    /// Parses and checks a profile from the browser, an import file or the database. Lists are trimmed, de-duplicated and
    /// capped; anything that can't be used is an error with a sentence saying what is wrong.
    /// </summary>
    public static bool TryParse(string json, PlaceCatalog places, out WatchProfile profile, out string error)
    {
        profile = new WatchProfile();
        WatchProfile? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<WatchProfile>(json, Json);
        }
        catch (JsonException)
        {
            error = "That isn't a watch profile: the JSON doesn't have the expected fields.";
            return false;
        }

        if (parsed is null)
        {
            error = "The profile is empty.";
            return false;
        }

        return TryNormalize(parsed, places, out profile, out error);
    }

    public static bool TryNormalize(WatchProfile input, PlaceCatalog places, out WatchProfile profile, out string error)
    {
        profile = input;
        error = string.Empty;
        if (input.Schema != CurrentSchema)
        {
            error = $"This profile is for schema {input.Schema}; this server reads schema {CurrentSchema}.";
            return false;
        }

        var regions = Distinct(input.Places?.Regions);
        var municipalities = Distinct(input.Places?.Municipalities);
        if (!regions.All(id => places.FindRegion(id) is not null) || !municipalities.All(id => places.FindMunicipality(id) is not null))
        {
            error = "The profile names a place this server doesn't know.";
            return false;
        }

        var worktime = Distinct(input.Worktime);
        if (worktime.Count == 0 || !worktime.All(w => w is "full" or "part" or "none"))
        {
            error = "Working hours must be one or more of full, part and none.";
            return false;
        }

        if (!TryConcepts(input.OccupationFields, "occupation fields", out var fields, ref error) ||
            !TryConcepts(input.OccupationGroups, "occupation groups", out var groups, ref error) ||
            !TryConcepts(input.EmploymentTypes, "employment types", out var employment, ref error) ||
            !TryConcepts(input.Durations, "durations", out var durations, ref error) ||
            !TryKeywords(input.Title, "title", out var title, ref error) ||
            !TryKeywords(input.Description, "description", out var description, ref error) ||
            !TryWords(input.ExcludeEmployers, "employers", out var employers, ref error))
        {
            return false;
        }

        var repost = input.Repost ?? new RepostRule();
        if (repost.Days is < 1 or > 365)
        {
            error = "Repost detection looks back 1 to 365 days.";
            return false;
        }

        profile = input with
        {
            Places = new PlaceChoice { AllSweden = input.Places?.AllSweden ?? false, Regions = regions, Municipalities = municipalities },
            Worktime = [.. new[] { "full", "part", "none" }.Where(worktime.Contains)],
            OccupationFields = fields,
            OccupationGroups = groups,
            EmploymentTypes = employment,
            Durations = durations,
            Title = title,
            Description = description,
            ExcludeEmployers = employers,
            Repost = repost,
        };

        if (!profile.ToFilter().HasGeography)
        {
            error = "Choose at least one place, or All of Sweden.";
            return false;
        }

        return true;
    }

    private static List<string> Distinct(IReadOnlyList<string>? items) =>
        items is null ? [] : [.. items.Where(i => !string.IsNullOrWhiteSpace(i)).Select(i => i.Trim()).Distinct(StringComparer.Ordinal)];

    private static bool TryConcepts(ConceptRule? rule, string what, out ConceptRule result, ref string error)
    {
        rule ??= new ConceptRule();
        result = rule;
        var concepts = (rule.Concepts ?? [])
            .Where(c => c is not null)
            .GroupBy(c => c.Id?.Trim() ?? string.Empty, StringComparer.Ordinal)
            .Select(g => new Concept(g.Key, string.IsNullOrWhiteSpace(g.First().Label) ? g.Key : g.First().Label.Trim()))
            .ToList();
        if (concepts.Count > MaxListItems || !concepts.All(c => AdFactsParser.ConceptId().IsMatch(c.Id) && c.Label.Length <= 200))
        {
            error = $"The {what} list has an entry that isn't a taxonomy concept ID, or more than {MaxListItems} entries.";
            return false;
        }

        result = new ConceptRule { Mode = rule.Mode, Concepts = concepts };
        return true;
    }

    private static bool TryKeywords(KeywordRule? rule, string what, out KeywordRule result, ref string error)
    {
        rule ??= new KeywordRule();
        result = rule;
        if (!TryWords(rule.Require, what + " keywords", out var require, ref error) || !TryWords(rule.Exclude, what + " keywords", out var exclude, ref error))
        {
            return false;
        }

        result = new KeywordRule { Require = require, Exclude = exclude };
        return true;
    }

    private static bool TryWords(IReadOnlyList<string>? words, string what, out IReadOnlyList<string> result, ref string error)
    {
        var list = (words ?? []).Where(w => !string.IsNullOrWhiteSpace(w)).Select(w => w.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        result = list;
        if (list.Count > MaxListItems || list.Any(w => w.Length > MaxKeywordLength || w.Any(char.IsControl)))
        {
            error = $"The {what} list allows at most {MaxListItems} entries of at most {MaxKeywordLength} characters.";
            return false;
        }

        return true;
    }
}
