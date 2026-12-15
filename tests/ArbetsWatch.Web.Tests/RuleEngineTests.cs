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

    private static RuleDecision Decide(WatchProfile profile, RuleInput input)
    {
        Assert.True(WatchProfile.TryNormalize(profile, Places, out var normalized, out var error), error);
        return RuleEngine.Evaluate(normalized, input, Places);
    }

    [Fact]
    public void A_kept_ad_says_its_place_and_working_hours()
    {
        var decision = Decide(GothenburgProfile, Input(FactsFor("1001")));

        Assert.True(decision.Kept);
        Assert.Equal("kept", decision.Rule);
        Assert.False(decision.Unsure);
        Assert.Contains("Göteborg", decision.Reason, StringComparison.Ordinal);
        Assert.Contains("Heltid", decision.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void Only_the_two_hard_api_filters_exist_and_apply_with_the_same_rules_as_the_list()
    {
        Assert.Equal(["places", "worktime"], RuleEngine.Rules.Select(r => r.Id));
        Assert.Equal("places", Decide(GothenburgProfile, Input(FactsFor("1"), municipality: Malmo)).Rule);
        Assert.Equal("worktime", Decide(GothenburgProfile, Input(FactsFor("1"), worktime: PartTime)).Rule);

        // Not specified is chosen in this profile, so an ad without working hours passes.
        Assert.True(Decide(GothenburgProfile, Input(FactsFor("1"), worktime: null)).Kept);

        // A whole län includes its municipalities.
        var region = GothenburgProfile with { Places = new PlaceChoice { Regions = [VastraGotaland] } };
        Assert.True(Decide(region, Input(FactsFor("1"), municipality: Molndal)).Kept);
    }

    /// <summary>What the help page (ui/src/Help.tsx, "When an ad leaves something out") tells the owner.</summary>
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
    }

    [Fact]
    public void Without_details_places_and_working_hours_still_decide_cleanly()
    {
        var kept = Decide(GothenburgProfile, Input(null));
        Assert.True(kept.Kept);
        Assert.False(kept.Unsure);
        Assert.Equal("places", Decide(GothenburgProfile, Input(null, municipality: Malmo)).Rule);
    }

    [Theory]
    [InlineData("Sjuksköterska, natt (Göteborg)", "sjuksköterska natt göteborg")]
    [InlineData("  SJUKSKÖTERSKA   natt  ", "sjuksköterska natt")]
    [InlineData("Lärare 1–3", "lärare 1 3")]
    public void Titles_compare_by_letters_and_digits_only(string headline, string key)
    {
        Assert.Equal(key, RuleEngine.HeadlineKey(headline));
    }

    [Fact]
    public void Older_saved_profiles_with_legacy_fields_still_parse_keeping_places_and_working_hours()
    {
        var legacyV1 = """
            {
              "schema": 1,
              "places": { "municipalities": ["PVZL_BQT_XtL"] },
              "worktime": ["full", "none"],
              "occupationFields": { "mode": "keepOnly", "concepts": [{ "id": "apaJ_2ja_LuF", "label": "Data/IT" }] },
              "title": { "require": ["utvecklare"], "exclude": ["senior"] },
              "excludeEmployers": ["Bemanning AB"],
              "dropIfDrivingLicenceRequired": true,
              "repost": { "enabled": true, "days": 30 }
            }
            """;
        var legacyV2 = """
            {
              "schema": 2,
              "places": { "allSweden": true },
              "worktime": ["part"],
              "excludeEmployers": ["Bemanning AB"],
              "dropIfExperienceRequired": true,
              "employmentTypes": { "mode": "off", "concepts": [] },
              "durations": { "mode": "off", "concepts": [] },
              "repost": { "enabled": false, "days": 14 },
              "searches": [{ "id": "dev", "name": "Developer" }]
            }
            """;

        Assert.True(WatchProfile.TryParse(legacyV1, Places, out var p1, out var e1), e1);
        Assert.Equal(2, p1.Schema);
        Assert.Equal([Goteborg], p1.Places.Municipalities);
        Assert.Equal(["full", "none"], p1.Worktime);
        Assert.DoesNotContain("searches", p1.ToJson(), StringComparison.Ordinal);

        Assert.True(WatchProfile.TryParse(legacyV2, Places, out var p2, out var e2), e2);
        Assert.True(p2.Places.AllSweden);
        Assert.Equal(["part"], p2.Worktime);
    }

    [Theory]
    [InlineData("""{"schema":1,"places":{"municipalities":["nope"]},"worktime":["full"]}""", "place")]
    [InlineData("""{"schema":1,"places":{},"worktime":["full"]}""", "at least one place")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"worktime":[]}""", "Working hours")]
    [InlineData("""{"schema":3,"places":{"allSweden":true}}""", "schema")]
    [InlineData("""{"schema":1,"places":{"allSweden":true},"surprise":1}""", "expected fields")]
    public void Profiles_that_cant_be_used_are_refused_with_a_reason(string json, string because)
    {
        Assert.False(WatchProfile.TryParse(json, Places, out _, out var error));
        Assert.Contains(because, error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void A_profile_survives_export_and_import_unchanged()
    {
        Assert.True(WatchProfile.TryNormalize(GothenburgProfile, Places, out var normalized, out _));

        Assert.True(WatchProfile.TryParse(normalized.ToJson(), Places, out var again, out var error), error);
        Assert.Equal(normalized.ToJson(), again.ToJson());
    }
}
