using System.Globalization;
using System.Text.Json;
using ArbetsWatch.Core.Filtering;
using ArbetsWatch.Core.Places;
using ArbetsWatch.Core.Presentation;
using ArbetsWatch.Core.Storage;
using ArbetsWatch.Core.Sync;

namespace ArbetsWatch.Web.Pipeline;

public sealed record PreviewSample(string Id, string Headline, string? Employer, string? Place, string Rule, string Reason);

public sealed record PreviewResult(
    int Days,
    int Evaluated,
    int Kept,
    int Dropped,
    int Duplicates,
    IReadOnlyList<(string Rule, int Count)> PerRule,
    int WouldChange,
    int AlreadyHandled,
    int AwaitingDetails,
    int NotYetCandidates,
    IReadOnlyList<PreviewSample> KeptSamples,
    IReadOnlyList<PreviewSample> DroppedSamples,
    EarlierEstimate Earlier,
    PreviewTotal Total);

/// <summary>
/// The period's ads that never entered the inbox (those a re-run would take in), decided with every rule on the facts
/// the mirror keeps for them. Only their text isn't known until a re-run fetches it.
/// </summary>
public sealed record EarlierEstimate(int Ads, int Kept, IReadOnlyList<(string Rule, int Count)> PerRule, IReadOnlyList<PreviewSample> DroppedSamples);

/// <summary>How many ads a search keeps (an ad several searches keep counts in each).</summary>
public sealed record SearchCount(string Id, string Name, int Kept);

/// <summary>What a bring-in did: ads decided again, ads taken in, and how many of those were queued first.</summary>
public sealed record BringInResult(int Changed, int Added, int Likely, DateTimeOffset StartedUtc)
{
    public void Deconstruct(out int changed, out int added)
    {
        changed = Changed;
        added = Added;
    }
}

/// <summary>The last bring-in, and how many of its ads (and of its likely matches) still wait for their text.</summary>
public sealed record BringInProgress(DateTimeOffset StartedUtc, int Days, int Changed, int Added, int Likely, int Left, int LikelyLeft);

internal sealed record BringInMark(long StartedMs, int Days, int Changed, int Added, int Likely);

/// <summary>
/// Every ad of the period at once, each counted once: those decided in the pipeline, those waiting for details and
/// those a re-run would add. <see cref="Kept"/> is what saving and re-running keeps; <see cref="Unsure"/> of them pass
/// only because a rule couldn't be checked yet (their occupation isn't known, or their text isn't fetched), so the true
/// number lies between <c>Kept - Unsure</c> and <c>Kept</c>.
/// </summary>
public sealed record PreviewTotal(
    int Ads,
    int Kept,
    int Unsure,
    int Dropped,
    int Duplicates,
    IReadOnlyList<(string Rule, int Count)> PerRule,
    IReadOnlyList<SearchCount> PerSearch,
    int FactsUnknown,
    int TextUnknown,
    IReadOnlyList<PreviewSample> KeptSamples);

/// <summary>
/// Runs the pipeline: takes new ads from the cache after each refresh, fetches their details, decides them with the
/// saved profile, returns expired leases, flags ads that are no longer published, prunes by the retention policy and
/// pauses intake when the disk runs low. One pass at a time; <see cref="RunOnceAsync"/> is the whole pass.
/// </summary>
public sealed class PipelineService : IAsyncDisposable
{
    /// <summary>Each look at the cache reaches back this far: a sighting is stamped when its commit starts.</summary>
    public static readonly TimeSpan FeedOverlap = TimeSpan.FromMinutes(1);

    public const int FeedBatch = 2000;
    public const int DetailsPerPass = 25;

    private static readonly TimeSpan PassInterval = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan PublicationCheckEvery = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan PruneEvery = TimeSpan.FromHours(24);

    private readonly AdStore _cache;
    private readonly PlaceCatalog _places;
    private readonly IAdFactsSource _facts;
    private readonly TimeProvider _time;
    private readonly IDiskSpace _disk;
    private readonly long _minFreeBytes;
    private readonly ILogger _logger;
    private readonly RefreshCoordinator? _coordinator;
    private readonly SemaphoreSlim _pass = new(1, 1);
    private readonly CancellationTokenSource _stopping = new();
    private readonly TimeSpan _detailsSpacing;
    private DateTimeOffset _lastPublicationCheck = DateTimeOffset.MinValue;
    private Task? _loop;
    private TaskCompletionSource _wake = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public PipelineService(
        PipelineStore store,
        AdStore cache,
        PlaceCatalog places,
        IAdFactsSource facts,
        TimeProvider time,
        StorageLayout layout,
        IDiskSpace disk,
        long minFreeBytes,
        ILogger logger,
        RefreshCoordinator? coordinator = null,
        TimeSpan? detailsSpacing = null)
    {
        Store = store;
        _cache = cache;
        _places = places;
        _facts = facts;
        _time = time;
        Layout = layout;
        _disk = disk;
        _minFreeBytes = minFreeBytes;
        _logger = logger;
        _coordinator = coordinator;
        _detailsSpacing = detailsSpacing ?? TimeSpan.FromMilliseconds(250);
        if (coordinator is not null)
        {
            coordinator.DataChanged += (_, _) => Wake();
        }
    }

    public PipelineStore Store { get; }

    public StorageLayout Layout { get; }

    public PlaceCatalog Places => _places;

    public AdStore Cache => _cache;

    /// <summary>True while free space is below the limit: intake and cache downloads are paused.</summary>
    public bool LowDisk { get; private set; }

    public long? FreeBytes { get; private set; }

    public long MinFreeBytes => _minFreeBytes;

    public void Start() => _loop ??= Task.Run(LoopAsync);

    /// <summary>Asks for a pass soon (after a refresh committed, or a profile was saved).</summary>
    public void Wake() => _wake.TrySetResult();

    public async ValueTask DisposeAsync()
    {
        await _stopping.CancelAsync().ConfigureAwait(false);
        if (_loop is not null)
        {
            try
            {
                await _loop.ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
            }
        }

        _stopping.Dispose();
        _pass.Dispose();
    }

    private async Task LoopAsync()
    {
        while (!_stopping.IsCancellationRequested)
        {
            try
            {
                await RunOnceAsync(_stopping.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (_stopping.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                // A pass failing (a locked file, a full disk) must not end the loop; the next pass tries again.
                _logger.LogError(ex, "Pipeline pass failed");
            }

            var wake = _wake;
            using var delay = CancellationTokenSource.CreateLinkedTokenSource(_stopping.Token);
            await Task.WhenAny(wake.Task, Task.Delay(PassInterval, _time, delay.Token)).ConfigureAwait(false);
            await delay.CancelAsync().ConfigureAwait(false);
            if (wake.Task.IsCompleted)
            {
                _wake = new(TaskCreationOptions.RunContinuationsAsynchronously);
            }
        }
    }

    /// <summary>One pass: disk check, leases, intake, details, publication, retention.</summary>
    public async Task RunOnceAsync(CancellationToken ct = default)
    {
        await _pass.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            CheckDisk();
            var now = _time.GetUtcNow();
            await Store.ExpireLeasesAsync(now, ct).ConfigureAwait(false);
            if (!LowDisk)
            {
                await FeedAsync(ct).ConfigureAwait(false);
                await FetchDetailsAsync(ct).ConfigureAwait(false);
            }

            if (now - _lastPublicationCheck >= PublicationCheckEvery)
            {
                await CheckPublicationAsync(now, ct).ConfigureAwait(false);
                _lastPublicationCheck = now;
            }

            var lastPrune = await Store.GetMetaAsync(MetaKeys.LastPruneUtc, ct).ConfigureAwait(false);
            if (!long.TryParse(lastPrune, NumberStyles.None, CultureInfo.InvariantCulture, out var ms) || now - PipelineStore.FromMs(ms) >= PruneEvery)
            {
                await Store.PruneFacetsAsync(now, ct).ConfigureAwait(false);
                var done = await Store.PruneAsync(await Store.GetRetentionAsync(ct).ConfigureAwait(false), now, includeUnexported: false, ct).ConfigureAwait(false);
                if (done.Total > 0 || done.HeldBackUnexported > 0)
                {
                    _logger.LogInformation("Retention removed {Rows} ads nobody acted on; {Held} wait for an export first",
                        done.Total, done.HeldBackUnexported);
                }
            }
        }
        finally
        {
            _pass.Release();
        }
    }

    // ---- Disk -------------------------------------------------------------------------------------------

    /// <summary>
    /// Pauses intake below the limit, and the cache's downloads with it (a snapshot passes through staging and needs
    /// room), so nothing fails half-written. Resumes once there is 20 % more than the limit again.
    /// </summary>
    public void CheckDisk()
    {
        FreeBytes = _disk.FreeBytes(Layout.DataDirectory);
        var wasLow = LowDisk;
        LowDisk = FreeBytes is { } free && (wasLow ? free < _minFreeBytes * 6 / 5 : free < _minFreeBytes);
        if (LowDisk != wasLow)
        {
            _coordinator?.SetPaused(LowDisk);
            if (LowDisk)
            {
                _logger.LogWarning("Low disk: {Free} MB free, below {Limit} MB. Intake and downloads are paused", FreeBytes / 1048576, _minFreeBytes / 1048576);
            }
            else
            {
                _logger.LogInformation("Disk space is back ({Free} MB free); intake resumes", FreeBytes / 1048576);
            }
        }
    }

    // ---- Profile ----------------------------------------------------------------------------------------

    public async Task<(ProfileVersion Version, WatchProfile Profile)?> CurrentProfileAsync(CancellationToken ct = default)
    {
        if (await Store.GetProfileAsync(ct).ConfigureAwait(false) is not { } version)
        {
            return null;
        }

        // Stored profiles were checked when saved; a place removed from the bundled catalogue since then is a real error.
        return WatchProfile.TryParse(version.Json, _places, out var profile, out var error)
            ? (version, profile)
            : throw new InvalidOperationException($"The saved profile version {version.Version} no longer reads: {error}");
    }

    public Func<Candidate, RepostLookup, RuleDecision> Decider(WatchProfile profile) =>
        (candidate, reposts) => RuleEngine.Evaluate(profile, candidate.ToRuleInput(), _places, reposts);

    // ---- Intake -----------------------------------------------------------------------------------------

    /// <summary>
    /// Takes the ads the cache first saw since the cursor that match the profile's places and working hours. Before the
    /// first profile is saved there is no cursor and nothing is fed; a different cache (reset, restore) restarts the watch
    /// from now, so its freshly stamped ads are baseline. Inserting is idempotent, so the overlap never duplicates.
    /// </summary>
    public async Task<int> FeedAsync(CancellationToken ct = default)
    {
        if (await CurrentProfileAsync(ct).ConfigureAwait(false) is not { } current ||
            !(await _cache.ReadSyncStateAsync(ct).ConfigureAwait(false)).BaselineEstablished)
        {
            return 0;
        }

        var now = _time.GetUtcNow();
        var cacheId = await AdsApi.GetOrCreateCacheIdAsync(_cache).ConfigureAwait(false);
        var knownCache = await Store.GetMetaAsync(MetaKeys.CacheId, ct).ConfigureAwait(false);
        if (knownCache != cacheId)
        {
            await Store.SetMetaAsync(MetaKeys.CacheId, cacheId, ct).ConfigureAwait(false);
            if (knownCache is not null)
            {
                await Store.SetMetaAsync(MetaKeys.FeederCursor, PipelineStore.Invariant(PipelineStore.Ms(now)), ct).ConfigureAwait(false);
                await Store.SetMetaAsync(MetaKeys.FeederFloor, PipelineStore.Invariant(PipelineStore.Ms(now)), ct).ConfigureAwait(false);
                _logger.LogInformation("The ad cache was replaced; watching for new ads starts again from now");
                return 0;
            }
        }

        if (!long.TryParse(await Store.GetMetaAsync(MetaKeys.FeederCursor, ct).ConfigureAwait(false), NumberStyles.None, CultureInfo.InvariantCulture, out var cursorMs))
        {
            return 0;
        }

        var cursor = PipelineStore.FromMs(cursorMs);
        var since = Max(cursor - FeedOverlap, await FloorAsync(cursor, ct).ConfigureAwait(false));
        var sightings = await _cache.QueryFirstSeenSinceAsync(current.Profile.ToFilter(), now, since, FeedBatch + 1, cancellationToken: ct)
            .ConfigureAwait(false);
        var next = sightings.Count > FeedBatch ? sightings[FeedBatch - 1].FirstSeenUtc : now;

        var known = await Store.KnownIdsAsync([.. sightings.Take(FeedBatch).Select(s => s.Id)], ct).ConfigureAwait(false);
        var fresh = sightings.Take(FeedBatch).Where(s => !known.Contains(s.Id)).Select(s => s.Id).ToList();
        var inserted = 0;
        foreach (var chunk in fresh.Chunk(500))
        {
            var rows = await _cache.QuerySummariesAsync(chunk, now, ct).ConfigureAwait(false);
            inserted += await Store.InsertCandidatesAsync([.. rows.Select(ToNewCandidate)], "feed", now, ct).ConfigureAwait(false);
        }

        if (next > cursor)
        {
            await Store.SetMetaAsync(MetaKeys.FeederCursor, PipelineStore.Invariant(PipelineStore.Ms(next)), ct).ConfigureAwait(false);
        }

        if (inserted > 0)
        {
            _logger.LogInformation("{Count} new ads entered the pipeline", inserted);
        }

        return inserted;
    }

    /// <summary>
    /// The first sighting the feeder may take. When the rules were saved before the cache's first snapshot finished, that
    /// snapshot's ads carry a first sighting after the cursor although they are the baseline, not new: everything the
    /// cache held when the feeder first saw the baseline is excluded. Decided once and kept.
    /// </summary>
    private async Task<DateTimeOffset> FloorAsync(DateTimeOffset cursor, CancellationToken ct)
    {
        if (long.TryParse(await Store.GetMetaAsync(MetaKeys.FeederFloor, ct).ConfigureAwait(false), NumberStyles.None, CultureInfo.InvariantCulture, out var ms))
        {
            return PipelineStore.FromMs(ms + 1);
        }

        // A snapshot stamps all its ads with the instant it was activated, and nothing commits while it loads: the
        // earliest sighting since it started is that instant. (Not the cache's last success, which every later poll moves on.)
        var sync = await _cache.ReadSyncStateAsync(ct).ConfigureAwait(false);
        var floor = DateTimeOffset.UnixEpoch;
        if (sync.LastSnapshotUtc is { } snapshotStart && snapshotStart >= cursor - FeedOverlap)
        {
            var first = await _cache.QueryFirstSeenSinceAsync(AdFilter.Default, _time.GetUtcNow(), snapshotStart, 1, cancellationToken: ct).ConfigureAwait(false);
            floor = first.Count > 0 ? first[0].FirstSeenUtc : sync.LastSuccessUtc ?? floor;
        }

        await Store.SetMetaAsync(MetaKeys.FeederFloor, PipelineStore.Invariant(PipelineStore.Ms(floor)), ct).ConfigureAwait(false);
        return floor == DateTimeOffset.UnixEpoch ? floor : floor.AddMilliseconds(1);
    }

    private static DateTimeOffset Max(DateTimeOffset a, DateTimeOffset b) => a > b ? a : b;

    /// <summary>Fetches details for due candidates, one at a time, and decides each one as its details arrive.</summary>
    public async Task<int> FetchDetailsAsync(CancellationToken ct = default)
    {
        if (await CurrentProfileAsync(ct).ConfigureAwait(false) is not { } current)
        {
            return 0;
        }

        var decide = Decider(current.Profile);
        var due = await Store.DueForDetailsAsync(_time.GetUtcNow(), DetailsPerPass, ct).ConfigureAwait(false);
        var done = 0;
        foreach (var id in due)
        {
            var result = await _facts.GetAsync(id, ct).ConfigureAwait(false);
            var now = _time.GetUtcNow();
            if (result.Status == AdFactsStatus.Found && result.Facts is { } facts)
            {
                await Store.CompleteDetailsAsync(id, facts, decide, current.Version.Version, now, ct).ConfigureAwait(false);
                done++;
            }
            else if (await Store.DetailsAttemptFailedAsync(id, now, ct).ConfigureAwait(false))
            {
                // JobSearch never had it: decide on what the cache knows, and say so in the reason.
                await Store.CompleteDetailsAsync(id, null, decide, current.Version.Version, now, ct).ConfigureAwait(false);
                done++;
            }

            if (_detailsSpacing > TimeSpan.Zero)
            {
                await Task.Delay(_detailsSpacing, _time, ct).ConfigureAwait(false);
            }
        }

        return done;
    }

    /// <summary>Flags open candidates the cache no longer holds as published (removed or past their last day).</summary>
    public async Task CheckPublicationAsync(DateTimeOffset now, CancellationToken ct = default)
    {
        if (!(await _cache.ReadSyncStateAsync(ct).ConfigureAwait(false)).BaselineEstablished)
        {
            return;
        }

        var open = await Store.ListOpenIdsAsync(ct).ConfigureAwait(false);
        var published = new HashSet<string>(StringComparer.Ordinal);
        foreach (var chunk in open.Chunk(200))
        {
            published.UnionWith(await _cache.FilterPublishedAsync(chunk, now, ct).ConfigureAwait(false));
        }

        await Store.MarkPublicationAsync(open, published, now, ct).ConfigureAwait(false);
    }

    /// <summary>"Prepare papers" on an ad from the full list. False when the cache has no current ad with that ID.</summary>
    public async Task<ActionResult?> PrepareFromListAsync(string id, CancellationToken ct = default)
    {
        var now = _time.GetUtcNow();
        if ((await _cache.QuerySummariesAsync([id], now, ct).ConfigureAwait(false)).FirstOrDefault() is not { } row)
        {
            return null;
        }

        var result = await Store.PrepareFromListAsync(ToNewCandidate(row), now, ct).ConfigureAwait(false);
        Wake();
        return result;
    }

    // ---- Preview and re-run -----------------------------------------------------------------------------

    /// <summary>
    /// What <paramref name="draft"/> would decide for the ads of the last <paramref name="days"/> days, without changing
    /// anything, through the same rule function as intake and re-run. Ads with details are decided exactly as the re-run
    /// decides them. Ads still waiting for details, and the mirror's ads a re-run would add, are decided on the facts the
    /// mirror keeps (occupation, employment, organisation number, requirements), with the same repost lookup; only their
    /// text is unknown until it is fetched, and the answer says how many kept ads hang on that.
    /// </summary>
    public async Task<PreviewResult> PreviewAsync(WatchProfile draft, int days, CancellationToken ct = default)
    {
        var now = _time.GetUtcNow();
        var since = now.AddDays(-days);
        var evaluated = await Store.EvaluateAsync(since, Decider(draft), ct).ConfigureAwait(false);

        var reevaluable = evaluated.Where(e => e.Candidate.State is States.New or States.Filtered or States.Duplicate && e.Candidate.CorrectedUtc is null).ToList();
        var wouldChange = reevaluable.Count(e => StateFor(e.Decision) != e.Candidate.State);
        var awaiting = (await Store.CountStatesAsync(ct).ConfigureAwait(false))[States.Pending];

        // Not decided yet: waiting for details, or not in the pipeline at all. Both are decided on the mirror's facts.
        var pending = await Store.ListPendingAsync(since, ct).ConfigureAwait(false);
        var missing = await CacheAdsNotInPipelineAsync(draft.ToFilter(), since, now, ct).ConfigureAwait(false);
        var facets = await Store.GetFacetsAsync([.. pending.Select(c => c.Id), .. missing.Select(r => r.Ad.Id)], ct).ConfigureAwait(false);
        var undecided = pending
            .Select(c => (Sample: new PreviewSample(c.Id, c.Headline, c.Employer, c.Place, string.Empty, string.Empty), Input: c.ToRuleInput(), Earlier: false))
            .Concat(missing.Select(r => (Sample: new PreviewSample(r.Ad.Id, r.Ad.Headline, r.Ad.Employer, DisplayText.Place(r.Ad), string.Empty, string.Empty),
                Input: ToNewCandidate(r).ToRuleInput(), Earlier: true)))
            .Select(u => u with
            {
                Input = u.Input with { Facts = facets.TryGetValue(u.Input.Id, out var f) ? f.ToFacts(u.Input.Headline, u.Input.Employer) : null },
            })
            .OrderBy(u => u.Input.When).ThenBy(u => u.Input.Id, StringComparer.Ordinal)
            .ToList();

        // Repost detection sees the stored fingerprints and, as a re-run would record them one by one, these ads' own.
        var extra = undecided
            .Where(u => u.Input.Facts?.OrgNumber is not null)
            .Select(u => (u.Input.Id, Org: u.Input.Facts!.OrgNumber!, Key: RuleEngine.HeadlineKey(u.Input.Headline), At: u.Input.When))
            .ToLookup(x => (x.Org, x.Key));
        var decided = await Store.WithRepostsAsync(stored =>
        {
            RepostLookup lookup = (adId, org, key, from, when) =>
            {
                var mine = extra[(org, key)]
                    .Where(x => x.Id != adId && x.At >= from && (x.At < when || (x.At == when && string.CompareOrdinal(x.Id, adId) < 0)))
                    .OrderBy(x => x.At).ThenBy(x => x.Id, StringComparer.Ordinal)
                    .Select(x => new RepostMatch(x.Id, x.At))
                    .FirstOrDefault();
                var theirs = stored(adId, org, key, from, when);
                return mine is null ? theirs
                    : theirs is null ? mine
                    : theirs.When < mine.When || (theirs.When == mine.When && string.CompareOrdinal(theirs.AdId, mine.AdId) < 0) ? theirs : mine;
            };
            return undecided.Select(u => (u.Sample, u.Input, u.Earlier, Decision: RuleEngine.Evaluate(draft, u.Input, _places, lookup))).ToList();
        }, ct).ConfigureAwait(false);

        var earlier = decided.Where(d => d.Earlier).ToList();
        var estimate = new EarlierEstimate(
            earlier.Count,
            earlier.Count(e => e.Decision.Kept),
            PerRule(earlier.Select(e => e.Decision)),
            [.. earlier.Where(e => !e.Decision.Kept).OrderByDescending(e => e.Input.When).Take(15)
                .Select(e => e.Sample with { Rule = e.Decision.Rule, Reason = e.Decision.Reason })]);

        var all = evaluated.Select(e => (When: e.Candidate.PublishedUtc ?? e.Candidate.FirstSeenUtc ?? e.Candidate.AddedUtc, Sample: Sample(e), e.Decision))
            .Concat(decided.Select(d => (When: d.Input.When, Sample: d.Sample with { Rule = d.Decision.Rule, Reason = d.Decision.Reason }, d.Decision)))
            .ToList();
        var total = new PreviewTotal(
            all.Count,
            all.Count(a => a.Decision.Kept),
            all.Count(a => a.Decision.Kept && a.Decision.Unsure),
            all.Count(a => a.Decision.Verdict == Verdict.Dropped),
            all.Count(a => a.Decision.Verdict == Verdict.Duplicate),
            PerRule(all.Select(a => a.Decision)),
            [.. draft.Searches.Select(s => new SearchCount(s.Id, s.Name, all.Count(a => a.Decision.Kept && a.Decision.Matched.Any(m => m.Id == s.Id))))],
            decided.Count(d => d.Input.Facts is null),
            decided.Count(d => d.Input.Facts is not null),
            [.. all.Where(a => a.Decision.Kept).OrderByDescending(a => a.When).Take(12).Select(a => a.Sample)]);

        return new PreviewResult(
            days,
            evaluated.Count,
            evaluated.Count(e => e.Decision.Kept),
            evaluated.Count(e => e.Decision.Verdict == Verdict.Dropped),
            evaluated.Count(e => e.Decision.Verdict == Verdict.Duplicate),
            PerRule(evaluated.Select(e => e.Decision)),
            wouldChange,
            evaluated.Count - reevaluable.Count,
            awaiting,
            missing.Count,
            [.. evaluated.Where(e => e.Decision.Kept).OrderByDescending(e => e.Candidate.PublishedUtc).Take(12).Select(Sample)],
            [.. all.Where(a => !a.Decision.Kept).OrderByDescending(a => a.When).Take(25).Select(a => a.Sample)],
            estimate,
            total);
    }

    private static List<(string Rule, int Count)> PerRule(IEnumerable<RuleDecision> decisions)
    {
        var list = decisions.Where(d => !d.Kept).ToList();
        return [.. RuleEngine.Rules.Select(r => (r.Id, list.Count(d => d.Rule == r.Id))).Where(r => r.Item2 > 0)];
    }


    /// <summary>
    /// The explicit backfill ("bring in"): decides again the untouched candidates of the last <paramref name="days"/> days
    /// with the saved profile, and adds the cache's ads from that window that match its places but were never candidates
    /// (their details are fetched, then they are decided like new ads). The added ads that the mirror's facts say would
    /// be kept, or whose facts are unknown, are queued for details first, so To review fills before the rest is read;
    /// every ad is still decided on its fetched details, exactly as before. The start and counts are kept for progress.
    /// </summary>
    public async Task<BringInResult> RerunAsync(int days, CancellationToken ct = default)
    {
        var now = _time.GetUtcNow();
        if (await CurrentProfileAsync(ct).ConfigureAwait(false) is not { } current)
        {
            return new BringInResult(0, 0, 0, now);
        }

        var since = now.AddDays(-days);
        var changed = await Store.ReevaluateAsync(since, Decider(current.Profile), current.Version.Version, now, ct).ConfigureAwait(false);
        var missing = await CacheAdsNotInPipelineAsync(current.Profile.ToFilter(), since, now, ct).ConfigureAwait(false);
        var facets = await Store.GetFacetsAsync([.. missing.Select(r => r.Ad.Id)], ct).ConfigureAwait(false);
        var likely = new HashSet<string>(StringComparer.Ordinal);
        foreach (var row in missing)
        {
            var input = ToNewCandidate(row).ToRuleInput();
            if (!facets.TryGetValue(row.Ad.Id, out var facet) ||
                RuleEngine.Evaluate(current.Profile, input with { Facts = facet.ToFacts(input.Headline, input.Employer) }, _places, NoReposts).Kept)
            {
                likely.Add(row.Ad.Id);
            }
        }

        var added = await Store.InsertCandidatesAsync([.. missing.Select(ToNewCandidate)], "backfill", now,
            ad => likely.Contains(ad.Id) ? now - LikelyFirst : now, ct).ConfigureAwait(false);
        var result = new BringInResult(changed, added, likely.Count, now);
        await Store.SetMetaAsync(MetaKeys.LastBringIn, JsonSerializer.Serialize(new BringInMark(PipelineStore.Ms(now), days, changed, added, likely.Count)), ct)
            .ConfigureAwait(false);
        Wake();
        return result;
    }

    /// <summary>The last bring-in and how far its fetching has come, or null when there has been none.</summary>
    public async Task<BringInProgress?> BringInProgressAsync(CancellationToken ct = default)
    {
        BringInMark? mark;
        try
        {
            mark = await Store.GetMetaAsync(MetaKeys.LastBringIn, ct).ConfigureAwait(false) is { } text ? JsonSerializer.Deserialize<BringInMark>(text) : null;
        }
        catch (JsonException)
        {
            mark = null;
        }

        if (mark is null)
        {
            return null;
        }

        var started = PipelineStore.FromMs(mark.StartedMs);
        var (left, likelyLeft) = await Store.BringInLeftAsync(started, ct).ConfigureAwait(false);
        return new BringInProgress(started, mark.Days, mark.Changed, mark.Added, mark.Likely, left, likelyLeft);
    }

    /// <summary>
    /// Opening an ad whose text hasn't been fetched moves it to the front of the queue and wakes the loop; the usual pace
    /// still applies. False when it isn't waiting for details.
    /// </summary>
    public async Task<bool> HurryDetailsAsync(string id, CancellationToken ct = default)
    {
        var waiting = await Store.HurryDetailsAsync(id, _time.GetUtcNow() - HurriedFirst, ct).ConfigureAwait(false);
        if (waiting)
        {
            Wake();
        }

        return waiting;
    }

    /// <summary>How far ahead of other ads a bring-in queues its likely matches, and an opened ad goes ahead of those.</summary>
    private static readonly TimeSpan LikelyFirst = TimeSpan.FromDays(1);
    private static readonly TimeSpan HurriedFirst = TimeSpan.FromDays(2);

    private static RepostMatch? NoReposts(string adId, string org, string key, DateTimeOffset from, DateTimeOffset when) => null;

    private async Task<List<AdRow>> CacheAdsNotInPipelineAsync(AdFilter filter, DateTimeOffset since, DateTimeOffset now, CancellationToken ct)
    {
        var rows = new List<AdRow>();
        AdCursor? cursor = null;
        while (rows.Count < 10_000)
        {
            var page = await _cache.QueryPageAsync(filter, now, 500, cursor, cancellationToken: ct).ConfigureAwait(false);
            rows.AddRange(page.Where(r => r.Ad.PublishedUtc >= since));
            if (page.Count < 500 || page[^1].Ad.PublishedUtc is not { } last || last < since)
            {
                break;
            }

            cursor = new AdCursor(page[^1].Ad.PublishedUtc, page[^1].Ad.Id);
        }

        var known = await Store.KnownIdsAsync([.. rows.Select(r => r.Ad.Id)], ct).ConfigureAwait(false);
        return [.. rows.Where(r => !known.Contains(r.Ad.Id))];
    }

    private static string StateFor(RuleDecision decision) => decision.Verdict switch
    {
        Verdict.Kept => States.New,
        Verdict.Duplicate => States.Duplicate,
        _ => States.Filtered,
    };

    private static PreviewSample Sample((Candidate Candidate, RuleDecision Decision) e) =>
        new(e.Candidate.Id, e.Candidate.Headline, e.Candidate.Employer, e.Candidate.Place, e.Decision.Rule, e.Decision.Reason);

    internal static NewCandidate ToNewCandidate(AdRow row) => new(
        row.Ad.Id,
        row.Ad.Headline,
        row.Ad.Employer,
        AdLinkPolicy.Resolve(row.Ad.Id, row.Ad.Url)?.GetLeftPart(UriPartial.Path),
        row.Ad.CountryId,
        row.Ad.RegionId,
        row.Ad.MunicipalityId,
        DisplayText.Place(row.Ad),
        row.Ad.WorktimeId,
        DisplayText.Worktime(row.Ad),
        row.Ad.PublishedUtc,
        row.Ad.LastPublicationUtc,
        row.FirstSeenUtc);
}
