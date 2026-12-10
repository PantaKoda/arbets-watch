using System.Text;
using System.Text.Json;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Export;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;
using Microsoft.Extensions.Time.Testing;
using static ArbetsWatch.Core.Tests.TempStore;

namespace ArbetsWatch.Core.Tests;

public sealed class ExportTests
{
    private const string Goteborg = "PVZL_BQT_XtL";
    private const string Malmo = "oYPt_yRA_Smm";
    private static readonly PlaceCatalog Catalog = PlaceCatalog.LoadBundled();

    private static DateTimeOffset Published(int minutes) => new DateTimeOffset(2026, 10, 6, 8, 0, 0, TimeSpan.Zero).AddMinutes(minutes);

    private static AdExporter Exporter(TempStore temp, IAdDetailsSource? details = null) =>
        new(temp.Store, Catalog, details, new FakeTimeProvider(T0));

    [Fact]
    public async Task Exports_the_newest_matching_ads_up_to_the_limit_with_filters_and_search()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync(
            Fixtures.Ad("1", published: Published(1), headline: "Lagerarbetare"),
            Fixtures.Ad("2", published: Published(2), headline: "Utvecklare backend"),
            Fixtures.Ad("3", published: Published(3), headline: "Systemutvecklare"),
            Fixtures.Ad("4", published: Published(4), headline: "Utvecklare", worktimeId: WorktimeConcepts.PartTimeId),
            Fixtures.Ad("5", published: Published(5), headline: "Utvecklare", municipalityId: Malmo, regionId: "CaRE_1nn_cSU"),
            Fixtures.Ad("6", published: Published(6), headline: "Frontendutvecklare"));
        var filter = new AdFilter { MunicipalityIds = new HashSet<string> { Goteborg }, Worktime = WorktimeSet.FullTime };
        var details = new FakeDetails();

        var export = await Exporter(temp, details).CollectAsync(new(AdExportList.Filtered, filter, "  utvecklare ", IncludeDetails: false) { Limit = 2 });

        Assert.Equal(["6", "3"], export.Items.Select(i => i.Row.Ad.Id));
        Assert.Equal(3, export.MatchingCount);
        Assert.Equal(["Göteborg"], export.Places);
        Assert.Equal(["Heltid"], export.Worktimes);
        Assert.Equal("utvecklare", export.Search);
        Assert.Equal(0, details.Calls);
        Assert.All(export.Items, i => Assert.Null(i.Details));
    }

    [Fact]
    public async Task Ad_id_search_exports_that_ad_without_claiming_the_filters()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync(Fixtures.Ad("31000001"), Fixtures.Ad("31000002", municipalityId: Malmo));
        var filter = new AdFilter { MunicipalityIds = new HashSet<string> { Goteborg } };

        var export = await Exporter(temp).CollectAsync(new(AdExportList.Filtered, filter, "31000002", IncludeDetails: false));

        Assert.Equal("31000002", Assert.Single(export.Items).Row.Ad.Id);
        Assert.Empty(export.Places);
        Assert.Empty(export.Worktimes);
        Assert.Equal("31000002", export.Search);
    }

    [Fact]
    public async Task Exporting_never_marks_ads_read()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync(Fixtures.Ad("1"));
        var end = T0.AddMinutes(5);
        await temp.Store.CommitBatchAsync([Fixtures.Ad("2", published: Published(10))], AdFilter.Default, end, end);

        var export = await Exporter(temp, new FakeDetails()).CollectAsync(new(AdExportList.Filtered, AdFilter.Default, null, IncludeDetails: true));

        Assert.True(export.Items.Single(i => i.Row.Ad.Id == "2").Row.Unread);
        Assert.False(export.Items.Single(i => i.Row.Ad.Id == "1").Row.Unread);
        Assert.True((await temp.RowsAsync())["2"].Unread);
    }

    [Fact]
    public async Task Details_are_fetched_a_few_at_a_time_and_failures_are_kept_per_ad()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync([.. Enumerable.Range(1, 30).Select(i => Fixtures.Ad(i.ToString(System.Globalization.CultureInfo.InvariantCulture), published: Published(i)))]);
        var details = new FakeDetails { Delay = TimeSpan.FromMilliseconds(5) };
        details.Results["30"] = new(AdDetailsStatus.NotFound);
        details.Results["29"] = new(AdDetailsStatus.Failed, Error: "No connection to Arbetsförmedlingen.");
        details.Throws.Add("28");
        var reports = new List<AdExportProgress>();

        var export = await Exporter(temp, details).CollectAsync(
            new(AdExportList.Filtered, AdFilter.Default, null, IncludeDetails: true) { Limit = 20 },
            new SyncProgress(reports));

        Assert.Equal(20, details.Calls);
        Assert.InRange(details.MaxInFlight, 1, AdExporter.DetailsConcurrency);
        Assert.Equal(20, export.Items.Count);
        Assert.Equal(Enumerable.Range(11, 20).Reverse().Select(i => i.ToString(System.Globalization.CultureInfo.InvariantCulture)), export.Items.Select(i => i.Row.Ad.Id));
        Assert.Equal("No longer published on Platsbanken.", export.Items[0].DetailsError);
        Assert.Equal("No connection to Arbetsförmedlingen.", export.Items[1].DetailsError);
        Assert.Equal("The details could not be read.", export.Items[2].DetailsError);
        Assert.Equal("Beskrivning av 27", export.Items[3].Details!.Description);
        Assert.Equal(3, export.DetailsFailed);
        Assert.Equal(new AdExportProgress(20, 20), reports.MaxBy(r => r.Done));
    }

    [Fact]
    public async Task Cancelling_stops_the_details_fetch()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync(Fixtures.Ad("1"), Fixtures.Ad("2"));
        using var cts = new CancellationTokenSource();
        var details = new FakeDetails { OnCall = cts.Cancel };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            Exporter(temp, details).CollectAsync(new(AdExportList.Filtered, AdFilter.Default, null, IncludeDetails: true), cancellationToken: cts.Token));
    }

    [Fact]
    public async Task Saved_list_ignores_filters_and_reports_whether_each_ad_is_still_published()
    {
        using var temp = new TempStore();
        await temp.BaselineAsync(Fixtures.Ad("1"), Fixtures.Ad("2", municipalityId: Malmo));
        await temp.Store.SaveAsync("2", T0);
        var filter = new AdFilter { MunicipalityIds = new HashSet<string> { Goteborg } };

        var export = await Exporter(temp).CollectAsync(new(AdExportList.Saved, filter, "nothing matches this", IncludeDetails: false));

        var item = Assert.Single(export.Items);
        Assert.Equal("2", item.Row.Ad.Id);
        Assert.Empty(export.Places);
        Assert.Null(export.Search);

        using var json = await JsonAsync(export);
        Assert.Equal("saved ads", json.RootElement.GetProperty("list").GetString());
        Assert.False(json.RootElement.TryGetProperty("filters", out _));
        Assert.True(json.RootElement.GetProperty("ads")[0].GetProperty("still_published").GetBoolean());

        var csv = await CsvAsync(export);
        Assert.Contains(",saved,still_published\r\n", csv, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Json_has_readable_text_swedish_times_and_details()
    {
        var export = SampleExport(withDetails: true);

        var text = Encoding.UTF8.GetString(await BytesAsync(export, AdExportFormat.Json));
        Assert.Contains("\"title\": \"Sjuksköterska, \\\"natt\\\"\"", text, StringComparison.Ordinal);

        using var json = JsonDocument.Parse(text);
        var root = json.RootElement;
        Assert.Equal("2026-10-06T14:00:00+02:00", root.GetProperty("exported_at").GetString());
        Assert.Equal(["Göteborg", "Hallands län"], root.GetProperty("filters").GetProperty("places").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal(7, root.GetProperty("matching_ads").GetInt32());
        Assert.Equal(2, root.GetProperty("exported_ads").GetInt32());

        var first = root.GetProperty("ads")[0];
        Assert.Equal("Sjuksköterska, \"natt\"", first.GetProperty("title").GetString());
        Assert.Equal("2026-10-06T10:00:00+02:00", first.GetProperty("published").GetString());
        Assert.Equal("2026-11-30T23:59:59+01:00", first.GetProperty("last_publication").GetString()); // winter time
        Assert.True(first.GetProperty("new").GetBoolean());
        var details = first.GetProperty("details");
        Assert.Equal("Rad ett\nRad två", details.GetProperty("description").GetString());
        Assert.Equal("Körkort", details.GetProperty("requirements")[0].GetProperty("label").GetString());
        Assert.False(details.TryGetProperty("contacts", out _));
        Assert.Equal("No longer published on Platsbanken.", root.GetProperty("ads")[1].GetProperty("details_error").GetString());
        Assert.False(root.GetProperty("ads")[1].TryGetProperty("employer", out _)); // missing fields are left out
    }

    [Fact]
    public async Task Csv_quotes_text_keeps_line_breaks_and_defuses_formulas()
    {
        var export = SampleExport(withDetails: true);
        var bytes = await BytesAsync(export, AdExportFormat.Csv);

        Assert.Equal([0xEF, 0xBB, 0xBF], bytes[..3]);
        var text = Encoding.UTF8.GetString(bytes[3..]);
        var header = text[..text.IndexOf("\r\n", StringComparison.Ordinal)];
        Assert.StartsWith("id,title,employer,municipality,region,worktime,published,last_publication,url,new,saved,occupation,", header, StringComparison.Ordinal);
        Assert.EndsWith(",requirements,description,details_error", header, StringComparison.Ordinal);
        Assert.Contains("\"Sjuksköterska, \"\"natt\"\"\"", text, StringComparison.Ordinal);
        Assert.Contains("'=HYPERLINK(\"\"x\"\")", text, StringComparison.Ordinal);
        Assert.Contains("\"Rad ett\nRad två\"", text, StringComparison.Ordinal);
        Assert.Contains("Körkort: Körkort (required)", text, StringComparison.Ordinal);
        Assert.Contains("2026-10-06T10:00:00+02:00", text, StringComparison.Ordinal);
        Assert.EndsWith("No longer published on Platsbanken.\r\n", text, StringComparison.Ordinal);

        var summaryOnly = Encoding.UTF8.GetString(await BytesAsync(SampleExport(withDetails: false), AdExportFormat.Csv));
        Assert.DoesNotContain("description", summaryOnly, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null, "")]
    [InlineData("plain", "plain")]
    [InlineData("a,b", "\"a,b\"")]
    [InlineData("-5 %", "'-5 %")]
    [InlineData("+46 31", "'+46 31")]
    [InlineData("@SUM(A1)", "'@SUM(A1)")]
    [InlineData("=1+1,2", "\"'=1+1,2\"")]
    [InlineData("line\r\nbreak", "\"line\r\nbreak\"")]
    public void Csv_cells(string? value, string expected) => Assert.Equal(expected, AdExportWriter.Cell(value));

    [Fact]
    public void Suggested_file_name_uses_swedish_time()
    {
        var now = new DateTimeOffset(2026, 12, 10, 13, 3, 0, TimeSpan.Zero);
        Assert.Equal("arbetswatch-ads-2026-12-10-1403.json", AdExportWriter.SuggestedFileName(AdExportList.Filtered, AdExportFormat.Json, now));
        Assert.Equal("arbetswatch-saved-2026-12-10-1403.csv", AdExportWriter.SuggestedFileName(AdExportList.Saved, AdExportFormat.Csv, now));
    }

    private static AdExport SampleExport(bool withDetails)
    {
        var first = Fixtures.Ad("101", headline: "Sjuksköterska, \"natt\"") with { Employer = "=HYPERLINK(\"x\")" };
        var second = Fixtures.Ad("102") with { Employer = null };
        var details = new AdDetails
        {
            Id = "101",
            Headline = first.Headline,
            Description = "Rad ett\nRad två",
            Requirements = [new AdRequirement("Körkort", "Körkort", true)],
            Contacts = [new AdContact("Anna Andersson", "Chef", "anna@example.se", "031-123")],
        };
        return new AdExport(
            T0.AddHours(2),
            AdExportList.Filtered,
            ["Göteborg", "Hallands län"],
            ["Heltid", "Ej angiven"],
            null,
            7,
            withDetails,
            [
                new AdExportItem(new(first, Unread: true, T0), withDetails ? details : null),
                new AdExportItem(new(second, Unread: false, T0), DetailsError: withDetails ? "No longer published on Platsbanken." : null),
            ]);
    }

    private static async Task<byte[]> BytesAsync(AdExport export, AdExportFormat format)
    {
        using var stream = new MemoryStream();
        await AdExportWriter.WriteAsync(export, format, stream);
        return stream.ToArray();
    }

    private static async Task<JsonDocument> JsonAsync(AdExport export) => JsonDocument.Parse(await BytesAsync(export, AdExportFormat.Json));

    private static async Task<string> CsvAsync(AdExport export) => Encoding.UTF8.GetString(await BytesAsync(export, AdExportFormat.Csv));

    /// <summary>Reports synchronously (Progress&lt;T&gt; posts to the thread pool, which would race the assertions).</summary>
    private sealed class SyncProgress(List<AdExportProgress> reports) : IProgress<AdExportProgress>
    {
        public void Report(AdExportProgress value)
        {
            lock (reports)
            {
                reports.Add(value);
            }
        }
    }

    private sealed class FakeDetails : IAdDetailsSource
    {
        private int _inFlight;
        private int _calls;
        private int _maxInFlight;

        public Dictionary<string, AdDetailsResult> Results { get; } = [];

        public HashSet<string> Throws { get; } = [];

        public TimeSpan Delay { get; init; }

        public Action? OnCall { get; init; }

        public int Calls => _calls;

        public int MaxInFlight => _maxInFlight;

        public async Task<AdDetailsResult> GetAsync(string id, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _calls);
            var now = Interlocked.Increment(ref _inFlight);
            InterlockedMax(ref _maxInFlight, now);
            try
            {
                OnCall?.Invoke();
                await Task.Delay(Delay, cancellationToken);
                if (Throws.Contains(id))
                {
                    throw new InvalidOperationException("unexpected shape");
                }

                return Results.TryGetValue(id, out var result)
                    ? result
                    : new(AdDetailsStatus.Found, new AdDetails { Id = id, Headline = "Testjobb", Description = $"Beskrivning av {id}" });
            }
            finally
            {
                Interlocked.Decrement(ref _inFlight);
            }
        }

        private static void InterlockedMax(ref int target, int value)
        {
            int current;
            while ((current = Volatile.Read(ref target)) < value && Interlocked.CompareExchange(ref target, value, current) != current)
            {
            }
        }
    }
}
