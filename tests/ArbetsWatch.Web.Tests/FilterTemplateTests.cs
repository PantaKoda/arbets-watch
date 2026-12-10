using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using ArbetsWatch.Web.Pipeline;
using static ArbetsWatch.Web.Tests.PipelineHarness;

namespace ArbetsWatch.Web.Tests;

/// <summary>
/// The example filter templates the interface ships (ui/src/templates.json). Each is a rules file without places and
/// working hours; with those added it must pass the same checks as an imported rules file, and every occupation it
/// names must be a real concept with its real label in the taxonomy snapshot (ui/scripts/occupation-taxonomy.json).
/// </summary>
public sealed class FilterTemplateTests
{
    private static readonly string RepoRoot = FindRepoRoot();

    private static string FindRepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "ArbetsWatch.slnx")))
            {
                return dir.FullName;
            }
        }

        throw new InvalidOperationException("The repository root (ArbetsWatch.slnx) was not found.");
    }

    private static JsonObject ReadJson(params string[] path) =>
        JsonNode.Parse(File.ReadAllText(Path.Combine([RepoRoot, .. path])))!.AsObject();

    private static IReadOnlyList<JsonObject> Templates() =>
        [.. ReadJson("ui", "src", "templates.json")["templates"]!.AsArray().Select(t => t!.AsObject())];

    /// <summary>A template as the one search of a profile with all of Sweden and every working time, as the interface adds it.</summary>
    private static string AsProfile(JsonObject template)
    {
        var search = template["search"]!.DeepClone().AsObject();
        search["id"] = (string)template["id"]!;
        search["name"] = (string)template["name"]!;
        return new JsonObject
        {
            ["schema"] = WatchProfile.CurrentSchema,
            ["places"] = new JsonObject { ["allSweden"] = true },
            ["worktime"] = new JsonArray("full", "part", "none"),
            ["searches"] = new JsonArray(search),
        }.ToJsonString();
    }

    private static WatchProfile ParseProfile(JsonObject template)
    {
        Assert.True(WatchProfile.TryParse(AsProfile(template), Places, out var profile, out var error), $"{template["id"]}: {error}");
        return profile;
    }

    private static SearchRule Parse(JsonObject template) => Assert.Single(ParseProfile(template).Searches);

    [Fact]
    public void Every_template_is_one_search_that_passes_the_import_checks()
    {
        var templates = Templates();
        Assert.InRange(templates.Count, 14, 20);
        Assert.Equal(templates.Count, templates.Select(t => (string)t["id"]!).Distinct().Count());

        foreach (var template in templates)
        {
            var rules = template["search"]!.AsObject();
            Assert.Equal(["description", "occupationGroups", "title"], rules.Select(r => r.Key).Union(["occupationGroups", "title", "description"]).Order(StringComparer.Ordinal));
            Assert.False(string.IsNullOrWhiteSpace((string?)template["name"]));
            Assert.False(string.IsNullOrWhiteSpace((string?)template["keeps"]));
            Assert.False(string.IsNullOrWhiteSpace((string?)template["leavesOut"]));

            var profile = Parse(template);

            // Each narrows by occupation group first: the taxonomy is more reliable than words, and words then refine.
            Assert.Equal(ConceptMode.KeepOnly, profile.OccupationGroups.Mode);
            Assert.NotEmpty(profile.OccupationGroups.Concepts);

            // Parsing changed nothing: no duplicates or blanks for the import to drop silently.
            Assert.Equal(rules["occupationGroups"]!["concepts"]!.AsArray().Count, profile.OccupationGroups.Concepts.Count);
            Assert.Equal(rules["title"]?["require"]?.AsArray().Count ?? 0, profile.Title.Require.Count);
            Assert.Equal(rules["title"]?["exclude"]?.AsArray().Count ?? 0, profile.Title.Exclude.Count);
            Assert.Equal(rules["description"]?["require"]?.AsArray().Count ?? 0, profile.Description.Require.Count);
        }
    }

    [Fact]
    public void Every_occupation_in_every_template_is_a_real_concept_with_its_label()
    {
        var taxonomy = ReadJson("ui", "scripts", "occupation-taxonomy.json");
        var fields = taxonomy["fields"]!.AsArray().Select(f => f!.AsObject()).ToList();
        var known = fields
            .Select(f => ((string)f["id"]!, (string)f["label"]!))
            .Concat(fields.SelectMany(f => f["groups"]!.AsArray().Select(g => ((string)g!["id"]!, (string)g["label"]!))))
            .ToDictionary(c => c.Item1, c => c.Item2, StringComparer.Ordinal);
        Assert.Equal((int)taxonomy["taxonomyVersion"]!, (int)ReadJson("ui", "src", "templates.json")["taxonomyVersion"]!);

        foreach (var template in Templates())
        {
            var profile = Parse(template);
            foreach (var concept in new[] { profile.OccupationFields, profile.OccupationGroups }.SelectMany(r => r.Concepts))
            {
                Assert.True(known.TryGetValue(concept.Id, out var label), $"{template["id"]}: {concept.Id} is not in the taxonomy snapshot");
                Assert.Equal(label, concept.Label);
            }
        }
    }

    /// <summary>
    /// Opt-in, live: runs every template through the rule engine over the current JobSearch ads of the last 30 days in
    /// its occupation groups, for all of Sweden, and writes counts and sample titles to the file named by
    /// ARBETSWATCH_TEMPLATE_REPORT. Not part of the required checks: it needs the network and the answer changes daily.
    /// </summary>
    [Fact]
    public async Task Live_report_of_what_each_template_keeps()
    {
        var output = Environment.GetEnvironmentVariable("ARBETSWATCH_TEMPLATE_REPORT");
        Assert.SkipWhen(string.IsNullOrEmpty(output), "Set ARBETSWATCH_TEMPLATE_REPORT to a file path to run the live template check.");

        using var http = new HttpClient { BaseAddress = new Uri("https://jobsearch.api.jobtechdev.se/"), Timeout = TimeSpan.FromSeconds(60) };
        http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        var cache = new Dictionary<string, List<AdFacts>>(StringComparer.Ordinal);
        var report = new StringBuilder();
        var ct = TestContext.Current.CancellationToken;

        foreach (var template in Templates())
        {
            var profile = ParseProfile(template);
            var ads = new Dictionary<string, AdFacts>(StringComparer.Ordinal);
            var capped = false;
            foreach (var group in profile.Searches[0].OccupationGroups.Concepts)
            {
                if (!cache.TryGetValue(group.Id, out var list))
                {
                    (list, var hitCap) = await FetchGroupAsync(http, group.Id, ct);
                    cache[group.Id] = list;
                    capped |= hitCap;
                }

                foreach (var ad in list)
                {
                    ads[ad.Id] = ad;
                }
            }

            var decisions = ads.Values
                .Select(f => (Facts: f, Decision: RuleEngine.Evaluate(profile, new RuleInput { Id = f.Id, Headline = f.Headline ?? "", Employer = f.Employer, Facts = f, When = DateTimeOffset.UtcNow }, Places, reposts: null)))
                .ToList();
            var kept = decisions.Where(d => d.Decision.Kept).ToList();
            report.Append(CultureInfo.InvariantCulture, $"## {template["id"]}: kept {kept.Count} of {decisions.Count}{(capped ? " (a group hit the 2,100-ad search limit)" : "")}\n");
            foreach (var rule in decisions.Where(d => !d.Decision.Kept).GroupBy(d => d.Decision.Rule).OrderByDescending(g => g.Count()))
            {
                report.Append(CultureInfo.InvariantCulture, $"- dropped by {rule.Key}: {rule.Count()}\n");
            }

            report.Append("Kept, sample:\n");
            foreach (var d in kept.OrderBy(d => d.Facts.Id, StringComparer.Ordinal).Take(15))
            {
                report.Append(CultureInfo.InvariantCulture, $"  + {d.Facts.Headline} [{d.Facts.OccupationGroup?.Label}]\n");
            }

            report.Append("Dropped, sample:\n");
            foreach (var d in decisions.Where(d => !d.Decision.Kept).OrderBy(d => d.Facts.Id, StringComparer.Ordinal).Take(10))
            {
                report.Append(CultureInfo.InvariantCulture, $"  - {d.Facts.Headline} ({d.Decision.Reason})\n");
            }

            report.Append('\n');
        }

        await File.WriteAllTextAsync(output!, report.ToString(), ct);
    }

    private static async Task<(List<AdFacts> Ads, bool Capped)> FetchGroupAsync(HttpClient http, string groupId, CancellationToken ct)
    {
        var ads = new List<AdFacts>();
        var total = int.MaxValue;
        for (var offset = 0; offset < total && offset <= 2000; offset += 100)
        {
            await Task.Delay(400, ct);
            using var document = JsonDocument.Parse(await http.GetStringAsync(
                $"search?occupation-group={Uri.EscapeDataString(groupId)}&published-after=43200&limit=100&offset={offset}", ct));
            total = document.RootElement.GetProperty("total").GetProperty("value").GetInt32();
            foreach (var hit in document.RootElement.GetProperty("hits").EnumerateArray())
            {
                ads.Add(AdFactsParser.Parse(hit));
            }
        }

        return (ads, total > 2100);
    }
}
