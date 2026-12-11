using System.IO.Compression;
using System.Text.Json;
using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;

namespace ArbetsWatch.Web.Tests;

public sealed class PipelineTests
{
    private static async Task<PipelineHarness> StartedAsync(WatchProfile? profile = null)
    {
        var h = new PipelineHarness();
        await h.BaselineAsync(Ad("100"), Ad("101"), Ad("102", municipality: Malmo));
        h.Time.Advance(TimeSpan.FromMinutes(10));
        await h.SaveProfileAsync(profile ?? GothenburgProfile);
        return h;
    }

    private static async Task<PipelineHarness> WithArrivalsAsync(WatchProfile? profile = null, params string[] ids)
    {
        var h = await StartedAsync(profile);
        h.Time.Advance(TimeSpan.FromMinutes(5));
        foreach (var id in ids)
        {
            h.Facts.Known[id] = FactsFor(id);
        }

        await h.ArriveAsync([.. ids.Select(id => Ad(id, published: h.Time.Now))]);
        h.Time.Advance(TimeSpan.FromMinutes(1));
        await h.SettleAsync();
        return h;
    }

    // ---- Feeder -------------------------------------------------------------------------------------

    [Fact]
    public async Task Nothing_already_in_the_cache_when_watching_starts_becomes_a_candidate()
    {
        await using var h = await StartedAsync();

        Assert.Equal(0, await h.Service.FeedAsync());
        Assert.Empty(await h.Store.ListTabAsync("review", 100, 0));
    }

    private static RatingInput Rating(string id, string verdict, string reason, string[] gaps, int score = 70, string model = "test-model", int preferenceVersion = 0) =>
        new(id, verdict, score, reason, gaps, model, preferenceVersion);

    [Fact]
    public async Task Without_a_saved_profile_nothing_is_fed()
    {
        await using var h = new PipelineHarness();
        await h.BaselineAsync(Ad("100"));
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("200"));

        Assert.Equal(0, await h.Service.FeedAsync());
        Assert.Null(await h.Store.GetAsync("200"));
    }

    [Fact]
    public async Task New_ads_matching_places_and_hours_enter_once_however_often_the_feeder_runs()
    {
        await using var h = await StartedAsync();
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("200"), Ad("201", municipality: Malmo), Ad("202", worktime: PartTime));

        Assert.Equal(1, await h.Service.FeedAsync());
        Assert.Equal(0, await h.Service.FeedAsync());

        // Even from the oldest possible cursor (a crash before the cursor was saved): inserting is idempotent.
        await h.Store.SetMetaAsync(MetaKeys.FeederCursor, PipelineStore.Invariant(PipelineStore.Ms(T0.AddMinutes(10))));
        Assert.Equal(0, await h.Service.FeedAsync());

        // Waiting for its details, it is counted but not yet listed in To review.
        Assert.Equal(1, (await h.Store.CountStatesAsync())[States.Pending]);
        Assert.Equal(States.Pending, (await h.GetAsync("200")).State);
        Assert.Empty(await h.Store.ListTabAsync("review", 100, 0));
    }

    [Fact]
    public async Task Rules_saved_before_the_first_snapshot_finishes_still_leave_its_ads_as_baseline()
    {
        await using var h = new PipelineHarness();
        h.Time.Now = T0.AddMinutes(-30);
        await h.SaveProfileAsync(GothenburgProfile);
        h.Time.Now = T0;
        await h.BaselineAsync(Ad("100"), Ad("101"));

        Assert.Equal(0, await h.Service.FeedAsync());

        h.Time.Advance(TimeSpan.FromSeconds(20));
        await h.ArriveAsync(Ad("200"));
        Assert.Equal(1, await h.Service.FeedAsync());
        Assert.Null(await h.Store.GetAsync("100"));
    }

    [Fact]
    public async Task A_poll_that_lands_before_the_feeders_first_look_still_counts_as_new()
    {
        await using var h = new PipelineHarness();
        h.Time.Now = T0.AddMinutes(-30);
        await h.SaveProfileAsync(GothenburgProfile);
        h.Time.Now = T0;
        await h.BaselineAsync(Ad("100"), Ad("101"));
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("200")); // moves the cache's "last success" past the snapshot

        Assert.Equal(1, await h.Service.FeedAsync());
        Assert.NotNull(await h.Store.GetAsync("200"));
        Assert.Null(await h.Store.GetAsync("100"));
    }

    [Fact]
    public async Task A_sighting_stamped_just_before_the_cursor_is_still_fed()
    {
        await using var h = await StartedAsync();
        h.Time.Advance(TimeSpan.FromMinutes(5));
        var stamped = h.Time.Now;
        h.Time.Advance(TimeSpan.FromSeconds(30));
        await h.Service.FeedAsync(); // cursor moves past the coming sighting's stamp

        // A commit that started before that feed became visible after it.
        var later = h.Time.Now;
        h.Time.Now = stamped;
        await h.ArriveAsync(Ad("300"));
        h.Time.Now = later;

        Assert.Equal(1, await h.Service.FeedAsync());
    }

    [Fact]
    public async Task A_replaced_cache_starts_watching_again_instead_of_taking_every_ad_for_new()
    {
        await using var h = await StartedAsync();
        await h.Service.FeedAsync();
        await h.Cache.SetPreferenceAsync("web.cacheId", "a-new-cache");
        h.Time.Advance(TimeSpan.FromMinutes(1));

        Assert.Equal(0, await h.Service.FeedAsync());
        Assert.Equal(PipelineStore.Invariant(PipelineStore.Ms(h.Time.Now)), await h.Store.GetMetaAsync(MetaKeys.FeederCursor));
    }

    [Fact]
    public async Task Details_decide_the_ad_and_are_retried_when_jobsearch_lags()
    {
        await using var h = await StartedAsync(GothenburgProfile with { DropIfExperienceRequired = true });
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("400"), Ad("401"));
        await h.Service.FeedAsync();
        h.Facts.Known["400"] = FactsFor("400", experience: true);

        await h.Service.FetchDetailsAsync();

        var dropped = await h.GetAsync("400");
        Assert.Equal((States.Filtered, "experience"), (dropped.State, dropped.DecisionRule));
        Assert.Equal(1, (await h.GetAsync("401")).DetailsAttempts);
        Assert.Equal(States.Pending, (await h.GetAsync("401")).State);

        // JobSearch catches up.
        h.Facts.Known["401"] = FactsFor("401");
        h.Time.Advance(TimeSpan.FromMinutes(2));
        await h.Service.FetchDetailsAsync();
        Assert.Equal(States.New, (await h.GetAsync("401")).State);
    }

    [Fact]
    public async Task An_ad_jobsearch_never_has_is_decided_on_the_cache_fields_and_says_so()
    {
        await using var h = await StartedAsync();
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("500"));
        await h.Service.FeedAsync();

        for (var i = 0; i < 10; i++)
        {
            await h.Service.FetchDetailsAsync();
            h.Time.Advance(TimeSpan.FromHours(3));
        }

        var c = await h.GetAsync("500");
        Assert.Equal(("missing", States.New), (c.DetailsStatus, c.State));
        Assert.Contains("details couldn't be fetched", c.DecisionReason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_repost_within_the_window_becomes_a_duplicate_of_the_first()
    {
        await using var h = await WithArrivalsAsync(null, "600");
        h.Time.Advance(TimeSpan.FromDays(3));
        h.Facts.Known["601"] = FactsFor("601", headline: "SYSTEMUTVECKLARE!", org: OrgFor("600"));
        await h.ArriveAsync(Ad("601", published: h.Time.Now));
        await h.SettleAsync();

        var repost = await h.GetAsync("601");
        Assert.Equal((States.Duplicate, "600"), (repost.State, repost.DuplicateOf));
        Assert.Equal(States.New, (await h.GetAsync("600")).State);

        // Outside the window it is a new ad again.
        h.Time.Advance(TimeSpan.FromDays(40));
        h.Facts.Known["602"] = FactsFor("602", org: OrgFor("600"));
        await h.ArriveAsync(Ad("602", published: h.Time.Now));
        await h.SettleAsync();
        Assert.Equal(States.New, (await h.GetAsync("602")).State);
    }

    // ---- Preview and re-run -------------------------------------------------------------------------

    [Fact]
    public async Task The_preview_shows_exactly_what_saving_and_re_running_then_does()
    {
        await using var h = await WithArrivalsAsync(null, "700", "701", "702", "703");
        h.Facts.Known["701"] = FactsFor("701", headline: "Senior systemutvecklare");
        await h.Store.SetMetaAsync("noop", "1");

        // 701's stored title is the cache's; give it a senior title through a fresh arrival instead.
        h.Time.Advance(TimeSpan.FromMinutes(1));
        h.Facts.Known["704"] = FactsFor("704", headline: "Senior utvecklare", org: "5561111111");
        await h.ArriveAsync(Ad("704", headline: "Senior utvecklare", published: h.Time.Now));
        h.Facts.Known["705"] = FactsFor("705", field: Healthcare, fieldLabel: "Hälso- och sjukvård", org: "5562222222");
        await h.ArriveAsync(Ad("705", headline: "Sjuksköterska", published: h.Time.Now));
        await h.SettleAsync();

        var draft = GothenburgProfile.WithSearch(title: new KeywordRule { Exclude = ["senior"] }, fields: new ConceptRule { Mode = ConceptMode.KeepOnly, Concepts = [new Concept(DataIt, "Data/IT")] });
        Assert.True(WatchProfile.TryNormalize(draft, Places, out draft, out _));
        var before = await h.Store.CountStatesAsync();

        var preview = await h.Service.PreviewAsync(draft, 7);

        // Nothing changed yet.
        Assert.Equal(before, await h.Store.CountStatesAsync());
        Assert.Equal(1, preview.PerRule.Single(r => r.Rule == "titleExclude").Count);
        Assert.Equal(1, preview.PerRule.Single(r => r.Rule == "occupationField").Count);

        await h.SaveProfileAsync(draft);
        var (changed, _) = await h.Service.RerunAsync(7);

        Assert.Equal(preview.WouldChange, changed);
        var evaluated = await h.Store.EvaluateAsync(T0, h.Service.Decider(draft));
        foreach (var (candidate, decision) in evaluated)
        {
            var expected = decision.Verdict switch { Verdict.Kept => States.New, Verdict.Duplicate => States.Duplicate, _ => States.Filtered };
            Assert.Equal(expected, candidate.State);
            Assert.Equal(decision.Reason, candidate.DecisionReason);
        }

        Assert.Equal(States.Filtered, (await h.GetAsync("704")).State);
        Assert.Equal("occupationField", (await h.GetAsync("705")).DecisionRule);
        Assert.Contains(preview.DroppedSamples, s => s.Id == "704" && s.Rule == "titleExclude");
    }

    [Fact]
    public async Task The_preview_estimates_earlier_ads_that_never_entered_the_inbox_without_changing_anything()
    {
        await using var h = await StartedAsync();
        var draft = GothenburgProfile.WithSearch(title: new KeywordRule { Exclude = ["system"] });
        Assert.True(WatchProfile.TryNormalize(draft, Places, out draft, out _));

        var preview = await h.Service.PreviewAsync(draft, 7);

        // 100 and 101 are the Göteborg baseline; 102 (Malmö) is outside the places and isn't counted at all.
        Assert.Equal(2, preview.Earlier.Ads);
        Assert.Equal(0, preview.Earlier.Kept);
        Assert.Equal(("titleExclude", 2), Assert.Single(preview.Earlier.PerRule));
        Assert.Null(await h.Store.GetAsync("100"));
        Assert.Empty(h.Facts.Requested);
    }

    [Fact]
    public async Task Saving_rules_changes_nothing_until_a_re_run_and_a_re_run_leaves_handled_ads_alone()
    {
        await using var h = await WithArrivalsAsync(null, "800", "801");
        await h.Store.ActAsync("801", "prepare", 1, h.Time.Now);

        await h.SaveProfileAsync(GothenburgProfile.WithSearch(title: new KeywordRule { Exclude = ["system"] }));
        Assert.Equal(States.New, (await h.GetAsync("800")).State);

        await h.Service.RerunAsync(7);
        Assert.Equal(States.Filtered, (await h.GetAsync("800")).State);
        Assert.Equal(States.Approved, (await h.GetAsync("801")).State);
    }

    [Fact]
    public async Task A_re_run_backfills_ads_of_the_window_that_were_never_candidates()
    {
        await using var h = await StartedAsync(GothenburgProfile with { Places = new PlaceChoice { Municipalities = [Malmo] } });

        // 100 and 101 (Göteborg) were baseline; widening places and re-running deliberately takes them in.
        await h.SaveProfileAsync(GothenburgProfile);
        var (_, added) = await h.Service.RerunAsync(7);

        Assert.Equal(2, added);
        Assert.Equal("backfill", (await h.GetAsync("100")).Origin);
    }

    // ---- Leases and worker updates ------------------------------------------------------------------

    [Fact]
    public async Task A_claimed_ad_returns_to_its_state_when_the_lease_runs_out()
    {
        await using var h = await WithArrivalsAsync(null, "900", "901");

        var claimed = await h.Store.ClaimAsync("triage", "claim-0001", 1, h.Time.Now);
        var id = Assert.Single(claimed).Id;
        Assert.Equal(States.Triaging, (await h.GetAsync(id)).State);

        h.Time.Advance(PipelineStore.LeaseTime - TimeSpan.FromSeconds(1));
        await h.Store.ExpireLeasesAsync(h.Time.Now);
        Assert.Equal(States.Triaging, (await h.GetAsync(id)).State);

        h.Time.Advance(TimeSpan.FromSeconds(1));
        await h.Store.ExpireLeasesAsync(h.Time.Now);
        Assert.Equal(States.New, (await h.GetAsync(id)).State);

        // The worker comes back later: its late rating still counts.
        var results = await h.Store.RateAsync([Rating(id, Ratings.Strong, "Good fit", ["Swedish B2"])], h.Time.Now);
        Assert.Equal("applied", Assert.Single(results).Result);
        Assert.Equal(States.Shortlisted, (await h.GetAsync(id)).State);
    }

    [Fact]
    public async Task A_retried_claim_gets_the_same_ads_not_a_second_batch()
    {
        await using var h = await WithArrivalsAsync(null, "910", "911", "912");

        var first = await h.Store.ClaimAsync("triage", "claim-0002", 2, h.Time.Now);
        var again = await h.Store.ClaimAsync("triage", "claim-0002", 2, h.Time.Now);

        Assert.Equal(first.Select(c => c.Id), again.Select(c => c.Id));
        Assert.Single(await h.Store.ClaimAsync("triage", "claim-0003", 5, h.Time.Now));
    }

    [Fact]
    public async Task Every_rating_is_kept_once_per_model_and_preference_version_and_the_ad_shows_the_latest()
    {
        await using var h = await WithArrivalsAsync(null, "920");
        var rating = Rating("920", Ratings.No, "Needs a licence", [], score: 12);

        Assert.Equal("applied", (await h.Store.RateAsync([rating], h.Time.Now))[0].Result);
        Assert.Equal("unchanged", (await h.Store.RateAsync([rating], h.Time.Now))[0].Result);
        Assert.Equal("conflict", (await h.Store.RateAsync([rating with { Verdict = Ratings.Strong }], h.Time.Now))[0].Result);
        Assert.Equal("conflict", (await h.Store.RateAsync([rating with { Score = 13 }], h.Time.Now))[0].Result);
        Assert.Equal("unknown", (await h.Store.RateAsync([rating with { Id = "999999" }], h.Time.Now))[0].Result);
        Assert.Equal("unknown-preference", (await h.Store.RateAsync([rating with { PreferenceVersion = 1 }], h.Time.Now))[0].Result);

        // A "no" no longer rejects: the ad waits in To review, sorted last, unless the owner turns hiding on.
        Assert.Equal((States.Shortlisted, 12), ((await h.GetAsync("920")).State, (await h.GetAsync("920")).Score));

        h.Time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal("stored", (await h.Store.RateAsync([rating with { Model = "other-model", Verdict = Ratings.Possible, Score = 55 }], h.Time.Now))[0].Result);
        var c = await h.GetAsync("920");
        Assert.Equal((Ratings.Possible, 55, "other-model", 0), (c.Rating, c.Score, c.RatingModel, c.PreferenceVersion));
        Assert.Equal([12, 55], (await h.Store.ListRatingsAsync("920")).Select(r => r.Score));
    }

    [Fact]
    public async Task A_rating_after_the_owner_acted_is_kept_without_moving_the_ad()
    {
        await using var h = await WithArrivalsAsync(null, "930");
        await h.Store.ActAsync("930", "skip", 1, h.Time.Now);

        var result = await h.Store.RateAsync([Rating("930", Ratings.Strong, "Great", [])], h.Time.Now);

        Assert.Equal("stored", result[0].Result);
        var c = await h.GetAsync("930");
        Assert.Equal((States.Skipped, Ratings.Strong), (c.State, c.Rating));
    }

    [Fact]
    public async Task Papers_go_from_approved_through_generating_to_ready_and_failures_wait_for_try_again()
    {
        await using var h = await WithArrivalsAsync(null, "940", "941");
        await h.Store.ActAsync("940", "prepare", 1, h.Time.Now);
        await h.Store.ActAsync("941", "prepare", 1, h.Time.Now);

        var claimed = await h.Store.ClaimAsync("documents", "docs-00001", 5, h.Time.Now);
        Assert.Equal(2, claimed.Count);

        Assert.Equal("applied", (await h.Store.ReportDocumentsAsync("940", "ready", "2026-12-01 Testföretaget", null, h.Time.Now)).Result);
        Assert.Equal("unchanged", (await h.Store.ReportDocumentsAsync("940", "ready", "2026-12-01 Testföretaget", null, h.Time.Now)).Result);
        Assert.Equal(States.Ready, (await h.GetAsync("940")).State);

        await h.Store.ReportDocumentsAsync("941", "failed", null, "PDF render failed", h.Time.Now);
        Assert.Equal((States.Approved, "failed"), ((await h.GetAsync("941")).State, (await h.GetAsync("941")).DocStatus));
        Assert.Empty(await h.Store.ClaimAsync("documents", "docs-00002", 5, h.Time.Now));

        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("941", "retry", 1, h.Time.Now));
        Assert.Single(await h.Store.ClaimAsync("documents", "docs-00003", 5, h.Time.Now));
    }

    [Fact]
    public async Task Owner_actions_can_be_undone_and_applied_is_logged()
    {
        await using var h = await WithArrivalsAsync(null, "950");

        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("950", "skip", 1, h.Time.Now));
        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("950", "undo", 1, h.Time.Now));
        Assert.Equal(States.New, (await h.GetAsync("950")).State);

        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("950", "applied", 1, h.Time.Now));
        Assert.Equal(1, (await h.Store.CountRowsAsync())["applied"]);
        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("950", "undo", 1, h.Time.Now));
        Assert.Equal(0, (await h.Store.CountRowsAsync())["applied"]);
        Assert.Equal(ActionResult.NotAllowed, await h.Store.ActAsync("950", "keep", 1, h.Time.Now));
    }

    [Fact]
    public async Task Should_have_been_kept_records_the_responsible_rule_and_moves_the_ad_to_review()
    {
        await using var h = await StartedAsync(GothenburgProfile.WithSearch(title: new KeywordRule { Exclude = ["system"] }));
        h.Time.Advance(TimeSpan.FromMinutes(5));
        h.Facts.Known["960"] = FactsFor("960");
        await h.ArriveAsync(Ad("960", published: h.Time.Now));
        await h.SettleAsync();
        Assert.Equal(States.Filtered, (await h.GetAsync("960")).State);

        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("960", "keep", 1, h.Time.Now));

        var c = await h.GetAsync("960");
        Assert.Equal((States.New, "titleExclude"), (c.State, c.DecisionRule));
        Assert.NotNull(c.CorrectedUtc);
        Assert.Equal(1, (await h.Store.CountRowsAsync())["corrections"]);

        // A re-run doesn't drop it again.
        await h.Service.RerunAsync(7);
        Assert.Equal(States.New, (await h.GetAsync("960")).State);
    }

    [Fact]
    public async Task Ads_no_longer_published_are_flagged()
    {
        await using var h = await WithArrivalsAsync(null, "970");
        await h.Cache.CommitBatchAsync([new Core.Ads.AdRemoval("970", h.Time.Now, null, null, null, null)], Core.Filtering.AdFilter.Default, h.Time.Now, h.Time.Now);

        await h.Service.CheckPublicationAsync(h.Time.Now);

        Assert.NotNull((await h.GetAsync("970")).UnpublishedUtc);
    }

    // ---- Storage ------------------------------------------------------------------------------------

    [Fact]
    public async Task Low_disk_pauses_intake_and_resumes_with_some_room_to_spare()
    {
        await using var h = await StartedAsync();
        h.Disk.Free = 500L * 1024 * 1024;
        h.Time.Advance(TimeSpan.FromMinutes(5));
        await h.ArriveAsync(Ad("980"));

        await h.Service.RunOnceAsync();
        Assert.True(h.Service.LowDisk);
        Assert.Null(await h.Store.GetAsync("980"));

        // Just above the limit isn't enough: no flapping.
        h.Disk.Free = 1100L * 1024 * 1024;
        await h.Service.RunOnceAsync();
        Assert.True(h.Service.LowDisk);

        h.Disk.Free = 2L * 1024 * 1024 * 1024;
        await h.Service.RunOnceAsync();
        Assert.False(h.Service.LowDisk);
        Assert.NotNull(await h.Store.GetAsync("980"));
    }

    [Fact]
    public async Task Pruning_waits_for_an_export_unless_told_otherwise()
    {
        await using var h = await StartedAsync(GothenburgProfile.WithSearch(title: new KeywordRule { Exclude = ["system"] }));
        h.Time.Advance(TimeSpan.FromMinutes(5));
        h.Facts.Known["990"] = FactsFor("990");
        await h.ArriveAsync(Ad("990", published: h.Time.Now));
        await h.SettleAsync();
        h.Time.Advance(TimeSpan.FromDays(31));
        var policy = new RetentionPolicy();

        var plan = await h.Store.PlanPruneAsync(policy, h.Time.Now, includeUnexported: false);
        Assert.Equal((0, 1), (plan.DroppedRows, plan.HeldBackUnexported));
        await h.Store.PruneAsync(policy, h.Time.Now, includeUnexported: false);
        Assert.NotNull(await h.Store.GetAsync("990"));

        var mark = await h.Store.ExportMarkAsync();
        await h.Store.MarkExportedAsync(mark.Seq, 1, h.Time.Now);
        Assert.Equal(1, (await h.Store.PlanPruneAsync(policy, h.Time.Now, includeUnexported: false)).DroppedRows);
        await h.Store.PruneAsync(policy, h.Time.Now, includeUnexported: false);
        Assert.Null(await h.Store.GetAsync("990"));
    }

    [Fact]
    public async Task Ads_the_owner_acted_on_are_kept_whole_for_good_and_only_untouched_ads_are_pruned()
    {
        await using var h = await WithArrivalsAsync(null, "995", "996", "997", "998");
        await h.Store.ActAsync("995", "skip", 1, h.Time.Now);
        await h.Store.ActAsync("996", "applied", 1, h.Time.Now);
        await h.Store.ActAsync("997", "prepare", 1, h.Time.Now);
        await h.Store.MarkPublicationAsync(["995", "996", "997", "998"], new HashSet<string>(), h.Time.Now);
        h.Time.Advance(TimeSpan.FromDays(400));

        var done = await h.Store.PruneAsync(new RetentionPolicy(), h.Time.Now, includeUnexported: true);
        Assert.Equal((0, 1), (done.DroppedRows, done.UnpublishedRows));
        Assert.Null(await h.Store.GetAsync("998")); // never acted on, unpublished long ago
        foreach (var id in new[] { "995", "996", "997" })
        {
            Assert.NotNull((await h.GetAsync(id)).Description);
        }

        Assert.Equal((3, 1), ((await h.Store.CountRowsAsync())["actedOn"], (await h.Store.CountRowsAsync())["applied"]));
    }

    [Fact]
    public async Task An_export_restores_into_a_fresh_instance_with_everything_it_held()
    {
        await using var h = await WithArrivalsAsync(null, "1100", "1101");
        await h.Store.RateAsync([Rating("1100", Ratings.Strong, "Fits well", ["Driving licence"])], h.Time.Now);
        await h.Store.ActAsync("1101", "applied", 1, h.Time.Now);
        var zipPath = Path.Combine(h.Layout.DataDirectory, "export.zip");

        long seq;
        await using (var file = File.Create(zipPath))
        {
            (seq, _) = await PipelineExport.WriteAsync(file, h.Store, "test", h.Time.Now, CancellationToken.None);
        }

        Assert.Equal((await h.Store.ExportMarkAsync()).Seq, seq);
        using (var zip = ZipFile.OpenRead(zipPath))
        {
            var manifest = JsonDocument.Parse(zip.GetEntry("manifest.json")!.Open()).RootElement;
            Assert.Equal(PipelineExport.Format, manifest.GetProperty("format").GetString());
            Assert.Equal(PipelineExport.Tables.Length + 7, manifest.GetProperty("files").GetArrayLength());
            using var csv = new StreamReader(zip.GetEntry("candidates.csv")!.Open());
            var text = await csv.ReadToEndAsync();
            Assert.Contains("Fits well", text, StringComparison.Ordinal);
            Assert.Contains("Driving licence", text, StringComparison.Ordinal);
            Assert.True(WatchProfile.TryParse(new StreamReader(zip.GetEntry("profile.json")!.Open()).ReadToEnd(), Places, out _, out _));
        }

        using var restored = PipelineStore.Open(h.Database.AdminConnectionString, h.Database.NewSchema());
        Assert.Null(await PipelineExport.RestoreAsync(zipPath, restored));
        Assert.Contains("empty schema", await PipelineExport.RestoreAsync(zipPath, restored), StringComparison.Ordinal); // not twice
        Assert.Contains("empty schema", await PipelineExport.RestoreAsync(zipPath, h.Store), StringComparison.Ordinal);

        var strong = Assert.IsType<Candidate>(await restored.GetAsync("1100"));
        Assert.Equal((States.Shortlisted, "Fits well"), (strong.State, strong.RatingReason));
        Assert.Equal(1, (await restored.CountRowsAsync())["applied"]);
        Assert.Equal((await h.Store.GetProfileAsync())!.Json, (await restored.GetProfileAsync())!.Json);
        Assert.Equal("restored", await restored.GetMetaAsync(MetaKeys.CacheId));
        Assert.Equal(seq, (await restored.ExportMarkAsync()).ExportedSeq);
    }

    [Fact]
    public async Task A_damaged_export_is_refused_before_anything_is_written()
    {
        await using var h = await WithArrivalsAsync(null, "1200");
        var zipPath = Path.Combine(h.Layout.DataDirectory, "export.zip");
        await using (var file = File.Create(zipPath))
        {
            await PipelineExport.WriteAsync(file, h.Store, "test", h.Time.Now, CancellationToken.None);
        }

        using (var zip = ZipFile.Open(zipPath, ZipArchiveMode.Update))
        {
            zip.GetEntry("candidates.csv")!.Delete();
            await using var writer = new StreamWriter(zip.CreateEntry("candidates.csv").Open());
            await writer.WriteAsync("tampered");
        }

        using var fresh = PipelineStore.Open(h.Database.AdminConnectionString, h.Database.NewSchema());
        Assert.Contains("checksum", await PipelineExport.RestoreAsync(zipPath, fresh), StringComparison.Ordinal);
        Assert.Equal(0, (await fresh.CountRowsAsync())["candidates"]);
        Assert.Null(await fresh.GetProfileAsync());
    }

    [Theory]
    [InlineData("=SUM(A1)", "'=SUM(A1)")]
    [InlineData("a,b", "\"a,b\"")]
    [InlineData("say \"hi\"", "\"say \"\"hi\"\"\"")]
    [InlineData("-1", "'-1")]
    [InlineData("plain", "plain")]
    public void Csv_cells_are_quoted_and_defused(string value, string cell)
    {
        Assert.Equal(cell, PipelineExport.Csv(value));
    }
}
