using System.Runtime.CompilerServices;
using ArbetsWatch.Core.Ads;
using ArbetsWatch.Core.Sync;
using ArbetsWatch.Web.Pipeline;
using Microsoft.Extensions.Logging.Abstractions;
using static ArbetsWatch.Web.Tests.PipelineHarness;
using static ArbetsWatch.Web.Tests.ProfileTesting;

namespace ArbetsWatch.Web.Tests;

/// <summary>Several job searches under shared rules (docs/pipeline.md, "Rules"), and the preview that counts them.</summary>
public sealed class SearchTests
{
    private const string Developers = "DJh5_yyF_hEM";
    private const string WarehouseGroup = "Lag1_wrh_Grp";

    private static readonly SearchRule Python = Search("python", "Python developer",
        groups: new() { Mode = ConceptMode.KeepOnly, Concepts = [new(Developers, "Mjukvaru- och systemutvecklare m.fl.")] },
        title: new() { Require = ["utvecklare", "developer"] },
        description: new() { Require = ["python"] });

    private static readonly SearchRule Warehouse = Search("warehouse", "Warehouse",
        groups: new() { Mode = ConceptMode.KeepOnly, Concepts = [new(WarehouseGroup, "Lagerpersonal")] },
        title: new() { Require = ["lager"] });

    private static readonly WatchProfile TwoSearches = GothenburgProfile with { Searches = [Python, Warehouse] };

    private static AdFacts PythonFacts(string id) => FactsFor(id, headline: "Python-utvecklare", description: "Vi skriver Python och SQL.");

    private static AdFacts WarehouseFacts(string id, string? org = SameAsId) =>
        FactsFor(id, headline: "Lagerarbetare", description: "Truckkort är meriterande.", org: org) with
        {
            OccupationField = new Concept("wTEr_CBC_bqh", "Transport"),
            OccupationGroup = new Concept(WarehouseGroup, "Lagerpersonal"),
        };

    private static AdFacts NurseFacts(string id) =>
        FactsFor(id, headline: "Sjuksköterska", field: Healthcare, fieldLabel: "Hälso- och sjukvård", description: "Natt.") with
        {
            OccupationGroup = new Concept("Nurse_Grp_01", "Sjuksköterskor"),
        };

    private static RuleInput Input(AdFacts? facts, string headline = "Systemutvecklare") => new()
    {
        Id = facts?.Id ?? "1",
        Headline = facts?.Headline ?? headline,
        Employer = "Testföretaget AB",
        CountryId = Core.Places.PlaceCatalog.SwedenId,
        MunicipalityId = Goteborg,
        RegionId = VastraGotaland,
        PlaceLabel = "Göteborg",
        WorktimeId = FullTime,
        WorktimeLabel = "Heltid",
        When = T0,
        Facts = facts,
    };

    private static RuleDecision Decide(WatchProfile profile, RuleInput input)
    {
        Assert.True(WatchProfile.TryNormalize(profile, Places, out var normalized, out var error), error);
        return RuleEngine.Evaluate(normalized, input, Places, reposts: null);
    }

    // ---- Any search passes ------------------------------------------------------------------------

    [Fact]
    public void An_ad_is_kept_when_it_passes_any_search_and_every_search_it_passed_is_recorded()
    {
        var anyIt = Search("it", "Anything in IT", fields: new() { Mode = ConceptMode.KeepOnly, Concepts = [new(DataIt, "Data/IT")] });
        var profile = TwoSearches with { Searches = [Python, Warehouse, anyIt] };

        var developer = Decide(profile, Input(PythonFacts("1")));
        Assert.True(developer.Kept);
        Assert.Equal(["python", "it"], developer.Matched.Select(m => m.Id));
        Assert.Contains("matches “Python developer” (occupation group", developer.Reason, StringComparison.Ordinal);

        // The warehouse search has no description rule: a warehouse ad need not mention Python.
        var warehouse = Decide(profile, Input(WarehouseFacts("2")));
        Assert.True(warehouse.Kept);
        Assert.Equal([new SearchMatch("warehouse", "Warehouse")], warehouse.Matched);
        Assert.False(warehouse.Unsure);
    }

    [Fact]
    public void An_ad_no_search_passes_is_dropped_by_searches_naming_the_nearest_miss()
    {
        var decision = Decide(TwoSearches, Input(PythonFacts("1") with { Description = "Java och Kotlin." }));

        Assert.Equal(Verdict.Dropped, decision.Verdict);
        Assert.Equal("searches", decision.Rule);
        Assert.StartsWith("Dropped: matched none of your 2 searches. Nearest, “Python developer”: the description has none of “python”",
            decision.Reason, StringComparison.Ordinal);
        Assert.Empty(decision.Matched);

        // Both fail on their first rule: neither is nearer, so the first is named as an example.
        var nurse = Decide(TwoSearches, Input(NurseFacts("2")));
        Assert.StartsWith("Dropped: matched none of your 2 searches. For example, “Python developer”: the occupation group",
            nurse.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void Shared_rules_apply_to_every_search_and_are_named_first()
    {
        var profile = TwoSearches with { DropIfDrivingLicenceRequired = true };

        Assert.Equal("drivingLicence", Decide(profile, Input(PythonFacts("1") with { DrivingLicenceRequired = true })).Rule);
        Assert.Equal("drivingLicence", Decide(profile, Input(NurseFacts("2") with { DrivingLicenceRequired = true })).Rule);
        Assert.Equal("places", Decide(profile, Input(PythonFacts("3")) with { MunicipalityId = Malmo, RegionId = null }).Rule);
    }

    [Fact]
    public void Without_searches_the_shared_rules_alone_decide_and_an_empty_search_passes_everything()
    {
        Assert.True(Decide(GothenburgProfile, Input(NurseFacts("1"))).Kept);
        Assert.Empty(Decide(GothenburgProfile, Input(NurseFacts("1"))).Matched);

        var empty = GothenburgProfile with { Searches = [Search("all", "Everything"), Python] };
        var kept = Decide(empty, Input(NurseFacts("1")));
        Assert.True(kept.Kept);
        Assert.Equal("all", Assert.Single(kept.Matched).Id);
    }

    [Fact]
    public void A_pass_that_hangs_on_a_rule_not_checked_yet_is_unsure()
    {
        // The text isn't known: the Python search's description rule is skipped, so its pass is not certain.
        var noText = Decide(TwoSearches, Input(PythonFacts("1") with { Description = null }));
        Assert.True(noText.Kept);
        Assert.True(noText.Unsure);
        Assert.Contains("description not checked", noText.Reason, StringComparison.Ordinal);

        // Nothing known but the title: the occupation rules are skipped too.
        Assert.True(Decide(TwoSearches, Input(null, headline: "Lagerarbetare")).Unsure);

        // A certain pass of another search makes the ad certain.
        var anyLager = Search("lager", "Lager words", title: new() { Require = ["lager"] });
        Assert.False(Decide(TwoSearches with { Searches = [Python, anyLager] }, Input(null, headline: "Lagerutvecklare")).Unsure);
    }

    // ---- Old rules ----------------------------------------------------------------------------------

    private const string SchemaOne = """
        {
          "schema": 1,
          "places": { "municipalities": ["PVZL_BQT_XtL"] },
          "worktime": ["full", "none"],
          "occupationFields": { "mode": "keepOnly", "concepts": [{ "id": "apaJ_2ja_LuF", "label": "Data/IT" }] },
          "occupationGroups": { "mode": "off", "concepts": [] },
          "title": { "require": ["utvecklare"], "exclude": ["senior"] },
          "description": { "require": [], "exclude": ["konsultuppdrag"] },
          "excludeEmployers": ["bemanning"],
          "dropIfDrivingLicenceRequired": true,
          "dropIfExperienceRequired": false,
          "employmentTypes": { "mode": "exclude", "concepts": [{ "id": "Hour_ly_0001", "label": "Behovsanställning" }] },
          "durations": { "mode": "off", "concepts": [] },
          "repost": { "enabled": false, "days": 30 }
        }
        """;

    /// <summary>What a single rule set decided before searches: verdict and responsible rule, worked out by hand.</summary>
    public static TheoryData<string, AdFacts, string, string> SchemaOneCases => new()
    {
        { "kept", FactsFor("1"), "kept", "kept" },
        { "field", NurseFacts("2"), "dropped", "occupationField" },
        { "senior", FactsFor("3", headline: "Senior systemutvecklare"), "dropped", "titleExclude" },
        { "no title word", FactsFor("4", headline: "Projektledare IT"), "dropped", "titleRequire" },
        { "text word", FactsFor("5", description: "Ett konsultuppdrag på sex månader."), "dropped", "descriptionExclude" },
        { "licence", FactsFor("6", licence: true), "dropped", "drivingLicence" },
        { "employer", FactsFor("7") with { Employer = "Bemanningsfirman AB" }, "dropped", "employer" },
        { "employment", FactsFor("8") with { EmploymentType = new Concept("Hour_ly_0001", "Behovsanställning") }, "dropped", "employmentType" },

        // Two rules fail: the earlier one in the old order is named, whether it is shared or a search's own.
        { "field and licence", NurseFacts("9") with { DrivingLicenceRequired = true }, "dropped", "occupationField" },
        { "licence and title", FactsFor("10", headline: "Senior utvecklare", licence: true), "dropped", "drivingLicence" },
        { "employment and senior", FactsFor("11", headline: "Senior utvecklare") with { EmploymentType = new Concept("Hour_ly_0001", "B") }, "dropped", "employmentType" },
        { "no details", null!, "kept", "kept" },
    };

    [Theory]
    [MemberData(nameof(SchemaOneCases))]
    public void A_schema_1_profile_decides_exactly_as_before(string label, AdFacts facts, string verdict, string rule)
    {
        Assert.True(WatchProfile.TryParse(SchemaOne, Places, out var profile, out var error), error);

        var decision = RuleEngine.Evaluate(profile, Input(facts), Places, reposts: null);

        Assert.True(verdict == decision.Verdict.ToString().ToLowerInvariant(), $"{label}: {decision.Reason}");
        Assert.Equal(rule, decision.Rule);
    }

    [Fact]
    public void A_schema_1_profile_becomes_the_same_shared_rules_and_one_search()
    {
        Assert.True(WatchProfile.TryParse(SchemaOne, Places, out var profile, out var error), error);

        Assert.Equal(WatchProfile.CurrentSchema, profile.Schema);
        Assert.Equal(["bemanning"], profile.ExcludeEmployers);
        Assert.True(profile.DropIfDrivingLicenceRequired);
        Assert.Equal(ConceptMode.Exclude, profile.EmploymentTypes.Mode);
        var search = Assert.Single(profile.Searches);
        Assert.Equal((WatchProfile.LegacySearchId, WatchProfile.LegacySearchName), (search.Id, search.Name));
        Assert.Equal(DataIt, Assert.Single(search.OccupationFields.Concepts).Id);
        Assert.Equal(["utvecklare"], search.Title.Require);
        Assert.Equal(["konsultuppdrag"], search.Description.Exclude);

        // Written back in today's form, it reads the same.
        Assert.Contains("\"schema\": 2", profile.ToJson(), StringComparison.Ordinal);
        Assert.True(WatchProfile.TryParse(profile.ToJson(), Places, out var again, out _));
        Assert.Equal(profile.ToJson(), again.ToJson());

        // Without occupation or word rules there is no search, and the shared rules decide alone as they did.
        Assert.True(WatchProfile.TryParse("""{"schema":1,"places":{"allSweden":true},"worktime":["full"]}""", Places, out var plain, out _));
        Assert.Empty(plain.Searches);
    }

    [Theory]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"searches":[{"id":"Python!","name":"P"}]}""", "search ID")]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"searches":[{"id":"p","name":" "}]}""", "name of 1 to 60")]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"searches":[{"id":"a","name":"Same"},{"id":"b","name":"same"}]}""", "share the name")]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"searches":[{"id":"a","name":"A"},{"id":"a","name":"B"}]}""", "share the name or ID")]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"searches":[{"id":"a","name":"A","title":{"require":["x"]},"surprise":1}]}""", "expected fields")]
    [InlineData("""{"schema":2,"places":{"allSweden":true},"occupationFields":{"mode":"off","concepts":[]}}""", "expected fields")]
    public void Searches_that_cant_be_used_are_refused_with_a_reason(string json, string because)
    {
        Assert.False(WatchProfile.TryParse(json, Places, out _, out var error));
        Assert.Contains(because, error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void There_are_at_most_twenty_searches()
    {
        var twenty = GothenburgProfile with { Searches = [.. Enumerable.Range(1, WatchProfile.MaxSearches).Select(i => Search($"s{i}", $"Search {i}"))] };
        Assert.True(WatchProfile.TryNormalize(twenty, Places, out _, out _));

        var more = twenty with { Searches = [.. twenty.Searches, Search("s21", "Search 21")] };
        Assert.False(WatchProfile.TryNormalize(more, Places, out _, out var error));
        Assert.Contains("At most 20 searches", error, StringComparison.Ordinal);
    }

    // ---- In the pipeline ----------------------------------------------------------------------------

    private static async Task<PipelineHarness> ArrivedAsync(WatchProfile profile, params AdFacts[] ads)
    {
        var h = new PipelineHarness();
        await h.BaselineAsync(Ad("100"));
        h.Time.Advance(TimeSpan.FromMinutes(10));
        await h.SaveProfileAsync(profile);
        h.Time.Advance(TimeSpan.FromMinutes(5));
        foreach (var facts in ads)
        {
            h.Facts.Known[facts.Id] = facts;
        }

        await h.ArriveAsync([.. ads.Select(f => Ad(f.Id, headline: f.Headline!, published: h.Time.Now))]);
        h.Time.Advance(TimeSpan.FromMinutes(1));
        await h.SettleAsync();
        return h;
    }

    [Fact]
    public async Task Kept_ads_carry_the_searches_they_matched_and_the_lists_filter_by_one()
    {
        await using var h = await ArrivedAsync(TwoSearches, PythonFacts("700"), WarehouseFacts("701"), NurseFacts("702"));

        Assert.Equal([new SearchMatch("python", "Python developer")], (await h.GetAsync("700")).MatchedSearches);
        Assert.Equal([new SearchMatch("warehouse", "Warehouse")], (await h.GetAsync("701")).MatchedSearches);
        var nurse = await h.GetAsync("702");
        Assert.Equal((States.Filtered, "searches"), (nurse.State, nurse.DecisionRule));
        Assert.Empty(nurse.MatchedSearches);

        Assert.Equal(["700", "701"], (await h.Store.ListTabAsync("review", 50, 0)).Select(c => c.Id).Order(StringComparer.Ordinal));
        Assert.Equal("701", Assert.Single(await h.Store.ListTabAsync("review", 50, 0, search: "warehouse")).Id);
        Assert.Empty(await h.Store.ListTabAsync("review", 50, 0, search: "nobody"));
    }

    [Fact]
    public async Task Renaming_a_search_brings_the_recorded_name_up_to_date_on_a_re_run()
    {
        await using var h = await ArrivedAsync(TwoSearches, WarehouseFacts("710"));

        await h.SaveProfileAsync(TwoSearches with { Searches = [Python, Warehouse with { Name = "Lager och logistik" }] });
        await h.Service.RerunAsync(7);

        Assert.Equal([new SearchMatch("warehouse", "Lager och logistik")], (await h.GetAsync("710")).MatchedSearches);
    }

    [Fact]
    public async Task A_stored_schema_1_version_keeps_deciding_as_it_did()
    {
        await using var h = new PipelineHarness();
        await h.BaselineAsync(Ad("100"));
        h.Time.Advance(TimeSpan.FromMinutes(10));

        // Saved by an older server: the JSON is stored as it was written.
        Assert.NotNull(await h.Store.SaveProfileAsync(SchemaOne, 0, null, h.Time.Now));
        h.Time.Advance(TimeSpan.FromMinutes(5));
        h.Facts.Known["720"] = FactsFor("720");
        h.Facts.Known["721"] = FactsFor("721", headline: "Senior utvecklare");
        await h.ArriveAsync(Ad("720", published: h.Time.Now), Ad("721", headline: "Senior utvecklare", published: h.Time.Now));
        h.Time.Advance(TimeSpan.FromMinutes(1));
        await h.SettleAsync();

        Assert.Equal(States.New, (await h.GetAsync("720")).State);
        Assert.Equal((States.Filtered, "titleExclude"), ((await h.GetAsync("721")).State, (await h.GetAsync("721")).DecisionRule));
        Assert.Equal(WatchProfile.LegacySearchName, Assert.Single((await h.GetAsync("720")).MatchedSearches).Name);
    }

    /// <summary>
    /// The preview's promise: for the same ads and rules, saving and re-running keeps what it counted. Ads the pipeline
    /// never saw are decided on the mirror's facts, with every rule but text words (none here), so the count is exact;
    /// an ad whose facts the mirror lacks is counted as unsure, and the re-run decides it on its real details.
    /// </summary>
    [Fact]
    public async Task The_preview_counts_what_saving_and_re_running_then_keep()
    {
        await using var h = new PipelineHarness();
        var earlier = new[]
        {
            PythonFacts("300"), PythonFacts("301") with { Headline = "Java-utvecklare" }, FactsFor("302", headline: "Systemutvecklare"),
            WarehouseFacts("303"), WarehouseFacts("304") with { Headline = "Truckförare" }, NurseFacts("305"),
            WarehouseFacts("306", org: "5569999999"), WarehouseFacts("307", org: "5569999999"),
            FactsFor("308", headline: "Lagerutvecklare", licence: true),
            NurseFacts("309") with { Headline = "Lagersjuksköterska" },
        };
        var published = new Dictionary<string, DateTimeOffset>(StringComparer.Ordinal);
        for (var i = 0; i < earlier.Length; i++)
        {
            published[earlier[i].Id] = T0.AddHours(-48 + i);
        }

        await h.BaselineAsync([.. earlier.Select(f => Ad(f.Id, headline: f.Headline!, published: published[f.Id]))]);
        h.Time.Advance(TimeSpan.FromMinutes(10));
        await h.SaveProfileAsync(GothenburgProfile);

        // The mirror kept the facts of all but the last ad (it arrived before facts were kept).
        await h.Store.UpsertFacetsAsync([.. earlier.SkipLast(1).Select(f => Facet(f, published[f.Id]))], h.Time.Now);

        var draft = TwoSearches with
        {
            DropIfDrivingLicenceRequired = true,
            Searches = [Python with { Description = new() }, Warehouse],
            Repost = new RepostRule { Days = 30 },
        };
        Assert.True(WatchProfile.TryNormalize(draft, Places, out draft, out _));
        var preview = await h.Service.PreviewAsync(draft, 7);

        Assert.Equal(10, preview.Total.Ads);
        Assert.Equal(1, preview.Total.FactsUnknown);
        Assert.Equal(1, preview.Total.Unsure);
        Assert.Equal(1, preview.Total.Duplicates);
        Assert.Equal(6, preview.Total.Kept); // 300, 301, 302, 303, 306 for sure; 309 unsure (its occupation isn't known here)
        Assert.Equal(new[] { ("python", 3), ("warehouse", 3) }, preview.Total.PerSearch.Select(s => (s.Id, s.Kept)));
        Assert.Equal(0, (await h.Store.CountStatesAsync()).Values.Sum());

        // Save, re-run, fetch the details: the same ads are kept, and the unsure one is decided on its real occupation.
        await h.SaveProfileAsync(draft);
        await h.Service.RerunAsync(7);
        foreach (var facts in earlier)
        {
            h.Facts.Known[facts.Id] = facts;
        }

        await h.SettleAsync();
        var review = await h.Store.ListTabAsync("review", 50, 0);
        Assert.Equal(["300", "301", "302", "303", "306"], review.Select(c => c.Id).Order(StringComparer.Ordinal));
        Assert.Equal(preview.Total.Kept - preview.Total.Unsure, review.Count);
        Assert.Equal((States.Duplicate, "306"), ((await h.GetAsync("307")).State, (await h.GetAsync("307")).DuplicateOf));
        Assert.Equal("searches", (await h.GetAsync("309")).DecisionRule);
    }

    private static AdFacet Facet(AdFacts f, DateTimeOffset at) =>
        new(f.Id, at, at.AddDays(30), f.OrgNumber, f.Occupation, f.OccupationGroup, f.OccupationField, f.EmploymentType, f.Duration,
            f.DrivingLicenceRequired, f.ExperienceRequired);

    // ---- Facts from the stream ----------------------------------------------------------------------

    private sealed class FakeStream(IReadOnlyList<SourceRecord> snapshot, IReadOnlyList<SourceRecord> changes) : IJobStreamClient
    {
        public async IAsyncEnumerable<SourceRecord> ReadSnapshotAsync([EnumeratorCancellation] CancellationToken cancellationToken)
        {
            foreach (var record in snapshot)
            {
                await Task.Yield();
                yield return record;
            }
        }

        public Task<IReadOnlyList<SourceRecord>> ReadChangesAsync(DateTimeOffset afterUtc, DateTimeOffset beforeUtc, CancellationToken cancellationToken) =>
            Task.FromResult(changes);
    }

    [Fact]
    public async Task The_facts_of_streamed_ads_are_kept_and_forgotten_on_removal_and_the_records_pass_unchanged()
    {
        await using var h = new PipelineHarness();
        const string record = """
            {"id":"90000001","headline":"Systemutvecklare","timestamp":1791306145951,
             "employer":{"name":"Testföretaget AB","organization_number":"5560000000"},
             "occupation":{"concept_id":"rQds_YGd_quU","label":"Mjukvaruutvecklare"},
             "occupation_group":{"concept_id":"DJh5_yyF_hEM","label":"Mjukvaru- och systemutvecklare m.fl."},
             "occupation_field":{"concept_id":"apaJ_2ja_LuF","label":"Data/IT"},
             "driving_license_required":true,"experience_required":false}
            """;
        var ad = Assert.IsType<AdSummary>(AdRecordParser.Parse(record.ReplaceLineEndings(""), T0));
        var other = ad with { Id = "90000002", Facets = ad.Facets! with { OccupationGroupId = "not a concept id", OrganizationNumber = "556000-0001" } };
        var older = ad with { ChangedUtc = ad.ChangedUtc.AddDays(-1), Facets = ad.Facets! with { OccupationLabel = "Older" } };
        var removal = new AdRemoval("90000002", T0, null, null, null, null);
        var client = new FacetCapturingStreamClient(new FakeStream([ad, other], [older, removal]), h.Store, h.Time, NullLogger.Instance);

        var passed = new List<SourceRecord>();
        await foreach (var item in client.ReadSnapshotAsync(CancellationToken.None))
        {
            passed.Add(item);
        }

        Assert.Equal([ad, other], passed);
        var kept = await h.Store.GetFacetsAsync(["90000001", "90000002"]);
        Assert.Equal("Data/IT", kept["90000001"].OccupationField?.Label);
        Assert.Equal("5560000000", kept["90000001"].OrgNumber);
        Assert.True(kept["90000001"].DrivingLicenceRequired);
        Assert.Null(kept["90000002"].OccupationGroup); // not a taxonomy ID: treated as absent
        Assert.Equal("5560000001", kept["90000002"].OrgNumber);

        Assert.Equal([older, removal], await client.ReadChangesAsync(T0, T0, CancellationToken.None));
        kept = await h.Store.GetFacetsAsync(["90000001", "90000002"]);
        Assert.Equal("Mjukvaruutvecklare", kept["90000001"].Occupation?.Label); // the older state didn't overwrite it
        Assert.False(kept.ContainsKey("90000002"));
    }
}
