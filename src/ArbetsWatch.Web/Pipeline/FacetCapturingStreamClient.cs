using System.Runtime.CompilerServices;
using ArbetsWatch.Core.Ads;
using ArbetsWatch.Core.Sync;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// Passes every JobStream record on to the cache unchanged, and keeps each ad's occupation, employment and requirement
/// fields in the pipeline's <c>ad_facet</c> table on the way, so the rules preview can apply every rule to ads that
/// never entered the pipeline. Keeping them is best effort: a failed write is logged and never fails the download.
/// </summary>
public sealed class FacetCapturingStreamClient(IJobStreamClient inner, PipelineStore store, TimeProvider time, ILogger logger) : IJobStreamClient
{
    private const int Batch = 1000;

    public async IAsyncEnumerable<SourceRecord> ReadSnapshotAsync([EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var pending = new List<AdFacet>(Batch);
        await foreach (var record in inner.ReadSnapshotAsync(cancellationToken).ConfigureAwait(false))
        {
            if (record is AdSummary ad && AdFacet.From(ad) is { } facet)
            {
                pending.Add(facet);
                if (pending.Count >= Batch)
                {
                    await KeepAsync(pending, [], cancellationToken).ConfigureAwait(false);
                    pending.Clear();
                }
            }

            yield return record;
        }

        await KeepAsync(pending, [], cancellationToken).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<SourceRecord>> ReadChangesAsync(DateTimeOffset afterUtc, DateTimeOffset beforeUtc, CancellationToken cancellationToken)
    {
        var records = await inner.ReadChangesAsync(afterUtc, beforeUtc, cancellationToken).ConfigureAwait(false);
        var facets = records.OfType<AdSummary>().Select(AdFacet.From).OfType<AdFacet>().ToList();
        var removed = records.OfType<AdRemoval>().Select(r => r.Id).ToList();
        foreach (var chunk in facets.Chunk(Batch))
        {
            await KeepAsync(chunk, [], cancellationToken).ConfigureAwait(false);
        }

        await KeepAsync([], removed, cancellationToken).ConfigureAwait(false);
        return records;
    }

    private async Task KeepAsync(IReadOnlyList<AdFacet> facets, IReadOnlyList<string> removed, CancellationToken ct)
    {
        try
        {
            await store.UpsertFacetsAsync(facets, time.GetUtcNow(), ct).ConfigureAwait(false);
            await store.DeleteFacetsAsync(removed, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException or TimeoutException)
        {
            logger.LogWarning("Could not keep the facts of {Count} ads for the rules preview: {Message}", facets.Count + removed.Count, ex.Message);
        }
    }
}
