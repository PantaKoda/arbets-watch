using System.Globalization;
using System.Text.Json;
using ArbetsWatch.Core.Places;
using Npgsql;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// The data set for tuning AI rating (docs/pipeline.md, "Data set"): one JSON line per decision the owner made, each with
/// the ad as it was kept, every rating it got, and its application history. And the activity report: one CSV row per
/// "applied" date. Both are in every export and can be downloaded on their own.
/// </summary>
public static class PipelineDataset
{
    public const string DatasetName = "dataset.jsonl";
    public const string ActivityName = "activity-report.csv";

    public static Task<long> WriteDatasetAsync(Stream output, PipelineStore store, PlaceCatalog? places, CancellationToken ct) =>
        store.SnapshotAsync((db, tx) => WriteDataset(db, tx, output, places, ct), ct);

    public static Task<long> WriteActivityAsync(Stream output, PipelineStore store, CancellationToken ct) =>
        store.SnapshotAsync((db, tx) => WriteActivity(db, tx, output, ct), ct);

    internal static long WriteActivity(NpgsqlConnection db, NpgsqlTransaction tx, Stream stream, CancellationToken ct) =>
        PipelineExport.WriteCsv(db, tx, stream, """
            SELECT e.event_date, c.employer, c.headline, c.place
            FROM app_event e JOIN candidate c ON c.ad_id = e.ad_id
            WHERE e.kind = 'applied'
            ORDER BY e.event_date, c.employer, c.ad_id
            """, ["date_applied", "employer", "title", "place"], ct);

    internal static long WriteDataset(NpgsqlConnection db, NpgsqlTransaction tx, Stream stream, PlaceCatalog? places, CancellationToken ct)
    {
        var ratings = Group(db, tx, """
            SELECT ad_id, json_build_object('ratedUtc', rated_utc, 'verdict', verdict, 'score', score, 'reason', reason, 'gaps', gaps,
                                            'model', model, 'preferenceVersion', preference_version)::text
            FROM rating ORDER BY ad_id, rated_utc, id
            """);
        var events = Group(db, tx, """
            SELECT ad_id, json_build_object('kind', kind, 'source', source, 'date', event_date, 'atUtc', event_utc, 'note', note)::text
            FROM app_event ORDER BY ad_id, COALESCE(event_date, (event_utc AT TIME ZONE 'Europe/Stockholm')::date), created_utc, id
            """);

        using var command = PipelineStore.Command(db, tx, """
            SELECT d.id, d.action, d.from_state, d.to_state, d.decided_utc, d.reasons::text, d.note, d.hide_setting,
                   c.ad_id, c.headline, c.employer, c.org_number, c.municipality_id, c.region_id, c.place,
                   c.occupation_id, c.occupation_label, c.group_id, c.group_label, c.field_id, c.field_label,
                   c.employment_type_id, c.employment_type_label, c.worktime, c.duration_id, c.duration_label,
                   c.driving_licence, c.experience, c.published_utc, c.deadline_utc, c.how_to_apply::text, c.url, c.description,
                   c.requirements::text, c.state, c.origin, c.matched_searches::text
            FROM decision d JOIN candidate c ON c.ad_id = d.ad_id
            ORDER BY d.decided_utc, d.id
            """);
        using var reader = command.ExecuteReader();
        using var json = new Utf8JsonWriter(stream);
        var newline = "\n"u8.ToArray();
        long rows = 0;
        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            var adId = reader.GetString(8);
            json.Reset(stream);
            json.WriteStartObject();

            json.WriteStartObject("decision");
            json.WriteNumber("id", reader.GetInt64(0));
            json.WriteString("action", reader.GetString(1));
            json.WriteString("from", reader.GetString(2));
            json.WriteString("to", reader.GetString(3));
            json.WriteString("decidedUtc", PipelineStore.Time(reader, 4)!.Value);
            json.WritePropertyName("reasons");
            json.WriteRawValue(reader.GetString(5));
            WriteText(json, "note", reader, 6);
            json.WriteString("hideSetting", reader.GetString(7));
            json.WriteEndObject();

            json.WriteStartObject("ad");
            json.WriteString("id", adId);
            WriteText(json, "title", reader, 9);
            WriteText(json, "employer", reader, 10);
            WriteText(json, "orgNumber", reader, 11);
            var municipality = PipelineStore.Text(reader, 12);
            var region = PipelineStore.Text(reader, 13) ?? (municipality is null ? null : places?.FindMunicipality(municipality)?.RegionId);
            WriteConcept(json, "municipality", municipality, municipality is null ? null : places?.FindMunicipality(municipality)?.Label ?? PipelineStore.Text(reader, 14));
            WriteConcept(json, "region", region, region is null ? null : places?.FindRegion(region)?.Label);
            WriteConcept(json, "occupation", PipelineStore.Text(reader, 15), PipelineStore.Text(reader, 16));
            WriteConcept(json, "occupationGroup", PipelineStore.Text(reader, 17), PipelineStore.Text(reader, 18));
            WriteConcept(json, "occupationField", PipelineStore.Text(reader, 19), PipelineStore.Text(reader, 20));
            WriteConcept(json, "employmentType", PipelineStore.Text(reader, 21), PipelineStore.Text(reader, 22));
            WriteText(json, "worktime", reader, 23);
            WriteConcept(json, "duration", PipelineStore.Text(reader, 24), PipelineStore.Text(reader, 25));
            WriteBool(json, "drivingLicenceRequired", reader, 26);
            WriteBool(json, "experienceRequired", reader, 27);
            WriteTime(json, "publishedUtc", reader, 28);
            WriteTime(json, "deadlineUtc", reader, 29);
            json.WritePropertyName("howToApply");
            if (PipelineStore.Text(reader, 30) is { } how)
            {
                json.WriteRawValue(how);
            }
            else
            {
                json.WriteNullValue();
            }

            WriteText(json, "url", reader, 31);
            WriteText(json, "text", reader, 32);
            json.WritePropertyName("requirements");
            json.WriteRawValue(PipelineStore.Text(reader, 33) ?? "[]");
            json.WriteString("currentState", reader.GetString(34));
            json.WriteString("origin", reader.GetString(35));
            json.WritePropertyName("matchedSearches");
            json.WriteRawValue(PipelineStore.Text(reader, 36) ?? "[]");
            json.WriteEndObject();

            WriteArray(json, "ratings", ratings, adId);
            WriteArray(json, "events", events, adId);
            json.WriteEndObject();
            json.Flush();
            stream.Write(newline);
            rows++;
        }

        return rows;
    }

    private static Dictionary<string, List<string>> Group(NpgsqlConnection db, NpgsqlTransaction tx, string sql)
    {
        var groups = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        using var command = PipelineStore.Command(db, tx, sql);
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            var id = reader.GetString(0);
            if (!groups.TryGetValue(id, out var list))
            {
                groups[id] = list = [];
            }

            list.Add(reader.GetString(1));
        }

        return groups;
    }

    private static void WriteArray(Utf8JsonWriter json, string name, Dictionary<string, List<string>> groups, string id)
    {
        json.WriteStartArray(name);
        foreach (var item in groups.GetValueOrDefault(id) ?? [])
        {
            json.WriteRawValue(item);
        }

        json.WriteEndArray();
    }

    private static void WriteText(Utf8JsonWriter json, string name, NpgsqlDataReader reader, int i)
    {
        if (PipelineStore.Text(reader, i) is { } text)
        {
            json.WriteString(name, text);
        }
        else
        {
            json.WriteNull(name);
        }
    }

    private static void WriteBool(Utf8JsonWriter json, string name, NpgsqlDataReader reader, int i)
    {
        if (reader.IsDBNull(i))
        {
            json.WriteNull(name);
        }
        else
        {
            json.WriteBoolean(name, reader.GetBoolean(i));
        }
    }

    private static void WriteTime(Utf8JsonWriter json, string name, NpgsqlDataReader reader, int i)
    {
        if (PipelineStore.Time(reader, i) is { } at)
        {
            json.WriteString(name, at.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture));
        }
        else
        {
            json.WriteNull(name);
        }
    }

    private static void WriteConcept(Utf8JsonWriter json, string name, string? id, string? label)
    {
        if (id is null && label is null)
        {
            json.WriteNull(name);
            return;
        }

        json.WriteStartObject(name);
        json.WriteString("id", id);
        json.WriteString("label", label);
        json.WriteEndObject();
    }
}
