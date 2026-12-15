using System.Text.Json;
using System.Text.Json.Serialization;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;

namespace ArbetsWatch.Web.Pipeline;

public sealed record PlaceChoice
{
    public bool AllSweden { get; init; }

    public IReadOnlyList<string> Regions { get; init; } = [];

    public IReadOnlyList<string> Municipalities { get; init; } = [];
}

/// <summary>
/// What the pipeline keeps: the two hard filters from the JobTech API itself — places (län and municipalities) and
/// working hours (full time, part time, not specified). Stored on the server as versioned JSON; saving makes a new
/// version. Older saved profiles (schema 1 or schema 2 with removed soft-filter fields) still parse safely by keeping
/// their places and working hours and ignoring legacy fields.
/// </summary>
public sealed record WatchProfile
{
    public const int CurrentSchema = 2;

    public int Schema { get; init; } = CurrentSchema;

    public PlaceChoice Places { get; init; } = new();

    /// <summary>"full", "part" and/or "none" (not specified), as in the ad list.</summary>
    public IReadOnlyList<string> Worktime { get; init; } = ["full", "part", "none"];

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
    /// Parses and checks a profile from the browser, an import file or the database. Older schema 1 and schema 2
    /// profiles that still carry legacy rule fields are read safely by retaining their places and working hours.
    /// </summary>
    public static bool TryParse(string json, PlaceCatalog places, out WatchProfile profile, out string error)
    {
        profile = new WatchProfile();
        WatchProfileInput? parsed;
        try
        {
            int schema;
            using (var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 16 }))
            {
                schema = document.RootElement.ValueKind == JsonValueKind.Object &&
                         document.RootElement.TryGetProperty("schema", out var s) && s.ValueKind == JsonValueKind.Number &&
                         s.TryGetInt32(out var n)
                    ? n
                    : 0;
            }

            if (schema is not (1 or CurrentSchema))
            {
                error = $"That isn't a watch profile this server reads: it needs \"schema\" 1 or {CurrentSchema}.";
                return false;
            }

            parsed = JsonSerializer.Deserialize<WatchProfileInput>(json, Json);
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

        return TryNormalize(parsed.ToCurrent(), places, out profile, out error);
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

        profile = new WatchProfile
        {
            Schema = CurrentSchema,
            Places = new PlaceChoice { AllSweden = input.Places?.AllSweden ?? false, Regions = regions, Municipalities = municipalities },
            Worktime = [.. new[] { "full", "part", "none" }.Where(worktime.Contains)],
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
}

/// <summary>
/// Compatibility reader for saved schema 1 and schema 2 profiles: accepts the known legacy fields so existing database
/// rows and old exported files still load cleanly, while unknown properties continue to be rejected.
/// </summary>
internal sealed record WatchProfileInput
{
    public int Schema { get; init; }

    public PlaceChoice? Places { get; init; }

    public IReadOnlyList<string>? Worktime { get; init; }

    // Known legacy fields from earlier schema 1 / schema 2 profiles: accepted on read and ignored.
    public JsonElement? ExcludeEmployers { get; init; }

    public JsonElement? DropIfDrivingLicenceRequired { get; init; }

    public JsonElement? DropIfExperienceRequired { get; init; }

    public JsonElement? EmploymentTypes { get; init; }

    public JsonElement? Durations { get; init; }

    public JsonElement? Repost { get; init; }

    public JsonElement? Searches { get; init; }

    public JsonElement? OccupationFields { get; init; }

    public JsonElement? OccupationGroups { get; init; }

    public JsonElement? Title { get; init; }

    public JsonElement? Description { get; init; }

    public WatchProfile ToCurrent() => new()
    {
        Schema = WatchProfile.CurrentSchema,
        Places = Places ?? new PlaceChoice(),
        Worktime = Worktime ?? ["full", "part", "none"],
    };
}
