using System.Globalization;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using ArbetsWatch.Web.Hosting;
using ArbetsWatch.Web.Pipeline;

namespace ArbetsWatch.Web.Tests;

[Collection(WebCollection.Name)]
public sealed class HostingTests
{
    private const string Triage = "triage-token-0123456789abcdefghijklmnop";
    private const string Documents = "documents-token-0123456789abcdefghijklm";
    private const string Backup = "backup-token-0123456789abcdefghijklmnopq";

    private static readonly Dictionary<string, string> PrivateEnvironment = new()
    {
        [HostingOptions.ModeVariable] = "private",
        [HostingOptions.ListenVariable] = "127.0.0.1",
        [HostingOptions.HostsVariable] = "arbetswatch.example-tailnet.ts.net",
        ["ARBETSWATCH_TOKEN_TRIAGE"] = Triage,
        ["ARBETSWATCH_TOKEN_DOCUMENTS"] = Documents,
        ["ARBETSWATCH_TOKEN_BACKUP"] = Backup,

        // Read and checked here only; the fixture connects each test to its own schema (TestDatabase).
        [HostingOptions.DatabaseVariable] = "Host=db.internal;Database=postgres;Username=arbetswatch_app;Password=not-a-real-password",
    };

    /// <summary>Every worker route, with the scope it needs and a body that is valid for it.</summary>
    public static TheoryData<string, string, WorkerScope, string?> WorkerRoutes => new()
    {
        { "POST", "/api/worker/triage/claim", WorkerScope.Triage, """{"claimId":"claim-12345678","max":5}""" },
        { "POST", "/api/worker/triage/ratings", WorkerScope.Triage, """{"ratings":[{"id":"999","verdict":"no","score":10,"reason":"r","gaps":[],"model":"m","preferenceVersion":0}]}""" },
        { "POST", "/api/worker/documents/claim", WorkerScope.Documents, """{"claimId":"claim-12345678","max":1}""" },
        { "POST", "/api/worker/documents/status", WorkerScope.Documents, """{"id":"999","status":"failed","note":"n"}""" },
        { "GET", "/api/worker/backup/status", WorkerScope.Backup, null },
        { "GET", "/api/worker/backup/export", WorkerScope.Backup, null },
    };

    /// <summary>Every state-changing browser route, with a body that is valid for it.</summary>
    public static TheoryData<string, string> BrowserWrites => new()
    {
        { "/api/pipeline/candidates/100/action", """{"action":"skip"}""" },
        { "/api/pipeline/prepare", """{"id":"100"}""" },
        { "/api/pipeline/profile", """{"profile":{"schema":1,"places":{"allSweden":true}},"baseVersion":0}""" },
        { "/api/pipeline/profile/preview", """{"profile":{"schema":1,"places":{"allSweden":true}},"days":7}""" },
        { "/api/pipeline/profile/rerun", """{"days":7}""" },
        { "/api/pipeline/storage/clear", """{"includeUnexported":false}""" },
        { "/api/pipeline/storage/retention", """{"droppedDays":30,"unpublishedDays":30}""" },
        { "/api/pipeline/storage/clear-logs", "{}" },
        { "/api/pipeline/export-ticket", "{}" },
        { "/api/pipeline/translation", """{"mode":"titles"}""" },
        { "/api/pipeline/candidates/100/translate", "{}" },
    };

    private static HostingOptions Read(Dictionary<string, string> environment)
    {
        Assert.True(HostingOptions.TryRead(n => environment.GetValueOrDefault(n), out var options, out var error), error);
        return options;
    }

    private static Task<WebFixture> PrivateAsync() => WebFixture.StartAsync(hosting: Read(PrivateEnvironment));

    private static HttpRequestMessage Request(string method, string path, string? body, string? token = null)
    {
        var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (body is not null)
        {
            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        }

        if (token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        return request;
    }

    private static string TokenFor(WorkerScope scope) => scope switch
    {
        WorkerScope.Triage => Triage,
        WorkerScope.Documents => Documents,
        _ => Backup,
    };

    // ---- Settings ---------------------------------------------------------------------------------------

    [Fact]
    public void With_nothing_set_the_server_stays_on_loopback_without_the_pipeline()
    {
        var options = Read([]);

        Assert.Equal(HostingMode.Loopback, options.Mode);
        Assert.Equal(IPAddress.Loopback, options.ListenAddress);
        Assert.False(options.PipelineEnabled);
        Assert.Equal(["localhost", "127.0.0.1"], options.AllowedHosts);
        Assert.True(options.AcceptsBoundAddress("http://127.0.0.1:5317"));
        Assert.False(options.AcceptsBoundAddress("http://0.0.0.0:5317"));
        Assert.False(options.AcceptsBoundAddress("http://100.64.0.1:5317"));
    }

    [Theory]
    [InlineData(HostingOptions.ModeVariable, "public", "loopback")]
    [InlineData(HostingOptions.ListenVariable, null, HostingOptions.ListenVariable)]
    [InlineData(HostingOptions.ListenVariable, "tailnet", HostingOptions.ListenVariable)]
    [InlineData(HostingOptions.HostsVariable, null, HostingOptions.HostsVariable)]
    [InlineData(HostingOptions.HostsVariable, "evil.example/path", HostingOptions.HostsVariable)]
    [InlineData("ARBETSWATCH_TOKEN_BACKUP", null, "ARBETSWATCH_TOKEN_BACKUP")]
    [InlineData("ARBETSWATCH_TOKEN_BACKUP", "short", "ARBETSWATCH_TOKEN_BACKUP")]
    [InlineData("ARBETSWATCH_TOKEN_BACKUP", Triage, "different")]
    [InlineData(HostingOptions.PortVariable, "80", HostingOptions.PortVariable)]
    [InlineData(HostingOptions.PipelineVariable, "yes", HostingOptions.PipelineVariable)]
    [InlineData(HostingOptions.DatabaseVariable, null, HostingOptions.DatabaseVariable)]
    [InlineData(HostingOptions.SchemaVariable, "Public; DROP", HostingOptions.SchemaVariable)]
    public void Private_mode_refuses_to_start_on_incomplete_or_doubtful_settings(string variable, string? value, string mentioned)
    {
        var environment = new Dictionary<string, string>(PrivateEnvironment);
        if (value is null)
        {
            environment.Remove(variable);
        }
        else
        {
            environment[variable] = value;
        }

        Assert.False(HostingOptions.TryRead(n => environment.GetValueOrDefault(n), out _, out var error));
        Assert.Contains(mentioned, error, StringComparison.Ordinal);
    }

    [Fact]
    public void A_bad_database_setting_is_refused_without_repeating_it()
    {
        var environment = new Dictionary<string, string>(PrivateEnvironment)
        {
            [HostingOptions.DatabaseVariable] = "Host=db;Password=s3cret-value;Unknown Setting=1",
        };

        Assert.False(HostingOptions.TryRead(n => environment.GetValueOrDefault(n), out _, out var error));
        Assert.Contains(HostingOptions.DatabaseVariable, error, StringComparison.Ordinal);
        Assert.DoesNotContain("s3cret", error, StringComparison.Ordinal);

        // The pipeline on loopback needs the database just the same; there is no other store.
        Assert.False(HostingOptions.TryRead(n => n == HostingOptions.PipelineVariable ? "1" : null, out _, out error));
        Assert.Contains(HostingOptions.DatabaseVariable, error, StringComparison.Ordinal);
    }

    [Fact]
    public void Private_mode_listens_only_where_it_was_told_and_always_has_the_pipeline()
    {
        var options = Read(PrivateEnvironment);

        Assert.Equal(HostingMode.Private, options.Mode);
        Assert.True(options.PipelineEnabled);
        Assert.Contains("arbetswatch.example-tailnet.ts.net", options.AllowedHosts);
        Assert.True(options.AcceptsBoundAddress("http://127.0.0.1:5317"));
        Assert.False(options.AcceptsBoundAddress("http://[::1]:5317"));
    }

    [Fact]
    public async Task A_private_host_without_its_tokens_is_never_built()
    {
        var unsafeOptions = Read(PrivateEnvironment) with { Tokens = new Dictionary<WorkerScope, string>() };

        var thrown = await Assert.ThrowsAsync<InvalidOperationException>(() => WebFixture.StartAsync(hosting: unsafeOptions));
        Assert.Contains("token", thrown.Message, StringComparison.Ordinal);
    }

    // ---- Default mode -----------------------------------------------------------------------------------

    [Fact]
    public async Task By_default_there_is_no_pipeline_and_no_write_route_at_all()
    {
        await using var web = await WebFixture.StartAsync();

        Assert.Equal(HttpStatusCode.NotFound, (await web.Http.GetAsync("/api/pipeline/status")).StatusCode);
        foreach (var path in new[] { "/api/pipeline/profile", "/api/worker/triage/claim", "/api/pipeline/export-ticket" })
        {
            var response = await web.Http.SendAsync(Request("POST", path, "{}", Triage));
            Assert.Equal(HttpStatusCode.MethodNotAllowed, response.StatusCode);
        }

        var status = await web.Http.GetFromJsonAsync<JsonElement>("/api/status");
        Assert.False(status.GetProperty("pipeline").GetBoolean());
    }

    [Fact]
    public async Task The_health_check_answers_without_headers_and_says_nothing_else()
    {
        await using var web = await PrivateAsync();
        using var bare = new HttpClient { BaseAddress = web.BaseAddress };

        var response = await bare.GetAsync("/healthz");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("ok", await response.Content.ReadAsStringAsync());
    }

    // ---- Private mode: hosts, origins, tokens -----------------------------------------------------------

    [Fact]
    public async Task Only_the_configured_host_names_are_answered()
    {
        await using var web = await PrivateAsync();

        var allowed = new HttpRequestMessage(HttpMethod.Get, "/healthz");
        allowed.Headers.Host = "arbetswatch.example-tailnet.ts.net";
        Assert.Equal(HttpStatusCode.OK, (await web.Http.SendAsync(allowed)).StatusCode);

        var other = new HttpRequestMessage(HttpMethod.Get, "/healthz");
        other.Headers.Host = "attacker.example";
        Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.SendAsync(other)).StatusCode);
    }

    [Fact]
    public async Task The_interface_s_addresses_keep_the_host_check_and_take_no_writes_in_private_mode()
    {
        await using var web = await PrivateAsync();

        var allowed = new HttpRequestMessage(HttpMethod.Get, "/app/filters/places");
        allowed.Headers.Host = "arbetswatch.example-tailnet.ts.net";
        var page = await web.Http.SendAsync(allowed);
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Equal(WebFixture.AppPage, await page.Content.ReadAsStringAsync());

        var other = new HttpRequestMessage(HttpMethod.Get, "/app/filters/places");
        other.Headers.Host = "attacker.example";
        var refused = await web.Http.SendAsync(other);
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.NotEqual(WebFixture.AppPage, await refused.Content.ReadAsStringAsync());

        var write = new HttpRequestMessage(HttpMethod.Post, "/app/review") { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
        write.Headers.Host = "arbetswatch.example-tailnet.ts.net";
        Assert.Equal(HttpStatusCode.MethodNotAllowed, (await web.Http.SendAsync(write)).StatusCode);
    }

    [Theory]
    [MemberData(nameof(WorkerRoutes))]
    public async Task Every_worker_route_needs_a_token_of_its_own_scope(string method, string path, WorkerScope scope, string? body)
    {
        await using var web = await PrivateAsync();

        var none = await web.Http.SendAsync(Request(method, path, body));
        Assert.Equal(HttpStatusCode.Unauthorized, none.StatusCode);
        Assert.Equal("Bearer", none.Headers.WwwAuthenticate.Single().Scheme);

        var wrongToken = await web.Http.SendAsync(Request(method, path, body, Triage + "x"));
        Assert.Equal(HttpStatusCode.Unauthorized, wrongToken.StatusCode);

        foreach (var other in Enum.GetValues<WorkerScope>().Where(s => s != scope))
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await web.Http.SendAsync(Request(method, path, body, TokenFor(other)))).StatusCode);
        }

        var basic = Request(method, path, body);
        basic.Headers.Authorization = new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.ASCII.GetBytes("x:" + TokenFor(scope))));
        Assert.Equal(HttpStatusCode.Unauthorized, (await web.Http.SendAsync(basic)).StatusCode);

        var right = await web.Http.SendAsync(Request(method, path, body, TokenFor(scope)));
        Assert.True(right.StatusCode is HttpStatusCode.OK or HttpStatusCode.NotFound, $"{path}: {right.StatusCode}");

        // A browser page elsewhere can't use a token it somehow holds.
        var crossSite = Request(method, path, body, TokenFor(scope));
        crossSite.Headers.Add("Sec-Fetch-Site", "cross-site");
        Assert.Equal(HttpStatusCode.Forbidden, (await web.Http.SendAsync(crossSite)).StatusCode);
    }

    [Theory]
    [MemberData(nameof(BrowserWrites))]
    public async Task Every_browser_write_is_refused_from_another_site_or_without_the_page_header(string path, string body)
    {
        await using var web = await PrivateAsync();
        using var bare = new HttpClient { BaseAddress = web.BaseAddress };

        foreach (var site in new[] { "cross-site", "same-site" })
        {
            var request = Request("POST", path, body);
            request.Headers.Add("Sec-Fetch-Site", site);
            Assert.Equal(HttpStatusCode.Forbidden, (await web.Http.SendAsync(request)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.Forbidden, (await bare.SendAsync(Request("POST", path, body))).StatusCode);

        // A form post (no preflight) is refused for its content type even with the header.
        var form = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent(body, Encoding.UTF8, "text/plain") };
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await web.Http.SendAsync(form)).StatusCode);

        var tooBig = Request("POST", path, "{\"x\":\"" + new string('a', 70_000) + "\"}");
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await web.Http.SendAsync(tooBig)).StatusCode);

        var sameOrigin = Request("POST", path, body);
        sameOrigin.Headers.Add("Sec-Fetch-Site", "same-origin");
        var answer = await web.Http.SendAsync(sameOrigin);
        Assert.True((int)answer.StatusCode < 500 && answer.StatusCode is not (HttpStatusCode.Forbidden or HttpStatusCode.MethodNotAllowed), $"{path}: {answer.StatusCode}");
    }

    [Theory]
    [InlineData("PUT", "/api/pipeline/profile")]
    [InlineData("DELETE", "/api/pipeline/candidates/100")]
    [InlineData("POST", "/api/pipeline/somewhere-else")]
    [InlineData("POST", "/api/ads")]
    [InlineData("POST", "/api/worker/triage/everything")]
    public async Task Anything_not_on_the_list_of_writes_is_refused_before_routing(string method, string path)
    {
        await using var web = await PrivateAsync();

        var response = await web.Http.SendAsync(Request(method, path, "{}", Triage));

        Assert.Equal(HttpStatusCode.MethodNotAllowed, response.StatusCode);
    }

    [Fact]
    public async Task Worker_input_is_validated_and_capped()
    {
        await using var web = await PrivateAsync();

        async Task<HttpStatusCode> Post(string path, string body, string token) => (await web.Http.SendAsync(Request("POST", path, body, token))).StatusCode;

        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/claim", """{"claimId":"x","max":5}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/claim", """{"claimId":"claim-12345678","max":500}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"maybe","score":10,"reason":"r","gaps":[],"model":"m","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            "{\"ratings\":[{\"id\":\"1\",\"verdict\":\"no\",\"reason\":\"" + new string('a', 201) + "\",\"gaps\":[]}]}", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":10,"reason":"r","gaps":["a","b","c","d"],"model":"m","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":10,"reason":"bell\u0007","gaps":[],"model":"m","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","reason":"r","gaps":[],"model":"m","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":101,"reason":"r","gaps":[],"model":"m","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":10,"reason":"r","gaps":[],"preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":10,"reason":"r","gaps":[],"model":"<script>","preferenceVersion":0}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/triage/ratings",
            """{"ratings":[{"id":"1","verdict":"no","score":10,"reason":"r","gaps":[],"model":"m"}]}""", Triage));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/documents/status",
            """{"id":"1","status":"ready","folder":"../../etc"}""", Documents));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/documents/status",
            """{"id":"1","status":"ready"}""", Documents));
        Assert.Equal(HttpStatusCode.BadRequest, await Post("/api/worker/documents/status",
            """{"id":"1","status":"sent","folder":"x"}""", Documents));
    }

    // ---- The whole loop over HTTP -----------------------------------------------------------------------

    [Fact]
    public async Task An_ad_goes_from_new_through_rating_and_papers_to_applied_over_the_api()
    {
        await using var web = await PrivateAsync();
        var pipeline = web.Pipeline!;

        // Rules from the browser; ads in the cache before that are the baseline.
        var save = await web.Http.PostAsJsonAsync("/api/pipeline/profile", new
        {
            profile = new { schema = 1, places = new { municipalities = new[] { WebFixture.Goteborg } }, worktime = new[] { "full" } },
            baseVersion = 0,
        });
        Assert.Equal(HttpStatusCode.OK, save.StatusCode);
        await Task.Delay(5);
        var arrived = WebFixture.Ad("5000", "Utvecklare") with { ChangedUtc = DateTimeOffset.UtcNow };
        await web.Store.CommitBatchAsync([arrived], Core.Filtering.AdFilter.Default, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        web.Facts.Known["5000"] = PipelineHarness.FactsFor("5000", headline: "Utvecklare");
        await pipeline.FeedAsync();
        await pipeline.FetchDetailsAsync();
        Assert.Null(await web.PipelineStore!.GetAsync("100"));

        var review = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review");
        Assert.Equal("5000", review.GetProperty("items")[0].GetProperty("id").GetString());

        // The triage worker claims and rates it.
        var claim = await web.Http.SendAsync(Request("POST", "/api/worker/triage/claim", """{"claimId":"claim-12345678","max":5}""", Triage));
        var claimed = await claim.Content.ReadFromJsonAsync<JsonElement>();
        var ad = claimed.GetProperty("items")[0];
        Assert.Equal("5000", ad.GetProperty("id").GetString());
        Assert.Equal("Vi söker en utvecklare med C#.", ad.GetProperty("description").GetString());
        Assert.Equal("Data/IT", ad.GetProperty("occupationField").GetProperty("label").GetString());

        var rate = await web.Http.SendAsync(Request("POST", "/api/worker/triage/ratings",
            """{"ratings":[{"id":"5000","verdict":"strong","score":88,"reason":"C# and Göteborg","gaps":["No Azure"],"model":"local-llm","preferenceVersion":0}]}""", Triage));
        Assert.Equal("applied", (await rate.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("result").GetString());

        // The owner approves from the phone; the documents worker writes papers.
        var prepare = await web.Http.PostAsJsonAsync("/api/pipeline/candidates/5000/action", new { action = "prepare" });
        Assert.Equal("approved", (await prepare.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("item").GetProperty("state").GetString());

        var docs = await web.Http.SendAsync(Request("POST", "/api/worker/documents/claim", """{"claimId":"docs-12345678","max":1}""", Documents));
        var docAd = (await docs.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items")[0];
        Assert.Equal("strong", docAd.GetProperty("rating").GetProperty("verdict").GetString());
        var ready = await web.Http.SendAsync(Request("POST", "/api/worker/documents/status",
            """{"id":"5000","status":"ready","folder":"2026-12-10 Testföretaget (5000)"}""", Documents));
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);

        var applied = await web.Http.PostAsJsonAsync("/api/pipeline/candidates/5000/action", new { action = "applied" });
        Assert.Equal("applied", (await applied.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("item").GetProperty("state").GetString());

        var status = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status");
        Assert.Equal(1, status.GetProperty("tabs").GetProperty("applied").GetInt32());
        Assert.NotEqual(JsonValueKind.Null, status.GetProperty("workers").GetProperty("documents").ValueKind);
    }

    [Fact]
    public async Task Searches_reach_the_lists_and_the_worker_and_old_rule_files_still_save()
    {
        await using var web = await PrivateAsync();
        var pipeline = web.Pipeline!;

        // A script that still posts a schema 1 file is accepted; the rules come back in today's form, as one search.
        var old = await web.Http.PostAsJsonAsync("/api/pipeline/profile", new
        {
            profile = new { schema = 1, places = new { municipalities = new[] { WebFixture.Goteborg } }, worktime = new[] { "full" }, title = new { require = new[] { "utvecklare" } } },
            baseVersion = 0,
        });
        Assert.Equal(HttpStatusCode.OK, old.StatusCode);
        var stored = (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/profile")).GetProperty("profile");
        Assert.Equal(2, stored.GetProperty("schema").GetInt32());
        Assert.Equal("My search", stored.GetProperty("searches")[0].GetProperty("name").GetString());

        var profile = new
        {
            schema = 2,
            places = new { municipalities = new[] { WebFixture.Goteborg } },
            worktime = new[] { "full" },
            searches = new object[]
            {
                new { id = "dev", name = "Developer", title = new { require = new[] { "utvecklare" } } },
                new { id = "warehouse", name = "Warehouse", title = new { require = new[] { "lager" } } },
            },
        };
        var preview = await web.Http.PostAsJsonAsync("/api/pipeline/profile/preview", new { profile, days = 7 });
        var total = (await preview.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("total");
        Assert.Equal(["dev", "warehouse"], total.GetProperty("perSearch").EnumerateArray().Select(s => s.GetProperty("id").GetString()));
        Assert.Equal(HttpStatusCode.OK, (await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 1 })).StatusCode);

        await Task.Delay(5);
        var now = DateTimeOffset.UtcNow;
        await web.Store.CommitBatchAsync(
            [WebFixture.Ad("5100", "Utvecklare") with { ChangedUtc = now }, WebFixture.Ad("5101", "Lagerarbetare") with { ChangedUtc = now }],
            Core.Filtering.AdFilter.Default, now, now);
        web.Facts.Known["5100"] = PipelineHarness.FactsFor("5100", headline: "Utvecklare");
        web.Facts.Known["5101"] = PipelineHarness.FactsFor("5101", headline: "Lagerarbetare");
        await pipeline.FeedAsync();
        await pipeline.FetchDetailsAsync();

        var review = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review");
        var labels = review.GetProperty("items").EnumerateArray()
            .ToDictionary(i => i.GetProperty("id").GetString()!, i => i.GetProperty("matchedSearches")[0].GetProperty("name").GetString());
        Assert.Equal("Developer", labels["5100"]);
        Assert.Equal("Warehouse", labels["5101"]);

        var onlyWarehouse = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review&search=warehouse");
        Assert.Equal("5101", Assert.Single(onlyWarehouse.GetProperty("items").EnumerateArray()).GetProperty("id").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.GetAsync("/api/pipeline/candidates?tab=review&search=Not%20an%20id")).StatusCode);

        var claim = await web.Http.SendAsync(Request("POST", "/api/worker/triage/claim", """{"claimId":"claim-87654321","max":5}""", Triage));
        var claimed = (await claim.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").EnumerateArray()
            .ToDictionary(i => i.GetProperty("id").GetString()!, i => i.GetProperty("matchedSearches")[0].GetProperty("id").GetString());
        Assert.Equal("warehouse", claimed["5101"]);
    }

    [Fact]
    public async Task Saving_can_bring_in_recent_ads_in_the_same_step_and_the_status_shows_its_progress()
    {
        await using var web = await PrivateAsync();
        var now = DateTimeOffset.UtcNow;
        await web.Store.CommitBatchAsync(
            [
                WebFixture.Ad("5200", "Utvecklare", published: now.AddDays(-2)) with { ChangedUtc = now },
                WebFixture.Ad("5201", "Lagerarbetare", published: now.AddDays(-1)) with { ChangedUtc = now },
                WebFixture.Ad("5202", "Utvecklare utan detaljer", published: now.AddDays(-1)) with { ChangedUtc = now },
            ],
            Core.Filtering.AdFilter.Default, now, now);
        web.Facts.Known["5200"] = PipelineHarness.FactsFor("5200", headline: "Utvecklare");
        web.Facts.Known["5201"] = PipelineHarness.FactsFor("5201", headline: "Lagerarbetare");
        var profile = new
        {
            schema = 2,
            places = new { municipalities = new[] { WebFixture.Goteborg } },
            worktime = new[] { "full" },
            searches = new object[] { new { id = "dev", name = "Developer", title = new { require = new[] { "utvecklare" } } } },
        };

        // Before anything: no bring-in in the status (null fields are left out). A bad number of days saves nothing.
        Assert.False((await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).TryGetProperty("bringIn", out _));
        foreach (var days in new[] { 0, 91 })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 0, bringInDays = days })).StatusCode);
        }

        Assert.Equal(0, (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/profile")).GetProperty("version").GetInt32());

        // Saving with a bring-in takes in the window's ads at once: the three above and the fixture's own Göteborg ads.
        var saved = await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 0, bringInDays = 7 });
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var answer = await saved.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(1, answer.GetProperty("version").GetInt32());
        var added = answer.GetProperty("bringIn").GetProperty("added").GetInt32();
        Assert.True(added >= 3);

        var bringIn = (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status")).GetProperty("bringIn");
        Assert.Equal((7, added), (bringIn.GetProperty("days").GetInt32(), bringIn.GetProperty("added").GetInt32()));
        Assert.InRange(bringIn.GetProperty("left").GetInt32(), 1, added);

        // Read (by the host's own loop or here): the developer ad is in To review; 5202, with no details, still waits.
        await web.Pipeline!.FetchDetailsAsync();
        var status = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status");
        Assert.Equal(status.GetProperty("states").GetProperty("pending").GetInt32(), status.GetProperty("bringIn").GetProperty("left").GetInt32());
        Assert.InRange(status.GetProperty("bringIn").GetProperty("left").GetInt32(), 1, added - 2);
        var review = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=review");
        Assert.Equal("5200", Assert.Single(review.GetProperty("items").EnumerateArray()).GetProperty("id").GetString());

        // Opening a waiting ad hurries its text; an ad with its text, or an unknown one, isn't waiting.
        async Task<bool> Waiting(string id) =>
            (await (await web.Http.PostAsJsonAsync($"/api/pipeline/candidates/{id}/fetch", new { })).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("waiting").GetBoolean();
        Assert.True(await Waiting("5202"));
        Assert.False(await Waiting("5201"));
        Assert.False(await Waiting("99999999"));

        var plain = await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 1 });
        Assert.False((await plain.Content.ReadFromJsonAsync<JsonElement>()).TryGetProperty("bringIn", out _));
    }

    [Fact]
    public async Task Preferences_settings_history_and_the_data_set_work_over_the_api_and_refuse_bad_input()
    {
        await using var web = await PrivateAsync();
        var pipeline = web.Pipeline!;
        await web.Http.PostAsJsonAsync("/api/pipeline/profile", new
        {
            profile = new { schema = 1, places = new { municipalities = new[] { WebFixture.Goteborg } } },
            baseVersion = 0,
        });
        await Task.Delay(5);
        await web.Store.CommitBatchAsync([WebFixture.Ad("6000", "Utvecklare") with { ChangedUtc = DateTimeOffset.UtcNow }],
            Core.Filtering.AdFilter.Default, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        web.Facts.Known["6000"] = PipelineHarness.FactsFor("6000", headline: "Utvecklare");
        await pipeline.FeedAsync();
        await pipeline.FetchDetailsAsync();

        async Task<HttpResponseMessage> Post(string path, object body) => await web.Http.PostAsJsonAsync(path, body);

        // Preference text: versioned, refused when stale or with control characters; the triage claim carries it.
        Assert.Equal(HttpStatusCode.OK, (await Post("/api/pipeline/preferences", new { wants = "C#\nSQL", avoids = "", dealBreakers = "Nights", baseVersion = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Post("/api/pipeline/preferences", new { wants = "x", avoids = "", dealBreakers = "", baseVersion = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/preferences", new { wants = "bell\u0007", avoids = "", dealBreakers = "", baseVersion = 1 })).StatusCode);
        var claim = await (await web.Http.SendAsync(Request("POST", "/api/worker/triage/claim", """{"claimId":"claim-87654321","max":5}""", Triage)))
            .Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal((1, "C#\nSQL"), (claim.GetProperty("preferences").GetProperty("version").GetInt32(), claim.GetProperty("preferences").GetProperty("wants").GetString()));
        Assert.Equal(JsonValueKind.Array, claim.GetProperty("examples").ValueKind);
        await web.Http.SendAsync(Request("POST", "/api/worker/triage/ratings",
            """{"ratings":[{"id":"6000","verdict":"no","score":20,"reason":"Too junior","gaps":[],"model":"local","preferenceVersion":1}]}""", Triage));

        // Hiding setting and its what-if view.
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/settings", new { hideMode = "below", hideBelowScore = 101 })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Post("/api/pipeline/settings", new { hideMode = "below", hideBelowScore = 30, noReplyWeeks = 3 })).StatusCode);
        var hidden = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates?tab=hidden");
        Assert.Equal("6000", hidden.GetProperty("items")[0].GetProperty("id").GetString());
        Assert.Equal(20, hidden.GetProperty("items")[0].GetProperty("score").GetInt32());
        Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.GetAsync("/api/pipeline/settings/what-if?mode=sometimes")).StatusCode);
        Assert.Equal(0, (await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/settings/what-if?mode=no")).GetProperty("prepared").GetInt32());
        var check = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/check");
        Assert.True(check.GetProperty("due").GetBoolean());

        // Actions with options are checked before anything changes.
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/action", new { action = "skip", reasons = new[] { "other" } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/action", new { action = "skip", reasons = new[] { "bored" } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/action", new { action = "prepare", note = "x" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/action", new { action = "redo" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Post("/api/pipeline/candidates/6000/action", new { action = "check", label = "should_show" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Post("/api/pipeline/candidates/6000/action", new { action = "applied" })).StatusCode);

        // History: dates are yyyy-MM-dd and not in the future; "decided not to apply" needs a reason.
        var tomorrow = PipelineStore.LocalDate(DateTimeOffset.UtcNow).AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/events", new { kind = "interview", date = tomorrow })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/events", new { kind = "not_applying" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/candidates/6000/events", new { kind = "party" })).StatusCode);
        var added = await (await Post("/api/pipeline/candidates/6000/events", new { kind = "interview", note = "Teams" })).Content.ReadFromJsonAsync<JsonElement>();
        var eventId = added.GetProperty("id").GetInt64();
        Assert.Equal(2, added.GetProperty("events").GetArrayLength());
        Assert.Equal(HttpStatusCode.OK, (await Post($"/api/pipeline/candidates/6000/events/{eventId}/edit", new { date = "2026-01-02", note = "Moved" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Post($"/api/pipeline/candidates/6000/events/{eventId}/remove", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Post($"/api/pipeline/candidates/6000/events/{eventId}/remove", new { })).StatusCode);

        var detail = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/candidates/6000");
        Assert.Equal(1, detail.GetProperty("ratings").GetArrayLength());
        Assert.Equal(["check", "applied"], detail.GetProperty("decisions").EnumerateArray().Select(d => d.GetProperty("action").GetString()));

        // Status: last refresh and when the PC was last seen.
        var status = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/status");
        Assert.NotEqual(JsonValueKind.Null, status.GetProperty("pcLastSeenUtc").ValueKind);
        Assert.True(status.TryGetProperty("lastRefreshUtc", out _));
        Assert.Equal("below", status.GetProperty("hideMode").GetString());

        // The data set and the activity report, each on its own one-time link.
        using var bare = new HttpClient { BaseAddress = web.BaseAddress };
        foreach (var (kind, type, first) in new[] { ("dataset", "application/x-ndjson", "{\"decision\""), ("activity", "text/csv", "date_applied,") })
        {
            var ticket = await (await Post("/api/pipeline/export-ticket", new { kind })).Content.ReadFromJsonAsync<JsonElement>();
            var download = await bare.GetAsync(ticket.GetProperty("url").GetString());
            Assert.Equal(type, download.Content.Headers.ContentType?.MediaType);
            Assert.StartsWith(first, await download.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        Assert.Equal(HttpStatusCode.BadRequest, (await Post("/api/pipeline/export-ticket", new { kind = "everything" })).StatusCode);
    }

    [Fact]
    public async Task The_browser_export_link_works_once_and_marks_what_was_exported()
    {
        await using var web = await PrivateAsync();
        await web.Http.PostAsJsonAsync("/api/pipeline/profile", new
        {
            profile = new { schema = 1, places = new { allSweden = true } },
            baseVersion = 0,
        });

        var ticket = await (await web.Http.PostAsJsonAsync("/api/pipeline/export-ticket", new { })).Content.ReadFromJsonAsync<JsonElement>();
        var url = ticket.GetProperty("url").GetString()!;
        using var bare = new HttpClient { BaseAddress = web.BaseAddress };

        var download = await bare.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("application/zip", download.Content.Headers.ContentType?.MediaType);
        Assert.Contains("attachment", download.Content.Headers.ContentDisposition?.ToString(), StringComparison.Ordinal);
        using (var zip = new ZipArchive(await download.Content.ReadAsStreamAsync()))
        {
            Assert.NotNull(zip.GetEntry("manifest.json"));
            Assert.NotNull(zip.GetEntry("data/candidate.jsonl"));
        }

        Assert.Equal(HttpStatusCode.NotFound, (await bare.GetAsync(url)).StatusCode);
        var crossSite = new HttpRequestMessage(HttpMethod.Get, "/export/" + new string('a', 64));
        crossSite.Headers.Add("Sec-Fetch-Site", "cross-site");
        Assert.Equal(HttpStatusCode.Forbidden, (await bare.SendAsync(crossSite)).StatusCode);

        var storage = await web.Http.GetFromJsonAsync<JsonElement>("/api/pipeline/storage");
        Assert.NotEqual(JsonValueKind.Null, storage.GetProperty("lastExportUtc").ValueKind);
        Assert.False(storage.GetProperty("unexportedChanges").GetBoolean());
    }

    [Fact]
    public async Task The_backup_worker_can_download_the_same_export()
    {
        await using var web = await PrivateAsync();

        var response = await web.Http.SendAsync(Request("GET", "/api/worker/backup/export", null, Backup));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var zip = new ZipArchive(await response.Content.ReadAsStreamAsync());
        var manifest = JsonDocument.Parse(zip.GetEntry("manifest.json")!.Open()).RootElement;
        Assert.Equal(PipelineExport.Format, manifest.GetProperty("format").GetString());
    }

    [Fact]
    public async Task Low_disk_shows_in_status_and_an_export_still_works_because_it_needs_no_disk()
    {
        await using var web = await PrivateAsync();
        web.Disk.Free = 1;
        web.Pipeline!.CheckDisk();

        var status = await web.Http.GetFromJsonAsync<JsonElement>("/api/status");
        Assert.True(status.GetProperty("lowDisk").GetBoolean());

        // Streamed from the database to the response: getting the data off the server is exactly what low disk calls for.
        var response = await web.Http.SendAsync(Request("GET", "/api/worker/backup/export", null, Backup));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Rules_saved_from_an_outdated_screen_are_refused_rather_than_overwriting()
    {
        await using var web = await PrivateAsync();
        var profile = new { schema = 1, places = new { allSweden = true } };

        Assert.Equal(HttpStatusCode.OK, (await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await web.Http.PostAsJsonAsync("/api/pipeline/profile", new { profile, baseVersion = 0 })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await web.Http.PostAsJsonAsync("/api/pipeline/profile",
            new { profile = new { schema = 1, places = new { } }, baseVersion = 1 })).StatusCode);
    }
}
