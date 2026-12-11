using ArbetsWatch.Core.Ads;
using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;
using static ArbetsWatch.Web.Tests.ProfileTesting;

namespace ArbetsWatch.Web.Tests;

/// <summary>
/// Bringing in recent ads with the saved rules: the ads the mirror's facts say would be kept are read first, so To review
/// fills before the rest; every ad is still decided on its own details; and progress can be shown while it runs.
/// </summary>
public sealed class BringInTests
{
    private const string SoftwareGroup = "DJh5_yyF_hEM";
    private const string WarehouseGroup = "Lag1_wrh_Grp";

    private static readonly WatchProfile Searches = GothenburgProfile with
    {
        Searches =
        [
            Search("python", "Python developer", groups: new() { Mode = ConceptMode.KeepOnly, Concepts = [new(SoftwareGroup, "Mjukvaruutvecklare")] }),
            Search("warehouse", "Warehouse worker", groups: new() { Mode = ConceptMode.KeepOnly, Concepts = [new(WarehouseGroup, "Lagerpersonal")] }),
        ],
    };

    [Fact]
    public async Task A_bring_in_reads_the_likely_matches_first_and_reports_its_progress()
    {
        await using var h = new PipelineHarness();
        var ads = new[]
        {
            FactsFor("400", headline: "Python-utvecklare") with { OccupationGroup = new Concept(SoftwareGroup, "Mjukvaruutvecklare") },
            FactsFor("401", headline: "Sjuksköterska") with { OccupationGroup = new Concept("Nurse_Grp_01", "Sjuksköterskor") },
            FactsFor("402", headline: "Lagerarbetare") with { OccupationGroup = new Concept(WarehouseGroup, "Lagerpersonal") },
            FactsFor("403", headline: "Kock") with { OccupationGroup = new Concept("Cook_Grp_001", "Kockar") },
            FactsFor("404", headline: "Okänd") with { OccupationGroup = new Concept("Other_Grp_01", "Övrigt") },
        };
        await h.BaselineAsync([.. ads.Select((f, i) => Ad(f.Id, headline: f.Headline!, published: T0.AddHours(-30 + i)))]);
        h.Time.Advance(TimeSpan.FromMinutes(10));

        // The mirror knows the facts of all but 404.
        await h.Store.UpsertFacetsAsync([.. ads.SkipLast(1).Select(f => Facet(f, T0.AddHours(-30)))], h.Time.Now);
        Assert.Null(await h.Service.BringInProgressAsync());

        var profile = Searches;
        Assert.True(WatchProfile.TryNormalize(profile, Places, out profile, out _));
        await h.SaveProfileAsync(profile);
        var result = await h.Service.RerunAsync(7);

        Assert.Equal((5, 3), (result.Added, result.Likely));
        // 400 and 402 fit a search on their facts, 404's facts are unknown: those are read before the nurse and the cook.
        var queue = await h.Store.DueForDetailsAsync(h.Time.Now, 10);
        Assert.Equal(["400", "402", "404"], queue.Take(3));
        Assert.Equal(["401", "403"], queue.Skip(3).Order(StringComparer.Ordinal));

        var progress = await h.Service.BringInProgressAsync();
        Assert.NotNull(progress);
        Assert.Equal((7, 5, 3, 5, 3), (progress.Days, progress.Added, progress.Likely, progress.Left, progress.LikelyLeft));

        // Waiting ads aren't in To review: it holds what the filters kept, never ads that will mostly be dropped.
        Assert.Empty(await h.Store.ListTabAsync("review", 10, 0));

        // The first three are read: both matches are in To review while the other two still wait.
        foreach (var f in ads)
        {
            h.Facts.Known[f.Id] = f;
        }

        foreach (var id in queue.Take(3))
        {
            await h.Store.CompleteDetailsAsync(id, h.Facts.Known[id], h.Service.Decider(profile), 1, h.Time.Now);
        }

        Assert.Equal(["400", "402"], (await h.Store.ListTabAsync("review", 10, 0)).Select(c => c.Id).Order(StringComparer.Ordinal));
        progress = await h.Service.BringInProgressAsync();
        Assert.Equal((2, 0), (progress!.Left, progress.LikelyLeft));

        // The rest is decided on its own details, as before; the unknown one turned out to fit no search.
        await h.SettleAsync();
        Assert.Equal((0, 0), ((await h.Service.BringInProgressAsync())!.Left, (await h.Service.BringInProgressAsync())!.LikelyLeft));
        Assert.Equal(["400", "402"], (await h.Store.ListTabAsync("review", 10, 0)).Select(c => c.Id).Order(StringComparer.Ordinal));
        Assert.Equal("searches", (await h.GetAsync("404")).DecisionRule);
    }

    [Fact]
    public async Task Opening_an_ad_whose_text_is_not_read_moves_it_to_the_front()
    {
        await using var h = new PipelineHarness();
        await h.BaselineAsync([Ad("410", published: T0.AddHours(-3)), Ad("411", published: T0.AddHours(-2)), Ad("412", published: T0.AddHours(-1))]);
        h.Time.Advance(TimeSpan.FromMinutes(10));
        await h.SaveProfileAsync(GothenburgProfile);
        await h.Service.RerunAsync(7);
        Assert.Equal("410", (await h.Store.DueForDetailsAsync(h.Time.Now, 3))[0]);

        Assert.True(await h.Service.HurryDetailsAsync("412"));

        Assert.Equal("412", (await h.Store.DueForDetailsAsync(h.Time.Now, 3))[0]);
        h.Facts.Known["412"] = FactsFor("412");
        await h.SettleAsync();
        Assert.False(await h.Service.HurryDetailsAsync("412"));
        Assert.False(await h.Service.HurryDetailsAsync("99999999"));
    }

    private static AdFacet Facet(AdFacts f, DateTimeOffset at) =>
        new(f.Id, at, at.AddDays(30), f.OrgNumber, f.Occupation, f.OccupationGroup, f.OccupationField, f.EmploymentType, f.Duration,
            f.DrivingLicenceRequired, f.ExperienceRequired);
}
