using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;

namespace ArbetsWatch.Web.Tests;

public sealed class RuleEngineTests
{
    private static RuleInput Input(AdFacts? facts, string? municipality = Goteborg, string? worktime = FullTime, string headline = "Systemutvecklare") => new()
    {
        Id = facts?.Id ?? "1001",
        Headline = facts?.Headline ?? headline,
        Employer = "Testföretaget AB",
        CountryId = Core.Places.PlaceCatalog.SwedenId,
        MunicipalityId = municipality,
        RegionId = municipality is Goteborg or Molndal ? VastraGotaland : null,
        PlaceLabel = municipality == Goteborg ? "Göteborg" : "Malmö",
        WorktimeId = worktime,
        WorktimeLabel = worktime == FullTime ? "Heltid" : worktime is null ? null : "Deltid",
        When = T0,
        Facts = facts,
    };

    private static RuleDecision Decide(WatchProfile profile, RuleInput input, RepostLookup? reposts = null)
    {
        Assert.True(WatchProfile.TryNormalize(profile, Places, out var normalized, out var error), error);
        return RuleEngine.Evaluate(normalized, input, Places, reposts);
    }

    [Fact]
    public void A_kept_ad_says_where_and_which_rules_it_passed()
    {
        var profile = GothenburgProfile with
        {
            OccupationFields = new ConceptRule { Mode = ConceptMode.KeepOnly, Concepts = [new Concept(DataIt, "Data/IT")] },
            Title = new KeywordRule { Require = ["utvecklare"] },
        };

        var decision = Decide(profile, Input(FactsFor("1001")));

        Assert.True(decision.Kept);
        Assert.Equal("kept", decision.Rule);
        Assert.Contains("Göteborg", decision.Reason, StringComparison.Ordinal);
        Assert.Contains("occupation field “Data/IT”", decision.Reason, StringComparison.Ordinal);
        Assert.Contains("title has “utvecklare”", decision.Reason, StringComparison.Ordinal);
    }

    public static TheoryData<string, WatchProfile, AdFacts, string> Drops => new()
    {
        { "occupationField", GothenburgProfile with { OccupationFields = new() { Mode = ConceptMode.KeepOnly, Concepts = [new(Healthcare, "Hälso- och sjukvård")] } }, FactsFor("1"), "isn't one of “Hälso- och sjukvård”" },
        { "occupationField", GothenburgProfile with { OccupationFields = new() { Mode = ConceptMode.Exclude, Concepts = [new(DataIt, "Data/IT")] } }, FactsFor("1"), "“Data/IT” is excluded" },
        { "occupationGroup", GothenburgProfile with { OccupationGroups = new() { Mode = ConceptMode.Exclude, Concepts = [new("DJh5_yyF_hEM", "Mjukvaruutvecklare")] } }, FactsFor("1"), "occupation group" },
        { "employmentType", GothenburgProfile with { EmploymentTypes = new() { Mode = ConceptMode.Exclude, Concepts = [new(Permanent, "Tillsvidare")] } }, FactsFor("1"), "employment type" },
        { "duration", GothenburgProfile with { Durations = new() { Mode = ConceptMode.KeepOnly, Concepts = [new("gJRb_akA_95y", "6 månader")] } }, FactsFor("1"), "duration" },
        { "employer", GothenburgProfile with { ExcludeEmployers = ["testföretaget"] }, FactsFor("1"), "matches “testföretaget”" },
        { "employer", GothenburgProfile with { ExcludeEmployers = ["556000-0001"] }, FactsFor("1"), "556000-0001 is on the exclude list" },
        { "drivingLicence", GothenburgProfile with { DropIfDrivingLicenceRequired = true }, FactsFor("1", licence: true), "driving licence" },
        { "experience", GothenburgProfile with { DropIfExperienceRequired = true }, FactsFor("1", experience: true), "previous experience" },
        { "titleExclude", GothenburgProfile with { Title = new() { Exclude = ["SYSTEM"] } }, FactsFor("1"), "title contains “SYSTEM”" },
        { "titleRequire", GothenburgProfile with { Title = new() { Require = ["sjuksköterska", "läkare"] } }, FactsFor("1"), "none of “sjuksköterska”, “läkare”" },
        { "descriptionExclude", GothenburgProfile with { Description = new() { Exclude = ["c#"] } }, FactsFor("1"), "description contains “c#”" },
        { "descriptionRequire", GothenburgProfile with { Description = new() { Require = ["python"] } }, FactsFor("1"), "description has none of “python”" },
    };

    [Theory]
    [MemberData(nameof(Drops))]
    public void Each_rule_drops_with_its_own_name_and_a_sentence_saying_why(string rule, WatchProfile profile, AdFacts facts, string because)
    {
        var decision = Decide(profile, Input(facts));

        Assert.Equal(Verdict.Dropped, decision.Verdict);
        Assert.Equal(rule, decision.Rule);
        Assert.StartsWith("Dropped: ", decision.Reason, StringComparison.Ordinal);
        Assert.Contains(because, decision.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void Places_and_working_hours_come_first_with_the_same_rules_as_the_list()
    {
        Assert.Equal("places", Decide(GothenburgProfile, Input(FactsFor("1"), municipality: Malmo)).Rule);
        Assert.Equal("worktime", Decide(GothenburgProfile, Input(FactsFor("1"), worktime: PartTime)).Rule);

        // Not specified is chosen in this profile, so an ad without working hours passes.
        Assert.True(Decide(GothenburgProfile, Input(FactsFor("1"), worktime: null)).Kept);

        // A whole län includes its municipalities.
        var region = GothenburgProfile with { Places = new PlaceChoice { Regions = [VastraGotaland] } };
        Assert.True(Decide(region, Input(FactsFor("1"), municipality: Molndal)).Kept);
    }

    /// <summary>What the help page (ui/src/Help.tsx, "Missing information") tells the owner about ads that leave things out.</summary>
    [Fact]
    public void Ads_with_missing_information_are_treated_as_the_help_page_says()
    {
        var allSweden = GothenburgProfile with { Places = new PlaceChoice { AllSweden = true } };
        var noPlace = Input(FactsFor("1"), municipality: null);
        var regionOnly = noPlace with { RegionId = VastraGotaland };
        var abroad = noPlace with { CountryId = "abroad-concept" };

        // No place: only All of Sweden keeps it. Abroad: never.
        Assert.Equal("places", Decide(GothenburgProfile, noPlace).Rule);
        Assert.True(Decide(allSweden, noPlace).Kept);
        Assert.Equal("places", Decide(allSweden, abroad).Rule);

        // Only the län given: a whole län keeps it, some of its municipalities don't.
        Assert.Equal("places", Decide(GothenburgProfile, regionOnly).Rule);
        Assert.True(Decide(GothenburgProfile with { Places = new PlaceChoice { Regions = [VastraGotaland] } }, regionOnly).Kept);

        // Working hours not given: kept only when "not given" is chosen; an unusual value only when all three are.
        Assert.Equal("worktime", Decide(GothenburgProfile with { Worktime = ["full"] }, Input(FactsFor("1"), worktime: null)).Rule);
        Assert.Equal("worktime", Decide(GothenburgProfile, Input(FactsFor("1"), worktime: "other-hours")).Rule);
        Assert.True(Decide(GothenburgProfile with { Worktime = ["full", "part", "none"] }, Input(FactsFor("1"), worktime: "other-hours")).Kept);

        // An ad without an occupation field: "keep only these" drops it, "drop these" keeps it.
        var noField = FactsFor("1") with { OccupationField = null };
        Assert.Equal("occupationField", Decide(GothenburgProfile with { OccupationFields = new() { Mode = ConceptMode.KeepOnly, Concepts = [new(DataIt, "Data/IT")] } }, Input(noField)).Rule);
        Assert.True(Decide(GothenburgProfile with { OccupationFields = new() { Mode = ConceptMode.Exclude, Concepts = [new(DataIt, "Data/IT")] } }, Input(noField)).Kept);

        // A requirement the ad doesn't state is not held against it.
        Assert.True(Decide(GothenburgProfile with { DropIfDrivingLicenceRequired = true, DropIfExperienceRequired = true }, Input(FactsFor("1", licence: null, experience: null))).Kept);

        // A word on both lists: "must not contain" wins.
        Assert.Equal("titleExclude", Decide(GothenburgProfile with { Title = new() { Require = ["utvecklare"], Exclude = ["system"] } }, Input(FactsFor("1"))).Rule);
    }

    [Fact]
    public void The_first_failing_rule_in_the_fixed_order_is_the_one_responsible()
    {
        var profile = GothenburgProfile with
        {
            DropIfDrivingLicenceRequired = true,
            Title = new KeywordRule { Exclude = ["system"] },
        };

        Assert.Equal("drivingLicence", Decide(profile, Input(FactsFor("1", licence: true))).Rule);
    }

    [Fact]
    public void Without_details_the_rules_that_need_them_are_skipped_and_the_reason_says_so()
    {
        var profile = GothenburgProfile with
        {
            OccupationFields = new ConceptRule { Mode = ConceptMode.KeepOnly, Concepts = [new Concept(Healthcare, "Vård")] },
            DropIfDrivingLicenceRequired = true,
            Description = new KeywordRule { Require = ["python"] },
            Title = new KeywordRule { Exclude = ["chef"] },
        };

        var kept = Decide(profile, Input(null));
        Assert.True(kept.Kept);
        Assert.Contains("details couldn't be fetched", kept.Reason, StringComparison.Ordinal);

        // The title is known from the cache, so a title rule still applies.
        Assert.Equal("titleExclude", Decide(profile, Input(null, headline: "Avdelningschef")).Rule);
    }

    [Fact]
    public void Keywords_ignore_case_and_match_inside_words()
    {
        var profile = GothenburgProfile with { Title = new KeywordRule { Require = ["LÄRARE"] } };

        Assert.True(Decide(profile, Input(FactsFor("1", headline: "Förskollärare till Hisingen"))).Kept);
    }

    [Fact]
    public void A_repost_is_the_later_ad_with_the_same_employer_and_title_within_the_window()
    {
        var calls = new List<(string Org, string Key, DateTimeOffset From)>();
        RepostLookup earlier = (id, org, key, from, when) =>
        {
            calls.Add((org, key, from));
            return new RepostMatch("900", T0.AddDays(-3));
        };

        var decision = Decide(GothenburgProfile with { Repost = new RepostRule { Days = 14 } }, Input(FactsFor("1", headline: "Systemutvecklare – Java!")), earlier);

        Assert.Equal(Verdict.Duplicate, decision.Verdict);
        Assert.Equal("900", decision.DuplicateOf);
        Assert.Contains("ad 900", decision.Reason, StringComparison.Ordinal);
        var call = Assert.Single(calls);
        Assert.Equal(OrgFor("1"), call.Org);
        Assert.Equal("systemutvecklare java", call.Key);
        Assert.Equal(T0.AddDays(-14), call.From);
    }

    [Fact]
    public void Repost_detection_needs_an_organisation_number_and_can_be_off()
    {
        RepostLookup always = (_, _, _, _, _) => new RepostMatch("900", T0);

        var noOrg = Decide(GothenburgProfile, Input(FactsFor("1", org: null)), always);
        Assert.True(noOrg.Kept);
        Assert.Contains("repost not checked", noOrg.Reason, StringComparison.Ordinal);

        Assert.True(Decide(GothenburgProfile with { Repost = new RepostRule { Enabled = false } }, Input(FactsFor("1")), always).Kept);
    }

    [Theory]
    [InlineData("Sjuksköterska, natt (Göteborg)", "sjuksköterska natt göteborg")]
    [InlineData("  SJUKSKÖTERSKA   natt  ", "sjuksköterska natt")]
    [InlineData("Lärare 1–3", "lärare 1 3")]
    public void Titles_compare_by_letters_and_digits_only(string headline, string key)
    {
        Assert.Equal(key, RuleEngine.HeadlineKey(headline));
    }

    [Theory]
    [InlineData("""{"schema":1,"places":{"municipalities":["nope"]},"worktime":["full"]}""", "place")]
    [InlineData("""{"schema":1,"places":{},"worktime":["full"]}""", "at least one place")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"worktime":[]}""", "Working hours")]
    [InlineData("""{"schema":2,"places":{"allSweden":true}}""", "schema")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"surprise":1}""", "expected fields")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"occupationFields":{"mode":"keepOnly","concepts":[{"id":"x y","label":"bad"}]}}""", "concept ID")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"repost":{"enabled":true,"days":0}}""", "1 to 365")]
    public void Profiles_that_cant_be_used_are_refused_with_a_reason(string json, string because)
    {
        Assert.False(WatchProfile.TryParse(json, Places, out _, out var error));
        Assert.Contains(because, error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void A_profile_survives_export_and_import_unchanged()
    {
        var profile = GothenburgProfile with
        {
            OccupationFields = new ConceptRule { Mode = ConceptMode.KeepOnly, Concepts = [new Concept(DataIt, "Data/IT")] },
            Title = new KeywordRule { Require = ["utvecklare"], Exclude = ["senior"] },
            ExcludeEmployers = ["Bemanning AB", "5560000000"],
            DropIfDrivingLicenceRequired = true,
        };
        Assert.True(WatchProfile.TryNormalize(profile, Places, out var normalized, out _));

        Assert.True(WatchProfile.TryParse(normalized.ToJson(), Places, out var again, out var error), error);
        Assert.Equal(normalized.ToJson(), again.ToJson());
    }
}
