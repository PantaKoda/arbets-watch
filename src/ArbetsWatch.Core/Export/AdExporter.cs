using System.Globalization;
using ArbetsWatch.Core.Details;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;
using ArbetsWatch.Core.Storage;

namespace ArbetsWatch.Core.Export;

public enum AdExportFormat
{
    Json,
    Csv,
}

/// <summary>Which list to export: the filtered ad list (places, worktime, search) or the saved ads.</summary>
public enum AdExportList
{
    Filtered,
    Saved,
}

/// <summary>What to export. <see cref="Search"/> applies to the filtered list only, like in the window.</summary>
public sealed record AdExportRequest(AdExportList List, AdFilter Filter, string? Search, bool IncludeDetails)
{
    /// <summary>How many ads are exported: the newest ones in list order.</summary>
    public int Limit { get; init; } = AdExporter.DefaultLimit;
}

/// <summary>One exported ad: its summary and read state, plus its details when they were requested and fetched.</summary>
public sealed record AdExportItem(AdRow Row, AdDetails? Details = null, string? DetailsError = null);

/// <summary>A collected export, ready to be written as JSON or CSV.</summary>
public sealed record AdExport(
    DateTimeOffset GeneratedUtc,
    AdExportList List,
    IReadOnlyList<string> Places,
    IReadOnlyList<string> Worktimes,
    string? Search,
    int MatchingCount,
    bool DetailsRequested,
    IReadOnlyList<AdExportItem> Items)
{
    public int DetailsFailed => DetailsRequested ? Items.Count(i => i.Details is null) : 0;
}

/// <summary>Progress while details are fetched: <see cref="Done"/> of <see cref="Total"/> ads.</summary>
public readonly record struct AdExportProgress(int Done, int Total);

/// <summary>
/// Collects the newest ads of a list for export, e.g. to give them to an LLM for analysis. The summaries come
/// from the local cache; the full details (description, requirements, salary…) are not stored, so they are
/// fetched from JobSearch on request, a few at a time. Exporting never marks anything read.
/// </summary>
public sealed class AdExporter(AdStore store, PlaceCatalog catalog, IAdDetailsSource? details, TimeProvider time)
{
    public const int DefaultLimit = 100;

    /// <summary>Details requests in flight at once.</summary>
    public const int DetailsConcurrency = 4;

    public async Task<AdExport> CollectAsync(
        AdExportRequest request,
        IProgress<AdExportProgress>? progress = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(request.Limit, 1);
        var now = time.GetUtcNow();
        IReadOnlyList<AdRow> rows;
        string? searchText = null;
        var filterIgnored = false;
        if (request.List == AdExportList.Saved)
        {
            rows = await store.QuerySavedAsync(now, cancellationToken).ConfigureAwait(false);
        }
        else
        {
            var search = TextSearch.Parse(request.Search);
            searchText = search.IsEmpty ? null : request.Search!.Trim();
            filterIgnored = search.IsAdId; // an ad-ID lookup ignores places and worktime
            rows = await store.QueryAsync(request.Filter, now, cancellationToken, search).ConfigureAwait(false);
        }

        var chosen = rows.Take(request.Limit).ToList();
        var items = request.IncludeDetails && details is not null
            ? await FetchDetailsAsync(chosen, progress, cancellationToken).ConfigureAwait(false)
            : chosen.Select(r => new AdExportItem(r)).ToList();

        return new AdExport(
            now,
            request.List,
            request.List == AdExportList.Saved || filterIgnored ? [] : PlaceNames(request.Filter),
            request.List == AdExportList.Saved || filterIgnored ? [] : WorktimeNames(request.Filter.Worktime),
            searchText,
            rows.Count,
            request.IncludeDetails,
            items);
    }

    private async Task<List<AdExportItem>> FetchDetailsAsync(
        List<AdRow> rows,
        IProgress<AdExportProgress>? progress,
        CancellationToken cancellationToken)
    {
        var results = new AdExportItem[rows.Count];
        var done = 0;
        progress?.Report(new(0, rows.Count));
        using var gate = new SemaphoreSlim(DetailsConcurrency);
        var tasks = rows.Select(async (row, index) =>
        {
            await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                results[index] = await FetchOneAsync(row, cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                gate.Release();
            }

            progress?.Report(new(Interlocked.Increment(ref done), rows.Count));
        });
        await Task.WhenAll(tasks).ConfigureAwait(false);
        return [.. results];
    }

    private async Task<AdExportItem> FetchOneAsync(AdRow row, CancellationToken cancellationToken)
    {
        // Ad text is untrusted: an exception from parsing it must not lose the whole export.
        try
        {
            var result = await details!.GetAsync(row.Ad.Id, cancellationToken).ConfigureAwait(false);
            return result.Status switch
            {
                AdDetailsStatus.Found when result.Details is not null => new AdExportItem(row, result.Details),
                AdDetailsStatus.NotFound => new AdExportItem(row, DetailsError: "No longer published on Platsbanken."),
                _ => new AdExportItem(row, DetailsError: result.Error ?? "The details could not be fetched."),
            };
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new AdExportItem(row, DetailsError: "The details could not be read.");
        }
    }

    private List<string> PlaceNames(AdFilter filter)
    {
        if (filter.AllSweden)
        {
            return ["All of Sweden"];
        }

        var sv = StringComparer.Create(CultureInfo.GetCultureInfo("sv-SE"), false);
        return
        [
            .. filter.MunicipalityIds.Select(id => catalog.FindMunicipality(id)?.Label ?? id).Order(sv),
            .. filter.RegionIds.Select(id => catalog.FindRegion(id)?.Label ?? id).Order(sv),
        ];
    }

    private static List<string> WorktimeNames(WorktimeSet worktime)
    {
        var names = new List<string>(3);
        if (worktime.HasFlag(WorktimeSet.FullTime))
        {
            names.Add("Heltid");
        }

        if (worktime.HasFlag(WorktimeSet.PartTime))
        {
            names.Add("Deltid");
        }

        if (worktime.HasFlag(WorktimeSet.NotSpecified))
        {
            names.Add("Ej angiven");
        }

        return names;
    }
}
