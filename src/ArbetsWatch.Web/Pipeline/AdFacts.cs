using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Time;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>A taxonomy concept as published: its ID and Swedish label. Unknown IDs are kept as they are.</summary>
public sealed record Concept(string Id, string Label);

/// <summary>
/// The structured fields the keep/drop rules need, and the text a rater needs, for one ad. The ad cache has none of
/// these (no occupation, organisation number or employment type), so they are read from JobSearch for the ads that pass
/// places and working hours only. All text is untrusted and capped.
/// </summary>
public sealed record AdFacts
{
    public const int MaxDescription = 20_000;
    public const int MaxRequirements = 40;

    public required string Id { get; init; }

    public string? Headline { get; init; }

    public string? Employer { get; init; }

    /// <summary>Ten digits, without the dash, or null when the ad has none.</summary>
    public string? OrgNumber { get; init; }

    public Concept? Occupation { get; init; }

    public Concept? OccupationGroup { get; init; }

    public Concept? OccupationField { get; init; }

    public Concept? EmploymentType { get; init; }

    public Concept? Duration { get; init; }

    public bool? DrivingLicenceRequired { get; init; }

    public bool? ExperienceRequired { get; init; }

    public DateTimeOffset? ApplicationDeadline { get; init; }

    public string? Description { get; init; }

    public IReadOnlyList<AdRequirement> Requirements { get; init; } = [];

    public HowToApply? HowToApply { get; init; }
}

public enum AdFactsStatus
{
    Found,

    /// <summary>JobSearch doesn't know the ad (yet, or any more).</summary>
    NotFound,

    Failed,
}

public sealed record AdFactsResult(AdFactsStatus Status, AdFacts? Facts = null);

public interface IAdFactsSource
{
    Task<AdFactsResult> GetAsync(string id, CancellationToken cancellationToken);
}

/// <summary>Reads <c>GET /ad/{id}</c> from JobSearch, the same request the details view makes, and keeps the facts only.</summary>
public sealed partial class JobSearchFactsSource(HttpClient http) : IAdFactsSource
{
    public async Task<AdFactsResult> GetAsync(string id, CancellationToken cancellationToken)
    {
        if (!NumericId().IsMatch(id))
        {
            return new(AdFactsStatus.NotFound);
        }

        using var request = new HttpRequestMessage(HttpMethod.Get, $"ad/{id}");
        request.Headers.Accept.ParseAdd("application/json");
        try
        {
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return new(AdFactsStatus.NotFound);
            }

            if (!response.IsSuccessStatusCode)
            {
                return new(AdFactsStatus.Failed);
            }

            var body = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            await using (body.ConfigureAwait(false))
            {
                using var document = await JsonDocument.ParseAsync(body, cancellationToken: cancellationToken).ConfigureAwait(false);
                return new(AdFactsStatus.Found, AdFactsParser.Parse(document.RootElement));
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException ||
                                   (ex is TaskCanceledException && !cancellationToken.IsCancellationRequested))
        {
            return new(AdFactsStatus.Failed);
        }
    }

    [GeneratedRegex(@"^[0-9]{1,15}\z")]
    private static partial Regex NumericId();
}

public static partial class AdFactsParser
{
    public static AdFacts Parse(JsonElement ad)
    {
        var id = Str(ad, "id", 40) ?? throw new JsonException("The ad has no id.");
        var details = AdDetailsParser.Parse(ad);
        var employer = Obj(ad, "employer");
        var description = details.Description;
        if (description is { Length: > AdFacts.MaxDescription })
        {
            description = description[..AdFacts.MaxDescription];
        }

        return new AdFacts
        {
            Id = id,
            Headline = Cap(details.Headline, 300),
            Employer = Cap(details.Employer, 200),
            OrgNumber = OrgNumber(Str(employer, "organization_number", 20)),
            Occupation = ConceptOf(ad, "occupation"),
            OccupationGroup = ConceptOf(ad, "occupation_group"),
            OccupationField = ConceptOf(ad, "occupation_field"),
            EmploymentType = ConceptOf(ad, "employment_type"),
            Duration = ConceptOf(ad, "duration"),
            DrivingLicenceRequired = details.DrivingLicenseRequired,
            ExperienceRequired = details.ExperienceRequired,
            ApplicationDeadline = SwedishTime.ParseLocal(Str(ad, "application_deadline", 40)),
            Description = description,
            Requirements = [.. details.Requirements.Take(AdFacts.MaxRequirements)
                .Select(r => r with { Category = Cap(r.Category, 40)!, Label = Cap(r.Label, 120)! })],
            HowToApply = HowToApply.From(details.Application),
        };
    }

    /// <summary>Swedish organisation numbers as ten digits; anything else is treated as absent.</summary>
    public static string? OrgNumber(string? text)
    {
        if (text is null)
        {
            return null;
        }

        var digits = text.Replace("-", string.Empty, StringComparison.Ordinal).Trim();
        return OrgDigits().IsMatch(digits) ? digits : null;
    }

    private static Concept? ConceptOf(JsonElement ad, string name)
    {
        var concept = Obj(ad, name);
        var id = Str(concept, "concept_id", 40);
        return id is not null && ConceptId().IsMatch(id) ? new Concept(id, Str(concept, "label", 200) ?? id) : null;
    }

    private static string? Cap(string? text, int max) => text is { Length: > 0 } && text.Length > max ? text[..max] : text;

    private static JsonElement Obj(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Object
            ? value
            : default;

    private static string? Str(JsonElement element, string name, int max)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out var value))
        {
            return null;
        }

        var text = value.ValueKind switch
        {
            JsonValueKind.String => value.GetString(),
            JsonValueKind.Number => value.GetRawText(),
            _ => null,
        };
        return string.IsNullOrWhiteSpace(text) ? null : Cap(text.Trim(), max);
    }

    [GeneratedRegex(@"^[0-9]{10}\z")]
    private static partial Regex OrgDigits();

    [GeneratedRegex(@"^[0-9A-Za-z_-]{1,40}\z")]
    internal static partial Regex ConceptId();
}
