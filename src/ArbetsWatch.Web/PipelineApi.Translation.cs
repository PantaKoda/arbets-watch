using ArbetsWatch.Core.Translation;
using ArbetsWatch.Web.Pipeline;

namespace ArbetsWatch.Web;

/// <summary>
/// English for the pipeline (docs/pipeline.md, "English"): the setting with this month's DeepL usage, and an opened ad's
/// description. Only the ad's own stored title and text are ever sent, never text from the request, so this is no
/// free translation service; and nothing here says anything about the key beyond whether one is set.
/// </summary>
internal static partial class PipelineApi
{
    /// <summary>A list waits this long for new English titles; slower ones show in Swedish and are cached for the next look.</summary>
    private static readonly TimeSpan TitleWait = TimeSpan.FromSeconds(4);

    private static void MapTranslation(RouteGroupBuilder api, PipelineService pipeline, AdTranslator english)
    {
        api.MapGet("/translation", async (CancellationToken ct) => Results.Json(await TranslationJsonAsync(english, ct).ConfigureAwait(false)));
        api.MapPost("/translation", async (HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<TranslationModeRequest>(request, ct).ConfigureAwait(false);
            if (!TranslationModes.IsValid(body?.Mode))
            {
                return BadRequest("Translation is off, titles or all.");
            }

            await english.SetModeAsync(body!.Mode!, ct).ConfigureAwait(false);
            return Results.Json(await TranslationJsonAsync(english, ct).ConfigureAwait(false));
        });

        // A POST because it may spend DeepL characters. Translates the ad's description as stored, line by line.
        api.MapPost("/candidates/{id}/translate", async (string id, CancellationToken ct) =>
        {
            if (!AdId().IsMatch(id))
            {
                return BadRequest("Not an ad ID.");
            }

            if (await pipeline.Store.GetAsync(id, ct).ConfigureAwait(false) is not { } c)
            {
                return NotFound();
            }

            var mode = await english.ModeAsync(ct).ConfigureAwait(false);
            var text = !english.Available
                ? new TextTranslation(TextStatus.Unavailable)
                : mode != TranslationModes.All
                    ? new TextTranslation(TextStatus.Off)
                    : await english.DescriptionAsync(c.Description, ct).ConfigureAwait(false);
            var title = mode == TranslationModes.Off
                ? null
                : (await english.TitlesAsync([c.Headline], TitleWait, ct).ConfigureAwait(false)).GetValueOrDefault(c.Headline.Trim());
            return Results.Json(new { status = text.Status, text = text.Text, headline = title });
        });
    }

    /// <summary>Whether a key is set (never the key), the chosen mode, DeepL's state, and this month's characters when DeepL says.</summary>
    private static async Task<object> TranslationJsonAsync(AdTranslator english, CancellationToken ct)
    {
        var usage = await english.UsageAsync(ct).ConfigureAwait(false);
        return new
        {
            available = english.Available,
            mode = await english.ModeAsync(ct).ConfigureAwait(false),
            health = english.Health,
            usage = usage is null ? null : new { used = usage.CharactersUsed, limit = usage.CharacterLimit },
        };
    }

    /// <summary>For the status: no DeepL call, only what is known here.</summary>
    internal static async Task<object> TranslationStatusAsync(AdTranslator english, CancellationToken ct) => new
    {
        available = english.Available,
        mode = await english.ModeAsync(ct).ConfigureAwait(false),
        health = english.Health,
    };

    private static async Task<IReadOnlyDictionary<string, string>?> TitlesAsync(AdTranslator english, IReadOnlyList<Candidate> items, CancellationToken ct) =>
        items.Count == 0 || !english.Available || await english.ModeAsync(ct).ConfigureAwait(false) == TranslationModes.Off
            ? null
            : await english.TitlesAsync(items.Select(c => c.Headline), TitleWait, ct).ConfigureAwait(false);

    /// <summary>Stands in when the host has no DeepL client: nothing is ever sent.</summary>
    private sealed class NoDeepL : ITitleTranslator
    {
        public static readonly NoDeepL Instance = new();

        public Task<TranslationResult> TranslateAsync(string apiKey, IReadOnlyList<string> texts, CancellationToken cancellationToken) =>
            Task.FromResult(new TranslationResult(TranslationStatus.InvalidKey));

        public Task<UsageResult> GetUsageAsync(string apiKey, CancellationToken cancellationToken) =>
            Task.FromResult(new UsageResult(TranslationStatus.InvalidKey));
    }
}
