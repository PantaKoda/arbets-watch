using System.Globalization;
using ArbetsWatch.Web.Pipeline;

namespace ArbetsWatch.Web;

internal sealed record SettingsRequest(string? HideMode, int? HideBelowScore, int? NoReplyWeeks);

internal sealed record PreferencesRequest(string? Wants, string? Avoids, string? DealBreakers, int BaseVersion, string? Note);

internal sealed record EventRequest(string? Kind, string? Date, string? Note);

/// <summary>
/// The browser's routes for the rating data set: settings and the what-if view, the preference text, the weekly check of
/// hidden ads, the application history and its "no reply" suggestions (docs/pipeline.md, "Ratings, decisions and history").
/// </summary>
internal static partial class PipelineApi
{
    internal const int MaxPreferenceVersions = 50;

    private static void MapDecisions(RouteGroupBuilder api, WebAppDependencies deps, PipelineService pipeline)
    {
        api.MapGet("/settings", async (CancellationToken ct) => Results.Json(SettingsJson(await pipeline.Store.GetSettingsAsync(ct).ConfigureAwait(false))));
        api.MapPost("/settings", async (HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<SettingsRequest>(request, ct).ConfigureAwait(false);
            var current = await pipeline.Store.GetSettingsAsync(ct).ConfigureAwait(false);
            var hide = new HideSetting(body?.HideMode ?? current.Hide.Mode, body?.HideBelowScore ?? current.Hide.BelowScore);
            var weeks = body?.NoReplyWeeks ?? current.NoReplyWeeks;
            if (body is null || !hide.IsValid || weeks is < PipelineSettings.MinWeeks or > PipelineSettings.MaxWeeks)
            {
                return BadRequest($"Hiding is off, no or below (a score from 0 to 100); the no-reply wait is {PipelineSettings.MinWeeks} to {PipelineSettings.MaxWeeks} weeks.");
            }

            var settings = new PipelineSettings(hide, weeks);
            await pipeline.Store.SaveSettingsAsync(settings, ct).ConfigureAwait(false);
            return Results.Json(SettingsJson(settings));
        });
        api.MapGet("/settings/what-if", async (HttpRequest request, CancellationToken ct) =>
        {
            var mode = request.Query["mode"].ToString();
            if (!TryInt(request.Query["score"], HideSetting.Default.BelowScore, 0, 100, out var score) ||
                new HideSetting(mode, score) is not { IsValid: true } hide)
            {
                return BadRequest("Give mode (off, no or below) and, for below, a score from 0 to 100.");
            }

            return Results.Json(await pipeline.Store.WhatIfAsync(hide, ct).ConfigureAwait(false));
        });

        api.MapGet("/preferences", async (CancellationToken ct) =>
        {
            var current = await pipeline.Store.GetPreferencesAsync(ct).ConfigureAwait(false);
            return Results.Json(new
            {
                version = current?.Version ?? 0,
                savedUtc = current?.SavedUtc,
                wants = current?.Wants ?? string.Empty,
                avoids = current?.Avoids ?? string.Empty,
                dealBreakers = current?.DealBreakers ?? string.Empty,
                maxLength = PreferenceText.MaxField,
            });
        });
        api.MapGet("/preferences/versions", async (CancellationToken ct) =>
            Results.Json(await pipeline.Store.ListPreferencesAsync(MaxPreferenceVersions, ct).ConfigureAwait(false)));
        api.MapPost("/preferences", async (HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<PreferencesRequest>(request, ct).ConfigureAwait(false);
            var fields = new[] { body?.Wants, body?.Avoids, body?.DealBreakers }.Select(PlainText).ToArray();
            if (body is null || fields.Any(f => f is null || f.Length > PreferenceText.MaxField) || body.Note is { Length: > 200 } || HasControl(body.Note))
            {
                return BadRequest($"Send the three texts (each up to {PreferenceText.MaxField} characters, no control characters) and baseVersion.");
            }

            var saved = await pipeline.Store.SavePreferencesAsync(fields[0]!, fields[1]!, fields[2]!, body.BaseVersion, body.Note?.Trim(), deps.Time.GetUtcNow(), ct)
                .ConfigureAwait(false);
            return saved is null
                ? Results.Json(new ApiError("The preferences were changed elsewhere since you opened them. Reload to see the latest version."),
                    statusCode: StatusCodes.Status409Conflict)
                : Results.Json(new { version = saved.Version, savedUtc = saved.SavedUtc });
        });

        api.MapGet("/check", async (CancellationToken ct) =>
        {
            var check = await pipeline.Store.CheckAsync(deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
            return Results.Json(new { due = check.Due, lastCheckUtc = check.LastCheckUtc, hidden = check.Hidden, items = check.Items.Select(CandidateItem.From) });
        });

        api.MapGet("/followups", async (CancellationToken ct) =>
        {
            var settings = await pipeline.Store.GetSettingsAsync(ct).ConfigureAwait(false);
            var today = PipelineStore.LocalDate(deps.Time.GetUtcNow());
            return Results.Json(new
            {
                weeks = settings.NoReplyWeeks,
                items = await pipeline.Store.FollowUpsAsync(today, settings.NoReplyWeeks, ct).ConfigureAwait(false),
            });
        });

        api.MapPost("/candidates/{id}/events", async (string id, HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<EventRequest>(request, ct).ConfigureAwait(false);
            if (!AdId().IsMatch(id) || body?.Kind is not { } kind || !AppEvents.OwnerKinds.Contains(kind))
            {
                return BadRequest("Unknown ad or kind of event.");
            }

            if (!TryEvent(body, deps, out var date, out var note, out var error) || (kind == AppEvents.NotApplying && note is null))
            {
                return BadRequest(error ?? "Say why you decided not to apply.");
            }

            var added = await pipeline.Store.AddEventAsync(id, kind, date, note, deps.Time.GetUtcNow(), ct).ConfigureAwait(false);
            return added is null ? NotFound() : Results.Json(new { id = added, events = await pipeline.Store.ListEventsAsync(id, ct).ConfigureAwait(false) });
        });
        api.MapPost("/candidates/{id}/events/{eventId:long}/edit", async (string id, long eventId, HttpRequest request, CancellationToken ct) =>
        {
            var body = await ReadAsync<EventRequest>(request, ct).ConfigureAwait(false);
            if (!AdId().IsMatch(id) || body is null)
            {
                return BadRequest("Unknown ad.");
            }

            if (!TryEvent(body, deps, out var date, out var note, out var error))
            {
                return BadRequest(error!);
            }

            return await pipeline.Store.EditEventAsync(id, eventId, date, note, ct).ConfigureAwait(false) == ActionResult.Done
                ? Results.Json(new { events = await pipeline.Store.ListEventsAsync(id, ct).ConfigureAwait(false) })
                : Results.Json(new ApiError("No such event of yours on that ad."), statusCode: StatusCodes.Status404NotFound);
        });
        api.MapPost("/candidates/{id}/events/{eventId:long}/remove", async (string id, long eventId, CancellationToken ct) =>
            !AdId().IsMatch(id)
                ? BadRequest("Unknown ad.")
                : await pipeline.Store.RemoveEventAsync(id, eventId, ct).ConfigureAwait(false) == ActionResult.Done
                    ? Results.Json(new { events = await pipeline.Store.ListEventsAsync(id, ct).ConfigureAwait(false) })
                    : Results.Json(new ApiError("No such event of yours on that ad."), statusCode: StatusCodes.Status404NotFound));
    }

    private static object SettingsJson(PipelineSettings s) =>
        new { hideMode = s.Hide.Mode, hideBelowScore = s.Hide.BelowScore, noReplyWeeks = s.NoReplyWeeks };

    /// <summary>An owner's event: a date (yyyy-MM-dd, default today in Sweden, not in the future) and an optional note.</summary>
    private static bool TryEvent(EventRequest body, WebAppDependencies deps, out DateOnly date, out string? note, out string? error)
    {
        var today = PipelineStore.LocalDate(deps.Time.GetUtcNow());
        date = today;
        note = PlainText(body.Note);
        error = null;
        if (body.Date is { Length: > 0 } text &&
            (!DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date) ||
             date > today || date < new DateOnly(2000, 1, 1)))
        {
            error = "The date is yyyy-MM-dd and not in the future.";
            return false;
        }

        if (body.Note is not null && (note is null ? body.Note.Trim().Length > 0 : note.Length > AppEvents.MaxNote))
        {
            error = $"The note is at most {AppEvents.MaxNote} characters, without control characters.";
            return false;
        }

        note = note is { Length: 0 } ? null : note;
        return true;
    }

    /// <summary>Owner text that may keep its line breaks: trimmed, CRLF normalised; null if it has other control characters.</summary>
    internal static string? PlainText(string? text)
    {
        if (text is null)
        {
            return null;
        }

        var normalised = text.ReplaceLineEndings("\n").Trim();
        return normalised.Any(ch => char.IsControl(ch) && ch != '\n') ? null : normalised;
    }

    private static bool HasControl(string? text) => text is not null && text.Any(char.IsControl);
}
