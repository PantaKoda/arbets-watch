using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;

namespace ArbetsWatch.Web.Tests;

/// <summary>
/// Bringing in recent ads with the saved hard filters (places and working hours): matching ads are queued and progress
/// is tracked while their details are read.
/// </summary>
public sealed class BringInTests
{
    [Fact]
    public async Task A_bring_in_queues_matching_ads_and_reports_its_progress()
    {
        await using var h = new PipelineHarness();
        var ads = new[]
        {
            FactsFor("400", headline: "Python-utvecklare"),
            FactsFor("401", headline: "Sjuksköterska"),
            FactsFor("402", headline: "Lagerarbetare"),
        };
        await h.BaselineAsync([
            .. ads.Select((f, i) => Ad(f.Id, headline: f.Headline!, published: T0.AddHours(-30 + i))),
            Ad("403", headline: "Kock i Malmö", municipality: Malmo, published: T0.AddHours(-25)),
        ]);
        h.Time.Advance(TimeSpan.FromMinutes(10));

        Assert.Null(await h.Service.BringInProgressAsync());

        await h.SaveProfileAsync(GothenburgProfile);
        var result = await h.Service.RerunAsync(7);

        // Only the 3 Göteborg ads enter; 403 (Malmö) is outside places.
        Assert.Equal((3, 3), (result.Added, result.Likely));
        var queue = await h.Store.DueForDetailsAsync(h.Time.Now, 10);
        Assert.Equal(["400", "401", "402"], queue);

        var progress = await h.Service.BringInProgressAsync();
        Assert.NotNull(progress);
        Assert.Equal((7, 3, 3, 3, 3), (progress.Days, progress.Added, progress.Likely, progress.Left, progress.LikelyLeft));

        // Waiting ads aren't in To review until their details are read.
        Assert.Empty(await h.Store.ListTabAsync("review", 10, 0));

        foreach (var f in ads)
        {
            h.Facts.Known[f.Id] = f;
        }

        await h.Store.CompleteDetailsAsync("400", h.Facts.Known["400"], h.Service.Decider(GothenburgProfile), 1, h.Time.Now);
        Assert.Equal(["400"], (await h.Store.ListTabAsync("review", 10, 0)).Select(c => c.Id));
        progress = await h.Service.BringInProgressAsync();
        Assert.Equal((2, 2), (progress!.Left, progress.LikelyLeft));

        await h.SettleAsync();
        progress = await h.Service.BringInProgressAsync();
        Assert.Equal((0, 0), (progress!.Left, progress.LikelyLeft));
        Assert.Equal(["400", "401", "402"], (await h.Store.ListTabAsync("review", 10, 0)).Select(c => c.Id).Order(StringComparer.Ordinal));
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
}
