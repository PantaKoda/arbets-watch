using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using ArbetsWatch.Core.Translation;
using Microsoft.Extensions.Logging;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>What DeepL translates for the pipeline's lists and ad view, as chosen under Settings.</summary>
public static class TranslationModes
{
    public const string Off = "off";
    public const string Titles = "titles";
    public const string All = "all";

    public static bool IsValid(string? mode) => mode is Off or Titles or All;

    /// <summary>Unset (or unreadable) means titles and descriptions: the owner asked for English.</summary>
    public static string Parse(string? stored) => IsValid(stored) ? stored! : All;
}

/// <summary>How a description came back: its English, or why the Swedish shows instead.</summary>
public static class TextStatus
{
    public const string Translated = "translated";
    public const string English = "english";
    public const string Off = "off";
    public const string Unavailable = "unavailable";
    public const string Quota = "quota";
    public const string Failed = "failed";
    public const string NoText = "notext";
}

public sealed record TextTranslation(string Status, string? Text = null);

/// <summary>
/// Swedish to English for the pipeline: list titles in batches and an opened ad's description, with the same DeepL
/// client and <c>ARBETSWATCH_DEEPL_KEY</c> as the title translation. Every translation is kept in Postgres by the hash of
/// its Swedish text, so the same text is never sent twice; a description is sent line by line, so its paragraphs and
/// lists come back as they were and a line shared by many ads is paid for once. Only public ad text (titles and
/// descriptions) is ever sent. The key is read from the environment, never logged and never part of any answer.
/// </summary>
public sealed partial class AdTranslator
{
    public const int MaxTitleLength = 300;

    /// <summary>Longer descriptions are not sent: the Swedish shows, with a note.</summary>
    public const int MaxTextLength = 40_000;

    private static readonly TimeSpan QuotaPause = TimeSpan.FromHours(1);
    private static readonly TimeSpan FailurePause = TimeSpan.FromSeconds(15);

    private readonly ITitleTranslator _deepL;
    private readonly Func<string?> _key;
    private readonly PipelineStore _store;
    private readonly TimeProvider _time;
    private readonly ILogger _logger;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Lock _state = new();
    private DateTimeOffset _pausedUntil;
    private string _health = "ready";

    public AdTranslator(ITitleTranslator deepL, Func<string?> key, PipelineStore store, TimeProvider time, ILogger logger)
    {
        _deepL = deepL;
        _key = key;
        _store = store;
        _time = time;
        _logger = logger;
    }

    /// <summary>A well-formed key is set. Says nothing else about it.</summary>
    public bool Available => Key() is not null;

    /// <summary>none (no key), ready, quota (this month's characters are used up), invalid (DeepL refused the key) or paused.</summary>
    public string Health
    {
        get
        {
            if (!Available)
            {
                return "none";
            }

            lock (_state)
            {
                return _health == "ready" && _pausedUntil > _time.GetUtcNow() ? "paused" : _health;
            }
        }
    }

    public async Task<string> ModeAsync(CancellationToken ct) =>
        TranslationModes.Parse(await _store.GetMetaAsync(MetaKeys.TranslateSetting, ct).ConfigureAwait(false));

    public Task SetModeAsync(string mode, CancellationToken ct) => _store.SetMetaAsync(MetaKeys.TranslateSetting, mode, ct);

    /// <summary>This billing period's characters, or null when unknown (no key, refused, offline).</summary>
    public async Task<UsageResult?> UsageAsync(CancellationToken ct)
    {
        if (Key() is not { } key)
        {
            return null;
        }

        var usage = await _deepL.GetUsageAsync(key, ct).ConfigureAwait(false);
        return usage.Status == TranslationStatus.Ok ? usage : null;
    }

    /// <summary>
    /// English for the titles that have one, translating those not cached yet in batches. Waits at most
    /// <paramref name="wait"/>: a slow DeepL leaves the Swedish showing now and the answer cached for the next look.
    /// </summary>
    public async Task<IReadOnlyDictionary<string, string>> TitlesAsync(IEnumerable<string> titles, TimeSpan wait, CancellationToken ct)
    {
        var wanted = titles.Select(t => t.Trim())
            .Where(t => t.Length is > 0 and <= MaxTitleLength && !LooksEnglish(t) && HasLetters(t))
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (wanted.Count == 0 || !Available)
        {
            return result;
        }

        var work = TranslateAsync(wanted);
        try
        {
            await work.WaitAsync(wait, _time, ct).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            // Still running: what it finds is cached for the next look.
        }

        var known = await CachedAsync(wanted, ct).ConfigureAwait(false);
        foreach (var title in wanted)
        {
            if (known.TryGetValue(title, out var english))
            {
                result[title] = english;
            }
        }

        return result;
    }

    /// <summary>English for titles already translated; never sends anything.</summary>
    public async Task<string?> CachedTitleAsync(string title, CancellationToken ct)
    {
        var key = title.Trim();
        return Available && key.Length > 0 && (await CachedAsync([key], ct).ConfigureAwait(false)).TryGetValue(key, out var english) ? english : null;
    }

    /// <summary>
    /// An ad description in English, line by line so its layout survives. Text that already reads as English is
    /// returned as it is, without asking DeepL; a used-up quota or a failure gives the status and no text.
    /// </summary>
    public async Task<TextTranslation> DescriptionAsync(string? text, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return new(TextStatus.NoText);
        }

        if (!Available)
        {
            return new(TextStatus.Unavailable);
        }

        if (LooksEnglish(text))
        {
            return new(TextStatus.English);
        }

        if (text.Length > MaxTextLength)
        {
            return new(TextStatus.Failed);
        }

        var lines = SplitLines(text);
        var bodies = lines.Where(l => HasLetters(l.Body)).Select(l => l.Body).Distinct(StringComparer.Ordinal).ToList();
        var status = await TranslateAsync(bodies).WaitAsync(ct).ConfigureAwait(false);
        var known = await CachedAsync(bodies, ct).ConfigureAwait(false);
        if (bodies.Any(b => !known.ContainsKey(b)))
        {
            // Lines that came back are cached; the next opening sends only the rest.
            return new(status == TranslationStatus.QuotaExceeded || Health == "quota" ? TextStatus.Quota : TextStatus.Failed);
        }

        var english = new StringBuilder(text.Length + 64);
        for (var i = 0; i < lines.Count; i++)
        {
            var line = lines[i];
            english.Append(line.Prefix).Append(HasLetters(line.Body) ? known[line.Body] : line.Body).Append(line.Suffix);
            if (i < lines.Count - 1)
            {
                english.Append('\n');
            }
        }

        return new(TextStatus.Translated, english.ToString());
    }

    /// <summary>
    /// Sends the texts that are not cached yet, one caller at a time, and caches what comes back. The request finishes
    /// even when the caller stops waiting: what DeepL answered is paid for, so it is kept.
    /// </summary>
    private async Task<TranslationStatus> TranslateAsync(IReadOnlyList<string> texts)
    {
        await _gate.WaitAsync(CancellationToken.None).ConfigureAwait(false);
        try
        {
            if (Key() is not { } key)
            {
                return TranslationStatus.InvalidKey;
            }

            var known = await CachedAsync(texts, CancellationToken.None).ConfigureAwait(false);
            var missing = texts.Where(t => !known.ContainsKey(t)).ToList();
            if (missing.Count == 0)
            {
                return TranslationStatus.Ok;
            }

            lock (_state)
            {
                if (_health == "invalid")
                {
                    return TranslationStatus.InvalidKey;
                }

                if (_pausedUntil > _time.GetUtcNow())
                {
                    return _health == "quota" ? TranslationStatus.QuotaExceeded : TranslationStatus.Failed;
                }
            }

            var answer = await _deepL.TranslateAsync(key, missing, CancellationToken.None).ConfigureAwait(false);
            var now = _time.GetUtcNow();
            var got = answer.Texts ?? [];
            var items = new List<(string, string, int)>(got.Count);
            for (var i = 0; i < got.Count && i < missing.Count; i++)
            {
                items.Add((Hash(missing[i]), got[i], missing[i].Length));
            }

            await _store.SaveTranslationsAsync(items, now, CancellationToken.None).ConfigureAwait(false);
            lock (_state)
            {
                (_health, _pausedUntil) = answer.Status switch
                {
                    TranslationStatus.Ok => ("ready", default),
                    TranslationStatus.InvalidKey => ("invalid", default),
                    TranslationStatus.QuotaExceeded => ("quota", now + QuotaPause),
                    TranslationStatus.RateLimited => ("ready", now + Clamp(answer.RetryAfter)),
                    _ => ("ready", now + FailurePause),
                };
            }

            if (answer.Status != TranslationStatus.Ok)
            {
                // The outcome only: never the key, the text or anything from the request.
                _logger.LogWarning("Ad translation did not complete: {Status}", answer.Status);
            }

            return answer.Status;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning("Ad translation failed: {Reason}", ex.GetType().Name);
            return TranslationStatus.Failed;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<Dictionary<string, string>> CachedAsync(IReadOnlyCollection<string> texts, CancellationToken ct)
    {
        var byHash = texts.Distinct(StringComparer.Ordinal).ToDictionary(Hash, t => t, StringComparer.Ordinal);
        var found = await _store.GetTranslationsAsync(byHash.Keys, _time.GetUtcNow(), ct).ConfigureAwait(false);
        return found.ToDictionary(f => byHash[f.Key], f => f.Value, StringComparer.Ordinal);
    }

    private string? Key()
    {
        var key = _key()?.Trim();
        return DeepLKey.IsWellFormed(key) ? key : null;
    }

    private static TimeSpan Clamp(TimeSpan? retryAfter) =>
        retryAfter is { } r && r > TimeSpan.Zero ? TimeSpan.FromSeconds(Math.Min(r.TotalSeconds, 600)) : TimeSpan.FromSeconds(30);

    /// <summary>The cache key: the SHA-256 of the Swedish text, so an edited text is a new key.</summary>
    public static string Hash(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    private static bool HasLetters(string text) => text.Any(char.IsLetter);

    /// <summary>One line of a description: its indent and list marker, the words to translate, and trailing space.</summary>
    internal sealed record Line(string Prefix, string Body, string Suffix);

    internal static List<Line> SplitLines(string text) =>
        [.. text.ReplaceLineEndings("\n").Split('\n').Select(raw =>
        {
            var m = LinePattern().Match(raw);
            return new Line(m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value);
        })];

    /// <summary>
    /// A cheap check for text already in English: common English words clearly outnumber common Swedish ones. A
    /// Swedish text with some English in it still counts as Swedish and is translated.
    /// </summary>
    public static bool LooksEnglish(string text)
    {
        int english = 0, swedish = 0;
        foreach (Match word in Word().Matches(text))
        {
            var w = word.Value.ToLowerInvariant();
            if (EnglishWords.Contains(w))
            {
                english++;
            }
            else if (SwedishWords.Contains(w))
            {
                swedish++;
            }
        }

        return english >= 3 && english > 2 * swedish;
    }

    private static readonly HashSet<string> EnglishWords = new(StringComparer.Ordinal)
    {
        "the", "and", "to", "of", "you", "with", "we", "for", "our", "is", "are", "will", "your", "be", "this", "an", "have",
        "who", "about", "us", "at", "from", "as", "or", "that", "work", "experience", "looking", "join", "role",
    };

    private static readonly HashSet<string> SwedishWords = new(StringComparer.Ordinal)
    {
        "och", "att", "det", "som", "för", "med", "är", "på", "av", "till", "vi", "du", "har", "kommer", "inom", "eller",
        "ett", "din", "dig", "våra", "vår", "oss", "samt", "hos", "den", "kan", "ska", "söker", "arbete", "tjänsten",
        "inte", "också", "efter", "om", "dina", "erfarenhet", "arbetar",
    };

    [GeneratedRegex(@"^(\s*(?:(?:[-–—•*·▪●◦►]|\d{1,3}[.)])\s+)?)(.*?)(\s*)$", RegexOptions.Singleline)]
    private static partial Regex LinePattern();

    [GeneratedRegex(@"\p{L}+")]
    private static partial Regex Word();
}
