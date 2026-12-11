using System.Collections.Concurrent;
using ArbetsWatch.Core.Ads;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;
using ArbetsWatch.Core.Storage;
using ArbetsWatch.Web.Pipeline;
using Microsoft.Extensions.Logging.Abstractions;

namespace ArbetsWatch.Web.Tests;

/// <summary>A clock the test moves by hand.</summary>
internal sealed class ManualTime(DateTimeOffset start) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = start;

    public override DateTimeOffset GetUtcNow() => Now;

    public void Advance(TimeSpan by) => Now += by;
}

internal sealed class StubFacts : IAdFactsSource
{
    public ConcurrentDictionary<string, AdFacts> Known { get; } = new(StringComparer.Ordinal);

    public ConcurrentQueue<string> Requested { get; } = new();

    public AdFactsStatus WhenUnknown { get; set; } = AdFactsStatus.NotFound;

    public Task<AdFactsResult> GetAsync(string id, CancellationToken cancellationToken)
    {
        Requested.Enqueue(id);
        return Task.FromResult(Known.TryGetValue(id, out var facts) ? new AdFactsResult(AdFactsStatus.Found, facts) : new AdFactsResult(WhenUnknown));
    }
}

internal sealed class FakeDisk : IDiskSpace
{
    public long? Free { get; set; } = 50L * 1024 * 1024 * 1024;

    public long? FreeBytes(string path) => Free;
}

/// <summary>
/// The pipeline over a real ad cache and a real pipeline database in a temporary folder, with the clock, JobSearch and the
/// disk faked. Nothing reaches the network.
/// </summary>
internal sealed class PipelineHarness : IAsyncDisposable
{
    public const string Goteborg = "PVZL_BQT_XtL";
    public const string Molndal = "mc45_ki9_Bv3";
    public const string Malmo = "oYPt_yRA_Smm";
    public const string VastraGotaland = "zdoY_6u5_Krt";
    public const string FullTime = "6YE1_gAC_R2G";
    public const string PartTime = "947z_JGS_Uk2";
    public const string DataIt = "apaJ_2ja_LuF";
    public const string Healthcare = "NYW6_mP6_vwf";
    public const string Permanent = "kpPX_CNN_gDU";

    public static readonly DateTimeOffset T0 = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "arbetswatch-pipeline-tests", Guid.NewGuid().ToString("N"));

    public PipelineHarness()
    {
        Database = new TestDatabase();
        Directory.CreateDirectory(_directory);
        Layout = new StorageLayout(_directory);
        Cache = AdStore.Open(Layout.CacheDatabase);
        Store = Database.Open();
        Service = new PipelineService(Store, Cache, Places, Facts, Time, Layout, Disk, 1024L * 1024 * 1024, NullLogger.Instance, detailsSpacing: TimeSpan.Zero);
    }

    public static PlaceCatalog Places { get; } = PlaceCatalog.LoadBundled();

    public TestDatabase Database { get; }

    public ManualTime Time { get; } = new(T0);

    public StubFacts Facts { get; } = new();

    public FakeDisk Disk { get; } = new();

    public StorageLayout Layout { get; }

    public AdStore Cache { get; }

    public PipelineStore Store { get; }

    public PipelineService Service { get; }

    public static WatchProfile GothenburgProfile { get; } = new()
    {
        Places = new PlaceChoice { Municipalities = [Goteborg, Molndal] },
        Worktime = ["full", "none"],
    };

    public static AdSummary Ad(
        string id,
        string headline = "Systemutvecklare",
        string? municipality = Goteborg,
        string? worktime = FullTime,
        DateTimeOffset? published = null,
        string employer = "Testföretaget AB") =>
        new(id, headline, employer, $"https://arbetsformedlingen.se/platsbanken/annonser/{id}", PlaceCatalog.SwedenId,
            municipality is Goteborg or Molndal ? VastraGotaland : null, null, municipality, municipality == Goteborg ? "Göteborg" : municipality,
            worktime, worktime == FullTime ? "Heltid" : worktime is null ? null : "Deltid", published ?? T0.AddHours(-1), null,
            (published ?? T0).AddDays(30), null, published ?? T0.AddHours(-1))
        {
            Description = "Beskrivning",
        };

    /// <summary>Each test ad its own employer unless a test says otherwise, so ads aren't taken for reposts of each other.</summary>
    public const string SameAsId = "same-as-id";

    public static string OrgFor(string id) => "556" + id.PadLeft(7, '0');

    public static AdFacts FactsFor(
        string id,
        string headline = "Systemutvecklare",
        string field = DataIt,
        string fieldLabel = "Data/IT",
        string? org = SameAsId,
        string description = "Vi söker en utvecklare med C#.",
        bool? licence = false,
        bool? experience = false) =>
        new()
        {
            Id = id,
            Headline = headline,
            Employer = "Testföretaget AB",
            OrgNumber = org == SameAsId ? OrgFor(id) : org,
            OccupationField = new Concept(field, fieldLabel),
            OccupationGroup = new Concept("DJh5_yyF_hEM", "Mjukvaru- och systemutvecklare m.fl."),
            EmploymentType = new Concept(Permanent, "Tillsvidareanställning"),
            Duration = new Concept("a7uU_j21_mkL", "Tills vidare"),
            DrivingLicenceRequired = licence,
            ExperienceRequired = experience,
            ApplicationDeadline = T0.AddDays(20),
            Description = description,
        };

    /// <summary>The first snapshot: these ads are the baseline, first seen at <see cref="T0"/>.</summary>
    public async Task BaselineAsync(params AdSummary[] ads)
    {
        await Cache.ResetStagingAsync();
        await Cache.StageSnapshotChunkAsync(ads);
        await Cache.ActivateSnapshotAsync(AdFilter.Default, T0, T0, T0);
    }

    /// <summary>New ads arriving in a stream poll at the current time.</summary>
    public async Task ArriveAsync(params AdSummary[] ads)
    {
        var stamped = ads.Select(a => a with { ChangedUtc = Time.Now }).ToList<SourceRecord>();
        await Cache.CommitBatchAsync(stamped, AdFilter.Default, Time.Now, Time.Now);
    }

    public async Task<ProfileVersion> SaveProfileAsync(WatchProfile profile)
    {
        var current = await Store.GetProfileAsync();
        Assert.True(WatchProfile.TryNormalize(profile, Places, out var normalized, out var error), error);
        var saved = await Store.SaveProfileAsync(normalized.ToJson(), current?.Version ?? 0, null, Time.Now);
        Assert.NotNull(saved);
        return saved;
    }

    /// <summary>Feeds and fetches details until nothing is pending (or the attempts run out).</summary>
    public async Task SettleAsync()
    {
        await Service.FeedAsync();
        for (var i = 0; i < 20; i++)
        {
            if (await Service.FetchDetailsAsync() == 0 && (await Store.CountStatesAsync())[States.Pending] == 0)
            {
                return;
            }
        }
    }

    public async Task<Candidate> GetAsync(string id) => Assert.IsType<Candidate>(await Store.GetAsync(id));

    public async ValueTask DisposeAsync()
    {
        await Service.DisposeAsync();
        Store.Dispose();
        Database.Dispose();
        Cache.Dispose();
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools(); // the ad cache
        try
        {
            Directory.Delete(_directory, recursive: true);
        }
        catch (IOException)
        {
            // Best effort; the OS temp cleanup removes leftovers.
        }
    }
}
