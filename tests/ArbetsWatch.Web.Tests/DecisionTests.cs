using System.IO.Compression;
using System.Text;
using System.Text.Json;
using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;

namespace ArbetsWatch.Web.Tests;

/// <summary>Ratings with scores, the hiding setting, preferences, decisions, the weekly check, history and the data set.</summary>
public sealed class DecisionTests
{
    private static async Task<PipelineHarness> WithArrivalsAsync(params string[] ids)
    {
        var h = new PipelineHarness();
        await h.BaselineAsync(Ad("100"));
        h.Time.Advance(TimeSpan.FromMinutes(10));
        await h.SaveProfileAsync(GothenburgProfile);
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

    private static RatingInput Rating(string id, string verdict, int score, string model = "m1", int preferenceVersion = 0) =>
        new(id, verdict, score, "Because", [], model, preferenceVersion);

    private static async Task<string[]> TabAsync(PipelineHarness h, string tab) =>
        [.. (await h.Store.ListTabAsync(tab, 100, 0)).Select(c => c.Id)];

    // ---- Rating "sort only" and the hiding setting ---------------------------------------------------------

    [Fact]
    public async Task By_default_a_no_hides_nothing_and_sorts_last_then_the_setting_hides_by_verdict_or_score()
    {
        await using var h = await WithArrivalsAsync("1", "2", "3", "4");
        await h.Store.RateAsync([Rating("1", Ratings.No, 5), Rating("2", Ratings.Possible, 45), Rating("3", Ratings.Strong, 90), Rating("4", Ratings.Possible, 60)], h.Time.Now);

        Assert.Equal(["3", "4", "2", "1"], await TabAsync(h, "review"));
        Assert.Empty(await TabAsync(h, "hidden"));

        await h.Store.SaveSettingsAsync(new PipelineSettings(new HideSetting(HideSetting.No, 40), 4));
        Assert.Equal(["3", "4", "2"], await TabAsync(h, "review"));
        Assert.Equal(["1"], await TabAsync(h, "hidden"));

        await h.Store.SaveSettingsAsync(new PipelineSettings(new HideSetting(HideSetting.Below, 50), 4));
        Assert.Equal(["3", "4"], await TabAsync(h, "review"));
        Assert.Equal(["2", "1"], await TabAsync(h, "hidden"));
        var tabs = await h.Store.CountTabsAsync();
        Assert.Equal((2, 2), (tabs["review"], tabs["hidden"]));

        // Acting on a hidden ad takes it out of hiding for good: the owner decided.
        await h.Store.ActAsync("2", "prepare", 1, h.Time.Now);
        Assert.Equal(["1"], await TabAsync(h, "hidden"));

        await h.Store.SaveSettingsAsync(new PipelineSettings(HideSetting.Default, 4));
        Assert.Equal(["3", "4", "1"], await TabAsync(h, "review"));
    }

    [Fact]
    public async Task What_if_counts_the_prepared_ads_a_setting_would_have_hidden_by_their_rating_at_the_time()
    {
        await using var h = await WithArrivalsAsync("1", "2", "3", "4", "5");
        await h.Store.RateAsync([Rating("1", Ratings.No, 10), Rating("2", Ratings.Possible, 35), Rating("3", Ratings.Strong, 80), Rating("5", Ratings.No, 2)], h.Time.Now);
        foreach (var id in new[] { "1", "2", "3", "4" })
        {
            await h.Store.ActAsync(id, "prepare", 1, h.Time.Now);
        }

        // Prepared and taken straight back: a slip, not a choice.
        await h.Store.ActAsync("5", "prepare", 1, h.Time.Now);
        await h.Store.ActAsync("5", "undo", 1, h.Time.Now);

        // Rated after the decision: doesn't count, the owner hadn't seen it.
        h.Time.Advance(TimeSpan.FromMinutes(1));
        await h.Store.RateAsync([Rating("4", Ratings.No, 1)], h.Time.Now);

        var no = await h.Store.WhatIfAsync(new HideSetting(HideSetting.No, 0));
        Assert.Equal((4, 3, 1), (no.Prepared, no.Rated, no.WouldHide));
        Assert.Equal("1", Assert.Single(no.Items).Id);

        var below = await h.Store.WhatIfAsync(new HideSetting(HideSetting.Below, 40));
        Assert.Equal(["1", "2"], below.Items.Select(i => i.Id).Order());
        Assert.Equal(0, (await h.Store.WhatIfAsync(HideSetting.Default)).WouldHide);
    }

    // ---- Preference text and the worker's context --------------------------------------------------------------

    [Fact]
    public async Task Preferences_are_versioned_and_a_stale_save_is_refused()
    {
        await using var h = new PipelineHarness();
        var first = await h.Store.SavePreferencesAsync("Backend, C#", "Sales", "No night shifts", 0, null, T0);
        Assert.Equal(1, first!.Version);
        Assert.Null(await h.Store.SavePreferencesAsync("x", "y", "z", 0, null, T0));
        var second = await h.Store.SavePreferencesAsync("Backend, C#, SQL", "Sales", "No night shifts", 1, "added SQL", T0.AddMinutes(1));

        Assert.Equal(2, second!.Version);
        Assert.Equal("Backend, C#, SQL", (await h.Store.GetPreferencesAsync())!.Wants);
        Assert.Equal([2, 1], (await h.Store.ListPreferencesAsync(10)).Select(p => p.Version));
    }

    [Fact]
    public async Task The_worker_gets_balanced_recent_examples_and_an_undone_decision_no_longer_counts()
    {
        await using var h = await WithArrivalsAsync("1", "2", "3", "4", "5", "6", "7");
        foreach (var id in new[] { "1", "2", "3", "4", "5" })
        {
            h.Time.Advance(TimeSpan.FromMinutes(1));
            await h.Store.ActAsync(id, "prepare", 1, h.Time.Now);
        }

        h.Time.Advance(TimeSpan.FromMinutes(1));
        await h.Store.ActAsync("6", "skip", new ActionOptions(["too_far"], "Two hours each way", null), 1, h.Time.Now);
        await h.Store.ActAsync("7", "skip", 1, h.Time.Now);
        await h.Store.ActAsync("7", "undo", 1, h.Time.Now);

        var (preferences, examples) = await h.Store.WorkerContextAsync(4);

        Assert.Null(preferences);
        var wanted = examples.Where(e => e.Outcome == "wanted").Select(e => e.Id).ToList();
        Assert.Equal(["5", "4", "3", "2"], wanted);
        var notWanted = Assert.Single(examples, e => e.Outcome == "not_wanted");
        Assert.Equal(("6", "too_far", "Two hours each way"), (notWanted.Id, Assert.Single(notWanted.Reasons), notWanted.Note));
    }

    // ---- Decisions and skip reasons ----------------------------------------------------------------------------

    [Fact]
    public async Task Every_action_is_logged_and_tags_added_after_a_one_tap_skip_belong_to_that_skip()
    {
        await using var h = await WithArrivalsAsync("1");
        await h.Store.ActAsync("1", "skip", 1, h.Time.Now);
        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("1", "reasons", new ActionOptions(["wrong_level", "other"], "Senior only", null), 1, h.Time.Now));
        await h.Store.ActAsync("1", "undo", 1, h.Time.Now);
        Assert.Equal(ActionResult.NotAllowed, await h.Store.ActAsync("1", "reasons", new ActionOptions(["language"], null, null), 1, h.Time.Now));

        var decisions = await h.Store.ListDecisionsAsync("1");
        Assert.Equal(["skip", "undo"], decisions.Select(d => d.Action));
        Assert.Equal(["wrong_level", "other"], decisions[0].Reasons);
        Assert.Equal(("Senior only", "off"), (decisions[0].Note, decisions[0].HideSetting));
        Assert.Equal((States.Skipped, States.New), (decisions[1].From, decisions[1].To));
    }

    // ---- The weekly check of hidden ads ---------------------------------------------------------------------------

    [Fact]
    public async Task A_weekly_check_shows_the_same_hidden_ads_all_week_and_labels_keep_them_or_bring_them_back()
    {
        await using var h = await WithArrivalsAsync("1", "2", "3");
        await h.Store.RateAsync([Rating("1", Ratings.No, 5), Rating("2", Ratings.No, 8), Rating("3", Ratings.Strong, 90)], h.Time.Now);
        Assert.False((await h.Store.CheckAsync(h.Time.Now)).Due); // hiding is off

        await h.Store.SaveSettingsAsync(new PipelineSettings(new HideSetting(HideSetting.No, 0), 4));
        var check = await h.Store.CheckAsync(h.Time.Now);
        Assert.True(check.Due);
        Assert.Equal(["1", "2"], check.Items.Select(c => c.Id).Order());
        Assert.Equal(check.Items.Select(c => c.Id), (await h.Store.CheckAsync(h.Time.Now.AddDays(1))).Items.Select(c => c.Id));

        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("1", "check", new ActionOptions([], null, CheckLabels.ShouldShow), 1, h.Time.Now));
        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("2", "check", new ActionOptions([], null, CheckLabels.HideOk), 1, h.Time.Now));
        Assert.Equal(ActionResult.NotAllowed, await h.Store.ActAsync("3", "check", new ActionOptions([], null, "maybe"), 1, h.Time.Now));

        Assert.Equal(["3", "1"], await TabAsync(h, "review"));
        Assert.Equal(["2"], await TabAsync(h, "hidden"));
        var after = await h.Store.CheckAsync(h.Time.Now);
        Assert.False(after.Due);
        Assert.Empty(after.Items);
        Assert.NotNull((await h.GetAsync("2")).ActedUtc); // labelled: part of the data set, never pruned
    }

    // ---- Application history ------------------------------------------------------------------------------------

    [Fact]
    public async Task Applying_records_a_dated_event_the_owner_can_change_and_undo_takes_it_back()
    {
        await using var h = await WithArrivalsAsync("1");
        await h.Store.ActAsync("1", "applied", 1, h.Time.Now);

        var applied = Assert.Single(await h.Store.ListEventsAsync("1"));
        Assert.Equal(("applied", "owner", PipelineStore.LocalDate(h.Time.Now), (DateTimeOffset?)null), (applied.Kind, applied.Source, applied.Date, applied.AtUtc));

        var earlier = PipelineStore.LocalDate(h.Time.Now).AddDays(-2);
        Assert.Equal(ActionResult.Done, await h.Store.EditEventAsync("1", applied.Id, earlier, "Sent by e-mail"));
        Assert.Equal((earlier, "Sent by e-mail"), (Assert.Single(await h.Store.ListEventsAsync("1")).Date, (await h.Store.ListEventsAsync("1"))[0].Note));

        await h.Store.ActAsync("1", "undo", 1, h.Time.Now);
        Assert.Empty(await h.Store.ListEventsAsync("1"));
    }

    [Fact]
    public async Task Several_events_are_allowed_removable_and_the_servers_own_keep_their_time()
    {
        await using var h = await WithArrivalsAsync("1");
        await h.Store.ActAsync("1", "prepare", 1, h.Time.Now);
        await h.Store.ClaimAsync("documents", "docs-00000001", 1, h.Time.Now);
        await h.Store.ReportDocumentsAsync("1", "ready", "Folder (1)", null, h.Time.Now);
        var today = PipelineStore.LocalDate(h.Time.Now);

        var interview = await h.Store.AddEventAsync("1", "interview", today, "Teams, 30 min", h.Time.Now);
        await h.Store.AddEventAsync("1", "interview", today, "On site", h.Time.Now);
        Assert.Null(await h.Store.AddEventAsync("nope", "interview", today, null, h.Time.Now));

        var events = await h.Store.ListEventsAsync("1");
        Assert.Equal(["papers_ready", "interview", "interview"], events.Select(e => e.Kind));
        var system = events[0];
        Assert.Equal(("system", h.Time.Now, (DateOnly?)null), (system.Source, system.AtUtc!.Value, system.Date));

        Assert.Equal(ActionResult.Done, await h.Store.RemoveEventAsync("1", interview!.Value));
        Assert.Equal(ActionResult.NotFound, await h.Store.RemoveEventAsync("1", system.Id)); // not the owner's to remove
        Assert.Equal(2, (await h.Store.ListEventsAsync("1")).Count);
    }

    [Fact]
    public async Task No_reply_is_only_suggested_after_the_configured_weeks_and_any_answer_stops_it()
    {
        await using var h = await WithArrivalsAsync("1", "2", "3");
        foreach (var id in new[] { "1", "2", "3" })
        {
            await h.Store.ActAsync(id, "applied", 1, h.Time.Now);
        }

        var applied = PipelineStore.LocalDate(h.Time.Now);
        await h.Store.AddEventAsync("2", "rejection", applied.AddDays(10), null, h.Time.Now);
        Assert.Empty(await h.Store.FollowUpsAsync(applied.AddDays(27), 4));

        var due = await h.Store.FollowUpsAsync(applied.AddDays(28), 4);
        Assert.Equal(["1", "3"], due.Select(f => f.Id));
        Assert.Equal(applied, due[0].Applied);
        Assert.Equal("1", Assert.Single(await h.Store.FollowUpsAsync(applied.AddDays(28), 4), f => f.Id == "1").Id);

        // Only the owner records it; the suggestion then goes away.
        await h.Store.AddEventAsync("1", "no_reply", applied.AddDays(28), null, h.Time.Now);
        Assert.Equal(["3"], (await h.Store.FollowUpsAsync(applied.AddDays(28), 4)).Select(f => f.Id));
        Assert.Equal("applied", Assert.Single(await h.Store.ListEventsAsync("3")).Kind); // nothing recorded by itself
    }

    // ---- Redo with a note ----------------------------------------------------------------------------------------

    [Fact]
    public async Task Ready_papers_go_back_with_a_note_the_documents_claim_delivers_and_undo_restores_them()
    {
        await using var h = await WithArrivalsAsync("1");
        await h.Store.ActAsync("1", "prepare", 1, h.Time.Now);
        await h.Store.ClaimAsync("documents", "docs-00000001", 1, h.Time.Now);
        await h.Store.ReportDocumentsAsync("1", "ready", "First (1)", null, h.Time.Now);

        Assert.Equal(ActionResult.NotAllowed, await h.Store.ActAsync("1", "redo", 1, h.Time.Now)); // a note is required
        Assert.Equal(ActionResult.Done, await h.Store.ActAsync("1", "redo", new ActionOptions([], "Shorter letter", null), 1, h.Time.Now));
        Assert.Equal((States.Approved, (string?)null, "Shorter letter"), ((await h.GetAsync("1")).State, (await h.GetAsync("1")).DocStatus, (await h.GetAsync("1")).RedoNote));

        await h.Store.ActAsync("1", "undo", 1, h.Time.Now);
        var back = await h.GetAsync("1");
        Assert.Equal((States.Ready, "ready", (string?)null), (back.State, back.DocStatus, back.RedoNote));

        await h.Store.ActAsync("1", "redo", new ActionOptions([], "Mention the licence", null), 1, h.Time.Now);
        var claimed = Assert.Single(await h.Store.ClaimAsync("documents", "docs-00000002", 1, h.Time.Now));
        Assert.Equal("Mention the licence", claimed.RedoNote);
        await h.Store.ReportDocumentsAsync("1", "ready", "Second (1)", null, h.Time.Now);
        Assert.Null((await h.GetAsync("1")).RedoNote);
        Assert.Equal(["prepare", "redo", "undo", "redo"], (await h.Store.ListDecisionsAsync("1")).Select(d => d.Action));
    }

    // ---- The data set and the activity report --------------------------------------------------------------------

    [Fact]
    public async Task The_data_set_has_one_line_per_decision_with_the_ad_every_rating_and_its_history()
    {
        await using var h = await WithArrivalsAsync("1", "2");
        await h.Store.RateAsync([Rating("1", Ratings.Strong, 80), Rating("2", Ratings.No, 10)], h.Time.Now);
        await h.Store.RateAsync([Rating("1", Ratings.Possible, 60, model: "m2")], h.Time.Now);
        await h.Store.ActAsync("1", "prepare", 1, h.Time.Now);
        await h.Store.ActAsync("1", "applied", 1, h.Time.Now);
        await h.Store.ActAsync("2", "skip", new ActionOptions(["wrong_field"], null, null), 1, h.Time.Now);

        using var buffer = new MemoryStream();
        Assert.Equal(3, await PipelineDataset.WriteDatasetAsync(buffer, h.Store, Places, CancellationToken.None));
        var lines = Encoding.UTF8.GetString(buffer.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(l => JsonDocument.Parse(l).RootElement).ToList();

        Assert.Equal(["prepare", "applied", "skip"], lines.Select(l => l.GetProperty("decision").GetProperty("action").GetString()));
        var first = lines[0];
        var ad = first.GetProperty("ad");
        Assert.Equal(("1", "Göteborg", "Västra Götalands län"), (ad.GetProperty("id").GetString(),
            ad.GetProperty("municipality").GetProperty("label").GetString(), ad.GetProperty("region").GetProperty("label").GetString()));
        Assert.Equal(OrgFor("1"), ad.GetProperty("orgNumber").GetString());
        Assert.Equal("Data/IT", ad.GetProperty("occupationField").GetProperty("label").GetString());
        Assert.Equal("Vi söker en utvecklare med C#.", ad.GetProperty("text").GetString());
        Assert.Equal([80, 60], first.GetProperty("ratings").EnumerateArray().Select(r => r.GetProperty("score").GetInt32()));
        Assert.Equal("applied", first.GetProperty("events")[0].GetProperty("kind").GetString());
        Assert.Equal("wrong_field", lines[2].GetProperty("decision").GetProperty("reasons")[0].GetString());

        using var csv = new MemoryStream();
        await PipelineDataset.WriteActivityAsync(csv, h.Store, CancellationToken.None);
        var rows = Encoding.UTF8.GetString(csv.ToArray()).TrimStart('﻿').Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal("date_applied,employer,title,place", rows[0]);
        Assert.StartsWith(PipelineStore.LocalDate(h.Time.Now).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) + ",", rows[1], StringComparison.Ordinal);
        Assert.Equal(2, rows.Length);
    }

    [Fact]
    public async Task An_export_holds_the_new_tables_and_restores_them()
    {
        await using var h = await WithArrivalsAsync("1");
        await h.Store.SavePreferencesAsync("a", "b", "c", 0, null, h.Time.Now);
        await h.Store.RateAsync([Rating("1", Ratings.Strong, 77, preferenceVersion: 1)], h.Time.Now);
        await h.Store.ActAsync("1", "applied", 1, h.Time.Now);

        using var zipBytes = new MemoryStream();
        await PipelineExport.WriteAsync(zipBytes, h.Store, "test", h.Time.Now, CancellationToken.None, Places);
        var path = Path.Combine(h.Layout.TempDirectory, "export.zip");
        Directory.CreateDirectory(h.Layout.TempDirectory);
        await File.WriteAllBytesAsync(path, zipBytes.ToArray());
        using (var zip = ZipFile.OpenRead(path))
        {
            Assert.NotNull(zip.GetEntry(PipelineDataset.DatasetName));
            Assert.NotNull(zip.GetEntry(PipelineDataset.ActivityName));
        }

        using var restored = PipelineStore.Open(h.Database.AdminConnectionString, h.Database.NewSchema());
        Assert.Null(await PipelineExport.RestoreAsync(path, restored));
        Assert.Equal(77, Assert.Single(await restored.ListRatingsAsync("1")).Score);
        Assert.Equal(["applied"], (await restored.ListDecisionsAsync("1")).Select(d => d.Action));
        Assert.Equal("applied", Assert.Single(await restored.ListEventsAsync("1")).Kind);
        Assert.Equal(1, (await restored.GetPreferencesAsync())!.Version);

        // Identity columns continue past the restored rows.
        await restored.AddEventAsync("1", "interview", PipelineStore.LocalDate(h.Time.Now), null, h.Time.Now);
        Assert.Equal(2, (await restored.ListEventsAsync("1")).Count);
    }
}
