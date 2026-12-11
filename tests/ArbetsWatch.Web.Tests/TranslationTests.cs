using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ArbetsWatch.Core.Translation;
using ArbetsWatch.Web.Hosting;
using ArbetsWatch.Web.Pipeline;
using Microsoft.Extensions.Logging.Abstractions;

namespace ArbetsWatch.Web.Tests;

/// <summary>English for the pipeline (docs/pipeline.md, "English"), with a fake DeepL: no test reaches DeepL.</summary>
[Collection(WebCollection.Name)]
public sealed class TranslationTests
{
    private const string Description = "Om jobbet\n\n- Truckkort krävs\n  2. Du har erfarenhet av lager \n   \nVälkommen med din ansökan!";

    private const string EnglishDescription =
        "About the job\n\nWe are looking for a developer who will join our team. You will work with the product and have experience of C#.";

    private static readonly Dictionary<string, string> PrivateEnvironment = new()
    {
        [HostingOptions.ModeVariable] = "private",
        [HostingOptions.ListenVariable] = "127.0.0.1",
        [HostingOptions.HostsVariable] = "arbetswatch.example-tailnet.ts.net",
        ["ARBETSWATCH_TOKEN_TRIAGE"] = "triage-token-0123456789abcdefghijklmnop",
        ["ARBETSWATCH_TOKEN_DOCUMENTS"] = "documents-token-0123456789abcdefghijklm",
        ["ARBETSWATCH_TOKEN_BACKUP"] = "backup-token-0123456789abcdefghijklmnopq",
        [HostingOptions.DatabaseVariable] = "Host=db.internal;Database=postgres;Username=arbetswatch_app;Password=not-a-real-password",
    };

    [Fact]
    public async Task An_opened_ad_reads_in_english_line_by_line_and_no_text_is_sent_twice()
    {
        await using var web = await SeededAsync(WebFixture.DeepLKey, ("7100", "Lagerarbetare", Description), ("7101", "Truckförare", "Välkommen med din ansökan!\nKörkort B"));

        var answer = await TranslateAsync(web, "7100");
        Assert.Equal("translated", answer.GetProperty("status").GetString());

        // Each line on its own, so paragraphs, list markers and indents come back as they were.
        Assert.Equal("en:Om jobbet\n\n- en:Truckkort krävs\n  2. en:Du har erfarenhet av lager \n   \nen:Välkommen med din ansökan!",
            answer.GetProperty("text").GetString());
        Assert.Equal("en:Lagerarbetare", answer.GetProperty("headline").GetString());
        Assert.Equal(["Om jobbet", "Truckkort krävs", "Du har erfarenhet av lager", "Välkommen med din ansökan!", "Lagerarbetare"], web.Translator.Sent);

        // Opening it again, and listing it, sends nothing: every text is cached.
        var sent = web.Translator.Sent.Count;
        Assert.Equal(answer.GetProperty("text").GetString(), (await TranslateAsync(web, "7100")).GetProperty("text").GetString());
        var list = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review");
        var row = list.GetProperty("items").EnumerateArray().Single(i => i.GetProperty("id").GetString() == "7100");
        Assert.Equal("en:Lagerarbetare", row.GetProperty("headlineEnglish").GetString());
        Assert.Equal("Lagerarbetare", row.GetProperty("headline").GetString());

        // The list translated the other title in its batch; the other ad then sends only its one new line.
        Assert.Equal(["Truckförare"], web.Translator.Sent.Skip(sent));
        sent = web.Translator.Sent.Count;
        Assert.Equal("en:Välkommen med din ansökan!\nen:Körkort B", (await TranslateAsync(web, "7101")).GetProperty("text").GetString());
        Assert.Equal(["Körkort B"], web.Translator.Sent.Skip(sent));

        // The ad itself and the worker's view keep the Swedish: translations are extra.
        var detail = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates/7100");
        Assert.Equal(Description, detail.GetProperty("description").GetString());
        Assert.Equal("en:Lagerarbetare", detail.GetProperty("item").GetProperty("headlineEnglish").GetString());
    }

    [Fact]
    public async Task An_edited_text_is_translated_again_and_english_text_is_never_sent()
    {
        using var database = new TestDatabase();
        using var store = database.Open();
        var deepL = new StubTranslator();
        var english = new AdTranslator(deepL, () => WebFixture.DeepLKey, store, TimeProvider.System, NullLogger.Instance);

        Assert.Equal("en:Vi söker en säljare.\nen:Heltid.", (await english.DescriptionAsync("Vi söker en säljare.\nHeltid.", default)).Text);

        // One line edited: only that line goes; the unchanged one is read from the cache.
        var edited = await english.DescriptionAsync("Vi söker två säljare.\nHeltid.", default);
        Assert.Equal("en:Vi söker två säljare.\nen:Heltid.", edited.Text);
        Assert.Equal(["Vi söker en säljare.", "Heltid.", "Vi söker två säljare."], deepL.Sent);

        // Already English: shown as it is, nothing sent.
        var plain = await english.DescriptionAsync(EnglishDescription, default);
        Assert.Equal((TextStatus.English, null), (plain.Status, plain.Text));
        Assert.Equal(3, deepL.Sent.Count);

        // English titles are left alone too; Swedish ones go in one batch, once.
        var titles = await english.TitlesAsync(["Senior developer for our team, join us", "Lagerarbetare", "Lagerarbetare ", "Undersköterska"], TimeSpan.FromSeconds(5), default);
        Assert.Equal(["Lagerarbetare", "Undersköterska"], titles.Keys.Order());
        Assert.Equal(["Lagerarbetare", "Undersköterska"], deepL.Sent.Skip(3).Order());

        // Nothing at all without text.
        Assert.Equal(TextStatus.NoText, (await english.DescriptionAsync("  ", default)).Status);
    }

    [Theory]
    [InlineData(TranslationStatus.QuotaExceeded, "quota", "quota")]
    [InlineData(TranslationStatus.Failed, "failed", "paused")]
    [InlineData(TranslationStatus.RateLimited, "failed", "paused")]
    [InlineData(TranslationStatus.InvalidKey, "failed", "invalid")]
    public async Task When_deepl_says_no_the_swedish_shows_with_the_reason(TranslationStatus deepL, string status, string health)
    {
        await using var web = await SeededAsync(WebFixture.DeepLKey, ("7200", "Lagerarbetare", Description));
        web.Translator.Status = deepL;

        var answer = await TranslateAsync(web, "7200");
        Assert.Equal(status, answer.GetProperty("status").GetString());
        Assert.False(answer.TryGetProperty("text", out _));
        Assert.Equal(health, (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).GetProperty("translation").GetProperty("health").GetString());

        // The ad still reads, in Swedish; and until the pause ends nothing more is sent.
        var sent = web.Translator.Sent.Count;
        Assert.Equal(Description, (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates/7200")).GetProperty("description").GetString());
        Assert.Equal(status, (await TranslateAsync(web, "7200")).GetProperty("status").GetString());
        Assert.Equal(sent, web.Translator.Sent.Count);
    }

    [Fact]
    public async Task The_setting_has_three_modes_and_shows_this_months_usage()
    {
        await using var web = await SeededAsync(WebFixture.DeepLKey, ("7300", "Lagerarbetare", Description));
        web.Translator.Usage = new UsageResult(TranslationStatus.Ok, 123_456, 500_000);

        var setting = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/translation");
        Assert.True(setting.GetProperty("available").GetBoolean());
        Assert.Equal("all", setting.GetProperty("mode").GetString());
        Assert.Equal((123_456, 500_000), (setting.GetProperty("usage").GetProperty("used").GetInt64(), setting.GetProperty("usage").GetProperty("limit").GetInt64()));
        Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.PostAsJsonAsync("/api/pipeline/translation", new { mode = "everything" })).StatusCode);

        // Off: nothing is sent, for lists or for an opened ad.
        Assert.Equal("off", await SetModeAsync(web, "off"));
        Assert.False(ReviewRow(await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review"), "7300").TryGetProperty("headlineEnglish", out _));
        var off = await TranslateAsync(web, "7300");
        Assert.Equal(("off", false), (off.GetProperty("status").GetString(), off.TryGetProperty("headline", out _)));
        Assert.Empty(web.Translator.Sent);

        // Titles only: the title, not the description.
        Assert.Equal("titles", await SetModeAsync(web, "titles"));
        Assert.Equal("en:Lagerarbetare", ReviewRow(await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review"), "7300").GetProperty("headlineEnglish").GetString());
        var titles = await TranslateAsync(web, "7300");
        Assert.Equal(("off", "en:Lagerarbetare"), (titles.GetProperty("status").GetString(), titles.GetProperty("headline").GetString()));
        Assert.Equal(["Lagerarbetare"], web.Translator.Sent);

        // Titles and descriptions.
        Assert.Equal("all", await SetModeAsync(web, "all"));
        Assert.Equal("translated", (await TranslateAsync(web, "7300")).GetProperty("status").GetString());
        Assert.Equal("all", (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).GetProperty("translation").GetProperty("mode").GetString());
    }

    [Fact]
    public async Task Without_a_key_nothing_is_translated_and_the_setting_says_so()
    {
        await using var web = await SeededAsync(key: null, ("7400", "Lagerarbetare", Description));

        var setting = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/translation");
        Assert.False(setting.GetProperty("available").GetBoolean());
        Assert.False(setting.TryGetProperty("usage", out _));
        Assert.Equal("none", setting.GetProperty("health").GetString());
        Assert.Equal("unavailable", (await TranslateAsync(web, "7400")).GetProperty("status").GetString());
        Assert.False(ReviewRow(await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review"), "7400").TryGetProperty("headlineEnglish", out _));
        Assert.False((await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).GetProperty("translation").GetProperty("available").GetBoolean());
        Assert.Empty(web.Translator.Sent);
        Assert.Empty(web.Translator.KeysUsed);
    }

    [Theory]
    [InlineData(TranslationStatus.Ok)]
    [InlineData(TranslationStatus.QuotaExceeded)]
    [InlineData(TranslationStatus.InvalidKey)]
    [InlineData(TranslationStatus.Failed)]
    public async Task The_key_never_appears_in_an_answer_or_a_log(TranslationStatus deepL)
    {
        await using var web = await SeededAsync(WebFixture.DeepLKey, ("7500", "Lagerarbetare", Description));
        web.Translator.Status = deepL;
        web.Translator.Usage = new UsageResult(deepL, 10, 500_000);

        var answers = new List<string>
        {
            await (await web.Http.PostAsJsonAsync("/api/pipeline/candidates/7500/translate", new { })).Content.ReadAsStringAsync(),
            await web.Http.GetStringAsync("/api/pipeline/translation"),
            await (await web.Http.PostAsJsonAsync("/api/pipeline/translation", new { mode = "titles" })).Content.ReadAsStringAsync(),
            await web.Http.GetStringAsync("/api/pipeline/status"),
            await web.Http.GetStringAsync("/api/pipeline/candidates?tab=review"),
            await web.Http.GetStringAsync("/api/pipeline/candidates/7500"),
        };

        var everything = string.Join("\n", answers.Concat(web.Logs));
        Assert.DoesNotContain(WebFixture.DeepLKey, everything, StringComparison.Ordinal);
        Assert.DoesNotContain("00000000-0000", everything, StringComparison.Ordinal);
        Assert.Equal(WebFixture.DeepLKey, Assert.Single(web.Translator.KeysUsed.Distinct()));
    }

    [Theory]
    [InlineData("We are looking for a nurse who will join our team at the clinic.", true)]
    [InlineData("Vi söker en sjuksköterska till vår klinik. Du har erfarenhet av vård.", false)]
    [InlineData("Vi söker en developer med erfarenhet av the cloud. Du ska arbeta med oss och våra kunder.", false)]
    [InlineData("Lagerarbetare", false)]
    public void Text_that_reads_as_english_is_recognised(string text, bool english) =>
        Assert.Equal(english, AdTranslator.LooksEnglish(text));

    private static async Task<string?> SetModeAsync(WebFixture web, string mode)
    {
        var answer = await web.Http.PostAsJsonAsync("/api/pipeline/translation", new { mode });
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("mode").GetString();
    }

    private static JsonElement ReviewRow(JsonElement list, string id) =>
        list.GetProperty("items").EnumerateArray().Single(i => i.GetProperty("id").GetString() == id);

    private static async Task<JsonElement> TranslateAsync(WebFixture web, string id)
    {
        var answer = await web.Http.PostAsJsonAsync($"/api/pipeline/candidates/{id}/translate", new { });
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        return await answer.Content.ReadFromJsonAsync<JsonElement>();
    }

    /// <summary>A private server whose mirror holds these Göteborg ads, saved filters that keep them, and their texts read.</summary>
    private static async Task<WebFixture> SeededAsync(string? key, params (string Id, string Headline, string Description)[] ads)
    {
        Assert.True(HostingOptions.TryRead(n => PrivateEnvironment.GetValueOrDefault(n), out var hosting, out var error), error);
        var web = await WebFixture.StartAsync(snapshot: [.. ads.Select(a => WebFixture.Ad(a.Id, a.Headline))], key: key, hosting: hosting);
        foreach (var (id, headline, description) in ads)
        {
            web.Facts.Known[id] = PipelineHarness.FactsFor(id, headline: headline, description: description);
        }

        var profile = new { schema = 2, places = new { municipalities = new[] { WebFixture.Goteborg } }, worktime = new[] { "full" } };
        var saved = await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 0, bringInDays = 7 });
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        for (var i = 0; i < 20 && (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).GetProperty("states").TryGetProperty("pending", out var p) && p.GetInt32() > 0; i++)
        {
            await web.Pipeline!.FetchDetailsAsync();
        }

        // Read from the store, not the API: seeding asks for no English.
        foreach (var (id, _, _) in ads)
        {
            Assert.Equal(States.New, (await web.PipelineStore!.GetAsync(id))?.State);
        }

        Assert.Empty(web.Translator.Sent);
        return web;
    }
}
