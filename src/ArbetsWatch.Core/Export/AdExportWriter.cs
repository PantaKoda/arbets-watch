using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Time;

namespace ArbetsWatch.Core.Export;

/// <summary>
/// Writes an <see cref="AdExport"/> as JSON or CSV for reading by people and LLMs. Times are Swedish local time
/// with their UTC offset. Ad text is written as data: JSON is escaped by the serializer, and CSV cells that a
/// spreadsheet would run as a formula get a leading apostrophe. Contact persons are left out.
/// </summary>
public static class AdExportWriter
{
    public const string Source = "Platsbanken (Arbetsförmedlingen), via ArbetsWatch";

    public static string FileExtension(AdExportFormat format) => format == AdExportFormat.Json ? "json" : "csv";

    /// <summary>A file name such as <c>arbetswatch-ads-2026-12-10-1403.json</c> (Swedish time).</summary>
    public static string SuggestedFileName(AdExportList list, AdExportFormat format, DateTimeOffset now) =>
        string.Create(CultureInfo.InvariantCulture,
            $"arbetswatch-{(list == AdExportList.Saved ? "saved" : "ads")}-{SwedishTime.ToLocal(now):yyyy-MM-dd-HHmm}.{FileExtension(format)}");

    public static Task WriteAsync(AdExport export, AdExportFormat format, Stream output, CancellationToken cancellationToken = default) =>
        format == AdExportFormat.Json
            ? WriteJsonAsync(export, output, cancellationToken)
            : WriteCsvAsync(export, output, cancellationToken);

    // ---- JSON -------------------------------------------------------------------------------------------

    public static async Task WriteJsonAsync(AdExport export, Stream output, CancellationToken cancellationToken = default)
    {
        // Readable Swedish text in a file; nothing here is embedded in HTML.
        var options = new JsonWriterOptions { Indented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        var writer = new Utf8JsonWriter(output, options);
        await using (writer.ConfigureAwait(false))
        {
            writer.WriteStartObject();
            writer.WriteString("source", Source);
            writer.WriteString("exported_at", Time(export.GeneratedUtc));
            writer.WriteString("list", export.List == AdExportList.Saved ? "saved ads" : "filtered ads");
            writer.WriteString("order", export.List == AdExportList.Saved ? "most recently saved first" : "newest publication first");
            if (export.List == AdExportList.Filtered)
            {
                writer.WriteStartObject("filters");
                WriteStrings(writer, "places", export.Places);
                WriteStrings(writer, "worktime", export.Worktimes);
                WriteOptional(writer, "search", export.Search);
                writer.WriteEndObject();
            }

            writer.WriteNumber("matching_ads", export.MatchingCount);
            writer.WriteNumber("exported_ads", export.Items.Count);
            writer.WriteBoolean("includes_details", export.DetailsRequested);
            writer.WriteStartArray("ads");
            foreach (var item in export.Items)
            {
                cancellationToken.ThrowIfCancellationRequested();
                WriteAd(writer, export, item);
                if (writer.BytesPending > 64 * 1024)
                {
                    await writer.FlushAsync(cancellationToken).ConfigureAwait(false);
                }
            }

            writer.WriteEndArray();
            writer.WriteEndObject();
            await writer.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private static void WriteAd(Utf8JsonWriter writer, AdExport export, AdExportItem item)
    {
        var ad = item.Row.Ad;
        writer.WriteStartObject();
        writer.WriteString("id", ad.Id);
        writer.WriteString("title", ad.Headline);
        WriteOptional(writer, "employer", ad.Employer);
        WriteOptional(writer, "municipality", ad.MunicipalityLabel);
        WriteOptional(writer, "region", ad.RegionLabel);
        WriteOptional(writer, "worktime", ad.WorktimeLabel);
        WriteOptional(writer, "published", Time(ad.PublishedUtc));
        WriteOptional(writer, "last_publication", Time(ad.LastPublicationUtc));
        WriteOptional(writer, "url", ad.Url);
        writer.WriteBoolean("new", item.Row.Unread);
        writer.WriteBoolean("saved", item.Row.IsSaved);
        if (export.List == AdExportList.Saved)
        {
            writer.WriteBoolean("still_published", item.Row.IsPublished);
        }

        if (item.Details is { } d)
        {
            writer.WriteStartObject("details");
            WriteOptional(writer, "occupation", d.Occupation);
            WriteOptional(writer, "employment_type", d.EmploymentType);
            WriteOptional(writer, "duration", d.Duration);
            WriteOptional(writer, "working_hours", d.WorkingHours);
            WriteOptional(writer, "scope", d.Scope);
            if (d.Vacancies is { } vacancies)
            {
                writer.WriteNumber("vacancies", vacancies);
            }

            WriteOptional(writer, "salary_type", d.SalaryType);
            WriteOptional(writer, "salary", d.SalaryDescription);
            WriteOptional(writer, "workplace", d.Workplace);
            WriteOptional(writer, "city", d.City);
            WriteOptional(writer, "employer_website", d.EmployerWebsite?.AbsoluteUri);
            WriteOptional(writer, "application_deadline", Time(d.ApplicationDeadline));
            WriteOptional(writer, "apply_link", d.Application.Link?.AbsoluteUri);
            WriteOptional(writer, "experience_required", d.ExperienceRequired);
            WriteOptional(writer, "driving_license_required", d.DrivingLicenseRequired);
            WriteStrings(writer, "driving_licenses", d.DrivingLicenses);
            WriteOptional(writer, "own_car_required", d.OwnCarRequired);
            if (d.Requirements.Count > 0)
            {
                writer.WriteStartArray("requirements");
                foreach (var r in d.Requirements)
                {
                    writer.WriteStartObject();
                    writer.WriteString("category", r.Category);
                    writer.WriteString("label", r.Label);
                    writer.WriteBoolean("required", r.Required);
                    writer.WriteEndObject();
                }

                writer.WriteEndArray();
            }

            WriteOptional(writer, "description", d.Description);
            writer.WriteEndObject();
        }
        else if (item.DetailsError is { } error)
        {
            writer.WriteString("details_error", error);
        }

        writer.WriteEndObject();
    }

    private static void WriteOptional(Utf8JsonWriter writer, string name, string? value)
    {
        if (!string.IsNullOrWhiteSpace(value))
        {
            writer.WriteString(name, value);
        }
    }

    private static void WriteOptional(Utf8JsonWriter writer, string name, bool? value)
    {
        if (value is { } v)
        {
            writer.WriteBoolean(name, v);
        }
    }

    private static void WriteStrings(Utf8JsonWriter writer, string name, IReadOnlyList<string> values)
    {
        if (values.Count == 0)
        {
            return;
        }

        writer.WriteStartArray(name);
        foreach (var value in values)
        {
            writer.WriteStringValue(value);
        }

        writer.WriteEndArray();
    }

    // ---- CSV --------------------------------------------------------------------------------------------

    private static readonly string[] SummaryColumns =
        ["id", "title", "employer", "municipality", "region", "worktime", "published", "last_publication", "url", "new", "saved"];

    private static readonly string[] DetailColumns =
    [
        "occupation", "employment_type", "duration", "working_hours", "scope", "vacancies", "salary_type", "salary",
        "workplace", "city", "application_deadline", "apply_link", "experience_required", "driving_license_required",
        "own_car_required", "requirements", "description", "details_error",
    ];

    /// <summary>
    /// RFC 4180 CSV: comma-separated, CRLF rows, UTF-8 with a byte-order mark so spreadsheets read Swedish letters.
    /// One header row; detail columns only when details were requested.
    /// </summary>
    public static async Task WriteCsvAsync(AdExport export, Stream output, CancellationToken cancellationToken = default)
    {
        var writer = new StreamWriter(output, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true), bufferSize: 64 * 1024, leaveOpen: true)
        {
            NewLine = "\r\n",
        };
        await using (writer.ConfigureAwait(false))
        {
            var header = export.List == AdExportList.Saved ? [.. SummaryColumns, "still_published"] : SummaryColumns;
            if (export.DetailsRequested)
            {
                header = [.. header, .. DetailColumns];
            }

            await writer.WriteLineAsync(string.Join(',', header)).ConfigureAwait(false);
            foreach (var item in export.Items)
            {
                cancellationToken.ThrowIfCancellationRequested();
                await writer.WriteLineAsync(string.Join(',', CsvRow(export, item).Select(Cell))).ConfigureAwait(false);
            }

            await writer.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private static IEnumerable<string?> CsvRow(AdExport export, AdExportItem item)
    {
        var ad = item.Row.Ad;
        yield return ad.Id;
        yield return ad.Headline;
        yield return ad.Employer;
        yield return ad.MunicipalityLabel;
        yield return ad.RegionLabel;
        yield return ad.WorktimeLabel;
        yield return Time(ad.PublishedUtc);
        yield return Time(ad.LastPublicationUtc);
        yield return ad.Url;
        yield return Bool(item.Row.Unread);
        yield return Bool(item.Row.IsSaved);
        if (export.List == AdExportList.Saved)
        {
            yield return Bool(item.Row.IsPublished);
        }

        if (!export.DetailsRequested)
        {
            yield break;
        }

        var d = item.Details;
        yield return d?.Occupation;
        yield return d?.EmploymentType;
        yield return d?.Duration;
        yield return d?.WorkingHours;
        yield return d?.Scope;
        yield return d?.Vacancies?.ToString(CultureInfo.InvariantCulture);
        yield return d?.SalaryType;
        yield return d?.SalaryDescription;
        yield return d?.Workplace;
        yield return d?.City;
        yield return Time(d?.ApplicationDeadline);
        yield return d?.Application.Link?.AbsoluteUri;
        yield return Bool(d?.ExperienceRequired);
        yield return Bool(d?.DrivingLicenseRequired);
        yield return Bool(d?.OwnCarRequired);
        yield return d is null ? null : Requirements(d.Requirements);
        yield return d?.Description;
        yield return item.DetailsError;
    }

    private static string? Requirements(IReadOnlyList<AdRequirement> requirements) =>
        requirements.Count == 0
            ? null
            : string.Join("; ", requirements.Select(r => $"{r.Category}: {r.Label}{(r.Required ? " (required)" : string.Empty)}"));

    /// <summary>Quotes a cell when needed and defuses spreadsheet formulas (=, +, -, @, tab, CR at the start).</summary>
    internal static string Cell(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        if (value[0] is '=' or '+' or '-' or '@' or '\t' or '\r')
        {
            value = "'" + value;
        }

        return value.AsSpan().IndexOfAny(",\"\r\n") >= 0
            ? "\"" + value.Replace("\"", "\"\"", StringComparison.Ordinal) + "\""
            : value;
    }

    private static string? Bool(bool? value) => value switch
    {
        true => "true",
        false => "false",
        null => null,
    };

    private static string? Time(DateTimeOffset? instant) =>
        instant is { } i ? SwedishTime.ToLocal(i).ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture) : null;
}
