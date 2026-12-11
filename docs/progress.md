# Progress

Status of the milestones in `AGENTS.md`, with the validation that was actually run.

| Milestone | Status |
|---|---|
| M0 — Contracts | Done |
| M1 — Foundation | Done |
| M2 — Persistence | Done |
| M3 — Bootstrap | Done |
| M4 — Monitoring | Done |
| M5 — Usable UI | Done |
| M6 — Desktop release | In progress: real sleep/resume, a DPI change and the tray menu still need a manual check |
| M7 — Releases and in-app updates | Done (first real release pending) |

## M0 — Contracts

`docs/api-contracts.md` records the live probes and source reading from 2026-10-06: snapshot size (449 MB, 40,844 ads, 68 s), Stockholm query semantics with explicit offsets, whole-second inclusive bounds, removal shape and nightly removals, tombstones visible after 11 months, no rate-limit headers. Sanitized fixtures are in `tests/ArbetsWatch.Core.Tests/Fixtures`. Open questions are listed at the end of that document.

## M1 — Foundation

- Solution `ArbetsWatch.slnx`: Core, Desktop (empty window), Core tests, `tools/TaxonomyExport`.
- SDK pinned in `global.json`; central package versions; NuGet lock files committed; nullable and warnings-as-errors on.
- `places.json` generated from taxonomy version 31: 21 regions, 290 municipalities, codes as strings.
- Core: `PlaceCatalog`, `SwedishTime`, `AdRecordParser`, shared `AdFilter`/`AdMatcher`/`AdFilterSql`.
- CI: `build-test-windows`, `core-tests-linux`, `format`, actions pinned to release commit SHAs.

Validation run locally on Windows 11:

```text
dotnet run --project tools/TaxonomyExport          → 21 regions, 290 municipalities, version 31
dotnet restore ArbetsWatch.slnx --locked-mode      → ok
dotnet build ArbetsWatch.slnx                      → 0 warnings, 0 errors
dotnet test ArbetsWatch.slnx                       → 41 passed
dotnet format ArbetsWatch.slnx --verify-no-changes → ok
```

CI on GitHub (`PantaKoda/arbets-watch`, PR #2): `build-test-windows`, `core-tests-linux` and `format` passed after the `win-x64` RID fix for the publish step. SDK pinned to 10.0.401 with `latestPatch`, so analyzer and format rules move only with a deliberate SDK bump.

Review fixes: All Sweden includes ads without a country; `AdFilterSql` is two-valued and composable (negation and two filters per command are tested); an active ad without `timestamp` is applied as the newest state instead of being ordered by its publication date; unreadable `removed_date` text is kept; ambiguous removal dates take the later instant.

## M2 — Persistence

- Schema v1 (`PRAGMA user_version`): `ad_summary`, `ad_state`, `sync_state`, `preferences`, `snapshot_staging`; instants as Unix ms, source text kept.
- `AdStore`: single writer, WAL, every operation off the caller's thread. `CommitBatchAsync` applies a batch, expiry and pruning, and the checkpoint in one transaction. Snapshot staging and activation (used in M3) keep read state and preserve newer live states.
- `SourceOrder`: incoming states strictly older than the stored one are rejected; ad vs ad in milliseconds, anything involving a removal in whole seconds; ties apply.
- Unread is decided once, when an ID is first seen after the baseline, from the filter in effect then. Edits, re-publication, filter expansion and re-matching never create unread markers.
- `AppPreferences` (filter, interval 1–60 min, window, theme, transparency, always-on-top, pause) stored as one JSON value; unreadable values fall back to defaults. `AppPaths` resolves the per-platform data directory.

Review fixes (PR #3): `ad_state.first_seen_utc` is the first sighting *as an ad* (null while an ID is known only from a removal), so an ID first seen as a removal still becomes unread when it appears; a completed snapshot is authoritative for membership (a re-published ad with an older timestamp is restored); activation refuses a snapshot with fewer than half the cached ads (`SnapshotRejectedException`, cache and checkpoint kept); expired ads never become unread on activation; `synchronous = NORMAL` is set on every connection; a stored filter without worktime falls back to all categories.

Validation (local, temporary SQLite files): restart persistence, rollback on failure and cancellation, identical replay, older-state rejection, removal tie, unknown-ID removal, re-publication, unread rules, filter expansion, location change, mark-matching-read scope, expiry without removal, empty interval, 90-day pruning, newer-schema refusal, preferences round trip.

```text
dotnet build ArbetsWatch.slnx  → 0 warnings, 0 errors
dotnet test ArbetsWatch.slnx   → 66 passed
dotnet format --verify-no-changes → ok
```

## M3 — Bootstrap

- `JobStreamClient`: `application/jsonl`, line-by-line parsing, explicit-offset query bounds, a 2-minute read-stall watchdog, and failures classified as transient, rate-limited (`Retry-After`) or permanent (4xx).
- `RequestGate`: one shared minimum spacing (60 s) and server back-off for every request.
- `SyncEngine.LoadSnapshotAsync`: captures the start before requesting, stages in 2,000-row transactions, replays `[start − 5 min, now − 2 min]` into staging (older states never overwrite newer ones; removals become tombstones), then activates and checkpoints atomically. `PollIntervalAsync` requests one bounded interval and commits it with its checkpoint.
- Snapshot policy: first start, time-adapter change, gap over 7 days, or weekly reconciliation.
- Review fixes (PR #4): valid JSON that isn't an ad fails as `InvalidData` (not retried like a transient error); the stall watchdog runs only while waiting for the network, not while staging writes run; corrupt compressed data is classified; connectivity failures are flagged (`IsConnectivity`); a completed download whose replay or activation failed is reused for 30 minutes instead of downloading ~450 MB again.
- `PollIntervalAsync` (interval clamp, nothing due, unchanged checkpoint on failure, `Retry-After` deferral) is exercised by the M4 tests, not here.

Validation:

- Unit tests with a fake HTTP handler (request shape and offset encoding, status mapping, truncated record, dropped connection, stall, caller cancellation) and a fake JobStream (first baseline, interrupted snapshot after 4,000 staged rows leaves the old cache and checkpoint, edits/removals/older states during the download, reconciliation keeps read state and marks new IDs).
- Live measurement through Core (Release, Windows 11): 40,849 ads in 73.4 s, peak working set 79 MB, database 31 MB, all-Sweden query 318 ms. Details in `docs/api-contracts.md`.

```text
dotnet test ArbetsWatch.slnx → 83 passed
```

## M4 — Monitoring

- `RefreshCoordinator`: one loop owns timer, manual refresh, resume, retry and startup; at most one mutation at a time. Requests arriving while a refresh runs are absorbed by it. Filter changes and "mark matching as read" wait for the running batch, so a batch is judged against one filter.
- Restart resumes the schedule from the last success instead of requesting immediately.
- Bounded catch-up: up to 16 gated requests per cycle, each interval at most 12 h; gaps over 7 days use a snapshot.
- Failures keep the cached list visible. Transient: 30 s doubling, capped at the poll interval, ±25 % jitter, never shorter than `Retry-After`. Rejected (4xx): automatic retries stop until a manual refresh. Status phases: Idle, LoadingSnapshot, Updating, Paused, Offline, Failed.
- Expiry is applied at every commit and at query time, so expired ads disappear without network access.
- Review fixes (PR #5): the coordinator's lock is held only around each commit (`CommitScope`), never across downloads, throttling waits or a whole catch-up, so filter changes and mark-read stay instant; the loop survives startup read failures, unexpected exceptions and failing event subscribers; jitter is applied before clamping to `Retry-After`; invalid data and rejected snapshots retry after at least 30 minutes; offline is detected from the client's connectivity flag (stalls and dropped connections included); background reconciliation snapshots are not shown as foreground; pausing stops a running catch-up between steps.

Validation: coordinator tests with a fake clock (startup snapshot, timer, coalesced manual refreshes, transient backoff window, permanent stop and manual recovery, pause/unpause, filter change during a running batch, 30-hour catch-up in three contiguous ≤ 12 h intervals, restart scheduling) and engine tests (autumn DST intervals with exact query strings, nothing requested before due, `Retry-After` deferring the shared gate without moving the checkpoint, gate spacing, sparse removal plus expiry in one poll).

```text
dotnet test ArbetsWatch.slnx → 97 passed
```

## M5 — Usable UI

- Borderless resizable window (620 × 760) in Repo Watch's HUD style: drag header with status pill, scan line only while you wait, filter bar, virtualized list, footer with counts, resize edges and grip. Light and dark themes.
- Places panel with search: tick a län for the whole län, or single kommuner; All of Sweden; summary such as "Göteborg, Mölndal, Hallands län". Ticking a kommun while All of Sweden is on switches to that choice.
- Worktime chips Heltid / Deltid / Ej angiven; at least one stays selected.
- Rows: two-line title, employer, place (or neutral label), worktime chip, Swedish publication time, unread dot, one-time glow for newly detected ads. Double-click, Enter or the row button opens the validated Platsbanken page and marks the ad read. "Mark these as read" clears only the current results.
- Updates arriving while you are scrolled down are held behind a "N new ads — show" pill; rows that left the results are dimmed until then.
- States: first download (with count), no data (retry), choose places, no matches, offline/failed notice with the last data kept.
- Settings panel: interval 1–60 min, pause, theme, transparency, always on top, data folder, quit, version and taxonomy version.
- Presentation rules live in Core (`AdLinkPolicy`, `PlaceSelection`, `DisplayText`) and are unit tested.

Validation on Windows 11 (Debug build, scratch data folder via `ARBETSWATCH_DATA_DIR`), driven through Windows UI Automation and captured with `PrintWindow` (window only):

- First start downloaded 40,859 ads in 78 s while showing the download state; the list then showed 40,633 Swedish ads newest first.
- Places search "teborg"/"ndal"/"Halland", ticking Göteborg, Mölndal and the whole Hallands län, then Deltid only: 621 ads from Göteborg, Mölndal and Kungsbacka (`docs/images/filtered-goteborg-molndal-halland-deltid.png`).
- Hide to tray, then a second launch exited with code 0 and showed the running window (one process).
- Quit from Settings logged "Stopped"; relaunch restored places, worktime, window bounds and the list without a new snapshot.
- Startup poll after more than 5 minutes; a manual refresh waited for the 60 s request spacing, then applied 17 records.
- Dark theme (`docs/images/list-dark.png`).

Review fixes (PR #6): "Mark these as read" clears exactly the rows shown (`AdStore.MarkReadAsync(ids)`), never held-back or newly committed ads; an unreadable database is moved aside only when SQLite reports it corrupt or not a database, never paired with old sidecar files, and any other open error stops with a message box and changes nothing (`StoreOpener`, tested; a leaked connection on a failed open was fixed too); a newer-version database also shows a message instead of exiting silently; filter changes reload the list immediately; read-state write failures show a notice instead of crashing; only a user close hides to the tray, so sign-out and shutdown close normally; resume detection is a tested `ResumeDetector` on `TimeProvider`; shutdown steps can't skip each other. Live: a garbage `arbetswatch.db` started fresh with the notice and the old file kept as `arbetswatch.db.unreadable-<time>`.

Not verified: opening an ad in the browser (not clicked, to avoid launching your browser), held updates while scrolled (no matching new ads arrived during the session), transparency on/off, high contrast and reduced motion.

```text
dotnet build ArbetsWatch.slnx → 0 warnings, 0 errors
dotnet test ArbetsWatch.slnx  → 118 passed
```

## M6 — Desktop release

- `scripts/publish-windows.ps1`: locked restore, Release build and tests, self-contained `win-x64` publish, ZIP and SHA-256. Core declares the `win-x64` RID so locked restore matches the publish (SQLite native assets).
- Tray: Show, Refresh now, Pause monitoring (checked state follows Settings), Settings, Quit; tooltip shows the status. Closing hides to the tray; without a tray, closing quits.
- Resume detection: a 30 s tick that finds a gap over 2 minutes requests a catch-up refresh.
- Window bounds restored per saved position and moved back onto a working area when unreachable.
- Transparency: acrylic/Mica/blur when available, surface only (text opaque); solid in high contrast, remote sessions, or when the platform grants none.
- Unreadable database files are moved aside and the app starts with an empty cache; a database from a newer version is never opened.

Validation on Windows 11:

```text
pwsh scripts/publish-windows.ps1 → 118 tests passed; ArbetsWatch-0.1.0-win-x64.zip, 73.4 MB (208 MB unpacked, 236 files)
```

- Published exe started with `PATH=C:\Windows\System32;C:\Windows` and no `DOTNET_ROOT`: runs (self-contained).
- Offline restart (only the app process pointed at a refused proxy): saved list shown immediately; the scheduled poll failed as "No connection to Arbetsförmedlingen. Showing saved ads."; retry scheduled with backoff; Quit logged "Stopped".
- Off-screen bounds: with saved bounds beyond both displays (x = 6000), the window opened at (1940, 100), at the right edge of the primary display. Windows clamps a start position outside every display onto the nearest display before the window opens, so ArbetsWatch's own recovery (which centers the window and now logs "was unreachable") did not need to run. The earlier (−6000, −6000) → (0, 0) result had the same cause.
- Two displays (2560×1440 primary, 1920×1080 to its right, both 96 DPI): the window moved onto the second display was saved there on Quit and reopened at the same place (2700, 150). Both displays have the same scaling, so this is not a DPI-change check.
- Transparent + dark theme: frosted surface with opaque text (captured).

Limitations and checks not performed:

- Real sleep/resume was not exercised (the machine was not put to sleep). `ResumeDetector` is unit-tested with a fake clock (a missed 30 s tick after an hour reports the gap), and the coordinator's catch-up after a 30 h gap is tested; the live path from a real suspend is unverified.
- A display-scaling (DPI) change was not exercised; both displays run at 96 DPI.
- The tray icon and its menu were not driven: UI Automation reaches only the taskbar button, not the notification-area icon. The app reports the tray as available.
- Manual check still needed: put the PC to sleep for a few minutes and wake it (expect `Resumed after … catching up` in the log and a refresh), change display scaling with the app open, and click each tray menu item.
- With transparency on, the blur also fills the 6 px margin outside the rounded frame.
- Not code-signed; no installer; Windows x64 only.

## M7 — Releases and in-app updates

Same design as Repo Watch (details and security notes in `docs/updates.md`):

- `.github/workflows/release.yml`: a `vX.Y.Z` tag on `main` matching `<Version>` builds, tests and packages with `scripts/publish-windows.ps1`, takes the notes from `CHANGELOG.md` (`scripts/release-notes.ps1`) and creates the GitHub release with the zip and `.sha256`. Actions pinned to release commit SHAs; only this job gets `contents: write`.
- Packaging: reproducible zip (ordinal entry order, commit timestamp, no symbols, English resources only; 47.7 MB) with a `release.json` marker (version, commit, files).
- Core `Updates`: `ReleaseClient` (anonymous GitHub releases, downloads only from this repository's release URLs, size limit, stall timeout), `UpdateService` (daily check, user-initiated install: checksum, staging in the data folder, manifest version check, hand-over), `UpdateApplier` (waits for the old process, moves the folder to `.previous`, copies, restarts; puts the previous version back on failure), `InstallInfo`.
- UI: UPDATE pill in the header, update window with plain-text notes, Install / Cancel / View on GitHub / Check again / Later, Settings → Check for updates, "Updated to X from Y" notice after the hand-over.
- CI now packages with the release script and uploads the zip.
- CI fix: the Windows job's locked publish failed (NU1004) on M1–M5 because Core lacked the `win-x64` RID; fixed on M1 and merged forward.

Validation on Windows 11:

```text
dotnet test ArbetsWatch.slnx → 154 passed (36 new: versions, policy, checksum files, notes text, release client, install flow with a real zip, folder swap)
```

- Real hand-over with release zips built by the script: 0.1.0 installed in a scratch `Programs\ArbetsWatch` and running; 0.1.1 staged in the data folder's `updates`; updater started with `--apply-update`; 0.1.0 quit → `Programs\ArbetsWatch` now 0.1.1, `ArbetsWatch.previous` holds 0.1.0, `logs\update.log` records it, 0.1.1 started from the install folder and showed "Updated to 0.1.1 from 0.1.0.", with the saved list intact.
- Check for updates from the installed 0.1.0 against the real repository: "Version 0.1.0 is the latest" (no releases yet).

Review fixes (PR #8): `UpdateService.Dispose` is idempotent and owned by `Program` only (every quit used to end in `ObjectDisposedException`); the release workflow is split so restore/build/tests run with a read-only token and no persisted credentials, and only a separate job with `contents: write` publishes; the hand-over never leaves nothing running (timeout restarts the installed version, a new version that can't start is rolled back), and restore steps retry; rollback paths are tested with real Windows file locks; the install precondition is checked after taking the gate (no leak), a busy gate says so, and staging is also cleaned after a failed hand-over; release notes are written outside the tree and the publish script refuses a dirty tree unless `-AllowDirty`.

Not yet verified: download of a real GitHub release asset (needs a published release) and the release workflow itself (runs on the first tag).

## Search (after v0.1.2)

Search box under the filters (Ctrl+F; Esc or × clears it), over titles and descriptions of the ads that pass the place and worktime filters. Design and measurements: `docs/api-contracts.md`, "Text search (local)".

- Core: `TextSearch` (parsing, folding, SQL and in-memory forms tested for equivalence); `AdSummary.Description` from `description.text`; schema 3 adds `ad_text`, its delete trigger and a staging column, and clears `last_snapshot_utc` so the next refresh fetches descriptions; titles of an existing cache are backfilled at start. `AdStore.QueryAsync(..., search)`; `ReclaimSpaceAsync` after each snapshot.
- UI: debounced (250 ms) search box; "Nothing matches “…”" state with Clear search, and a note while an upgraded cache still has titles only.

Validation on Windows 11:

```text
dotnet restore ArbetsWatch.slnx --locked-mode; build Release → 0 warnings
dotnet test → 222 passed (18 new in SearchTests: parsing, folding, SQL/memory equivalence, filters + search, updates/removal/expiry/snapshot keep the text in step, schema 2 upgrade, space reclaim)
dotnet format --verify-no-changes → clean
```

- Live, on copies of the real 0.1.2 database in a separate data folder (the installed app was not touched): the upgrade made "utvecklare" find compound titles at once (95 ads in the saved places); after the snapshot "kollektivavtal" (description-only) found 808 ads and "sjuksköterska natt" 9 (`docs/images/search-sjukskoterska-natt.png`); a nonsense term showed the empty state with the titles-only note; × cleared the search (3,993 ads again). Database 191 MB with an empty WAL after the snapshot.
- Not verified live: Ctrl+F and Esc (Windows refused to bring the test window to the foreground for synthetic keys).

## Saved ads (after v0.1.3)

Star an ad to keep it; a Saved tab lists them all. Requested by the user on 2026-10-09.

- Core: schema 4 adds `saved_ad`, a copy of the summary plus `saved_utc`. Triggers on `ad_summary` insert/update keep the copy current while the ad is published; removal, expiry, absence and the 90-day state pruning never touch it, so a saved ad stays (with its last known details) until the user removes it. `AdStore.SaveAsync` (current ads only; saving twice keeps the first time), `UnsaveAsync`, `QuerySavedAsync` (newest first, `IsPublished` from the cache and expiry), `CountSavedAsync`; `QueryAsync` rows carry `IsSaved`.
- UI: star button on each row (outline / gold filled, Ctrl+S on the selection), "All ads | Saved (N)" tabs; the Saved tab hides the filters and search, shows "No longer published" chips, removes un-starred rows at once, and has its own empty state.

Validation on Windows 11:

```text
dotnet test → 228 passed (6 new in SavedAdsTests: starring and filter independence, save order, copy follows changes and outlives removal/expiry/pruning, return after absence, unsave and restart, upgrade from schema 3)
```

- Live on a copy of the real 0.1.3 database (schema 3 → 4) in a separate data folder: starred three ads (gold stars, "Saved (3)", `docs/images/saved-stars.png`); the Saved tab listed them newest first; un-starring removed one; an ad made to expire in the copy showed "No longer published" and stayed saved; removing the rest showed the empty state.
- Not verified live: Ctrl+S (synthetic keys can't reach a background test window, as before).

## English titles (branch feat/title-translation, not released)

Show ad titles in English on demand with the user's own free DeepL key; a header toggle switches back to the Swedish originals (hover a translated title for the original). Requested by the user on 2026-10-10.

- Core (`src/ArbetsWatch.Core/Translation`): stateless `DeepLClient` (`POST /v2/translate` SV to EN-GB, batches of 50, `GET /v2/usage` to verify a key), `TitleTranslationService` (bounded in-memory cache, duplicate and cached titles never re-sent, serialized requests, pauses on 429/456/invalid key, falls back to the original). Translations are never written to SQLite, preferences or logs; only the on/off choice is a preference.
- UI: only the rows on screen plus a margin are sent, after scrolling settles. Settings gets a Translation section with a masked key field.
- Key safety: typed into Settings, verified against DeepL, then stored only as Windows DPAPI ciphertext (current user, app-specific entropy) in `deepl-key.bin` in the data folder; `ARBETSWATCH_DEEPL_KEY` overrides it for a session. The key is sent only in the Authorization header to the fixed DeepL host (redirects off, key format validated), and is never logged or put in a URL or body (tests assert this). Repository guards: `.gitignore` entries, `scripts/check-secrets.ps1` run by the `.githooks/pre-commit` hook (enable with `git config core.hooksPath .githooks`) and by the `format` CI job.

Validation on Windows 11:

```text
dotnet test → 263 passed (35 new in TranslationTests: request shape and host by key type, Content-Length not chunked, batching, status mapping, short answers rejected, completed batches kept when a later one fails, cache and pause behaviour, a sent request finishes and is cached after the caller cancels, a stale verdict for an old key is ignored, key save/remove incl. unwritable and undeletable files, environment key precedence, DPAPI round trip with no plaintext in the file, no key or titles in logs)
dotnet format --verify-no-changes → clean; dotnet restore --locked-mode → ok
scripts/check-secrets.ps1 → clean tree passes; staged fake keys (also on a line starting with "++") are blocked by the hook
```

- Review of `5c96757` (PR #19) fixed: a failed key-file write is reported instead of closing the app; the EN button un-checks itself when no key is saved; an answered request is never cancelled mid-flight (no double spend); a retry is scheduled when a pause ends; completed batches are kept; the request has a Content-Length; the environment key is shown as such and cannot be saved over or removed; a stale verdict for a replaced key is ignored; the scan and hook gaps; the row tooltip shows the original and the open hint.
- Looked at on Windows (screenshots of a running build with a scratch data folder): the EN button in the header; the Translation section in Settings (masked field, Save key, status line); EN with no key opens Settings with the notice and the button is not left checked.
- Not verified: a real DeepL round trip (needs a key; the 403 mapping and `/v2/usage` shape rest on DeepL's documentation); the malformed, rejected and saved messages by eye; that the list stays put when translations change row heights while scrolled down (titles can wrap to two lines).
- Limitation: search still matches the Swedish text while English titles are shown.

## Bookmark (after v0.1.5)

"Where did I stop?" Requested by the user on 2026-10-11: the list is long, new ads keep arriving at the top, and there was no way to find the place where reading stopped.

- Core: `ReadingBookmark(AdId, PublishedUtc)` saved in the preferences. `Locate` finds it in any list sorted like the ad list: the ad itself, or the first ad that sorts after it when the ad is gone or filtered out (the end of the list when everything shown is newer). Row numbers were rejected: positions shift as ads arrive.
- UI: a bookmark button on each row, shown when the row is pointed at or selected (always on the bookmarked row); Ctrl+B on the selection; a "You stopped here" / "You stopped near here" chip; "Go to bookmark" (Ctrl+G) at the right of the tab row selects the row and scrolls it to the top of the list, switching from the Saved tab and applying held-back updates first.

Validation on Windows 11:

```text
dotnet test → 272 passed (8 new in ReadingBookmarkTests: exact match, missing ad between others, ID tie-break, missing publication time, older than everything, empty list, changed time, preferences round trip)
```

- Live on copies of the real database in a separate data folder: bookmarked a visible row (chip and filled icon, "Go to bookmark" appeared); with the bookmark on ad 600 of the filtered list, Go to bookmark brought that row to the top of the list, selected (`docs/images/bookmark.png`); after deleting that ad from the copy and going to the bookmark from the Saved tab, the app switched to All ads and landed on the next ad, marked "You stopped near here".
- Not verified live: Ctrl+B and Ctrl+G (synthetic keys can't reach a background test window), and the hover-only visibility of the row button (checked through UI Automation only).

## Export for LLM analysis (0.1.7)

Requested by the user on 2026-12-10: export the latest 100 ads as JSON or CSV with the chosen filters applied, to feed them to an LLM.

- Core (`src/ArbetsWatch.Core/Export`): `AdExporter` takes the newest 100 ads of the filtered list (places, worktime, search; same query and order as the window) or of the Saved tab. The cache keeps only a folded search form of descriptions, so the readable description, requirements, salary, deadline and apply link are fetched from JobSearch on request, 4 at a time; a failed or removed ad keeps its summary and gets `details_error`. `AdExportWriter`: indented UTF-8 JSON with a header (filters, matching count, order) and unescaped Swedish text; RFC 4180 CSV with a BOM and CRLF, formula-like cells (`= + - @`) prefixed with `'`. Times are Swedish local time with offset. Contact persons are left out. Exporting never marks ads read.
- UI: **Export** link at the right of the tab row with a menu (JSON, CSV, "Include descriptions and requirements", on by default); a save dialog in Documents with a suggested `arbetswatch-ads-YYYY-MM-DD-HHmm` name; progress ("Fetching details 37/100…") with Cancel in place of the link; result in the footer. A cancelled or failed write deletes the partial file.

Validation on Windows 11:

```text
dotnet restore --locked-mode → ok; dotnet build -c Release → 0 warnings, 0 errors
dotnet test → 288 passed (16 new in ExportTests: limit/order/filters/search, no read marking, bounded concurrency and per-ad failures, cancellation, Saved list, JSON shape and times incl. winter offset, CSV quoting/BOM/formula guard, file names)
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed
```

- Live, on a copy of the real database in a scratch data folder, driven through UI Automation: JSON export of the real filter (Göteborg, Kungälv, Mölndal; Heltid + Ej angiven) gave 100 newest of 2,978 matching ads, all 100 with details fetched from JobSearch in about 2 s, 536 KB; CSV with descriptions off gave 24 KB, summary columns only, BOM and CRLF, "Saved 100 ads to ….csv" in the footer.
- Found live and fixed: the menu checkbox binding was one-way by default, so unticking it didn't take effect; it is now two-way.
- Not verified live: Cancel during the details fetch (covered by a Core test), the Saved-tab export, a failure with JobSearch unreachable, and the menu's look (no screenshot: the screenshot tool can't reach a non-installed build).
- The web version (PR #23, separate branch) doesn't have export yet; `AdExporter` and `AdExportWriter` are ready to back an endpoint there.

## Search by ad ID (0.1.8)

Requested by the user on 2026-12-10: search by an ad's unique ID.

- Core: `TextSearch.Parse` treats the whole input as an ad-ID lookup (`AdId`) when it is 6–15 digits without a leading zero, or a link to `arbetsformedlingen.se/platsbanken/annonser/<id>` (any case, optional scheme, www, trailing slash, query or fragment). Anything else, including short numbers and phone numbers, stays text search. `Where` matches the ID column for a lookup, and `AdStore.QueryAsync` drops the place and worktime filter for it, so the ad is found wherever it is; only current ads are found. Export with an ID search lists no filters in its header.
- UI: search placeholder and tooltip mention IDs; the footer shows "1 ad · by ID, all places"; no match says "No current ad with ID …" with why; the "choose places" state doesn't hide an ID result.

Validation on Windows 11:

```text
dotnet build -c Release → 0 warnings, 0 errors
dotnet test → 302 passed (14 new: ID and link parsing incl. rejected look-alikes, SQL/memory equivalence for IDs, lookup ignores filters and expiry still applies, export with an ID search)
dotnet format --verify-no-changes → clean; git diff --check → clean
```

- Live on a copy of the real database (filter Göteborg, Kungälv, Mölndal; Heltid + Ej angiven), through UI Automation: the pasted link to a Malmö part-time ad showed that one ad with "1 ad · by ID, all places"; an unknown ID showed the new empty state; a word search still returned only filtered ads (128).
- The web version (PR #23) parses search in the browser and server separately; it doesn't have ID search yet.

## Web version (branch feat/web-app, not hosted)

A local web port, requested by the user on 2026-11-04: security first, no leaks of secrets or sensitive data, not hosted yet. Design, security table and the before-hosting list are in `docs/web.md`.

- `src/ArbetsWatch.Web`: ASP.NET Core server over Core's unchanged sync and cache, loopback only, read-only JSON API, no accounts or cookies. Frontend in `wwwroot` as plain ES modules with no npm packages (Astro was allowed but not needed). Filters, read marks, saved ads and the bookmark live in `localStorage`.
- Core: `AdStore` gains `QueryPageAsync` (keyset paging), `CountMatchingAsync`, `QueryFirstSeenSinceAsync` and `FilterPublishedAsync`. No schema change.
- Shared with the desktop app: e-mail addresses are stricter (no mailto parameters; a rare address with other characters is now shown as text only), and ad IDs refuse a trailing newline.
- An independent review of the first version found that `/API/...` bypassed the case-sensitive cross-site guard, and that environment variables could put the server on `0.0.0.0`. Both were reproduced on real processes, then fixed and retested. It also found read-state races and a mailto parameter hole, fixed too.

Validation on Windows 11:

```text
dotnet restore --locked-mode → ok; dotnet build --no-restore → 0 warnings, 0 errors
dotnet test → Core 282 passed (10 new in AdPagingTests), Web 98 passed (security and API tests on a real loopback socket)
node --test "tests/web/*.test.mjs" → 31 passed
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed
```

- Live, with a scratch data folder and the real JobStream: first snapshot 40,168 ads in about 90 s, database 179 MB. List page 28 KB in 70 ms, full-text search 0.7 s on All Sweden. A real 5-minute poll ran and the open page followed it (that interval had no new ads).
- In the built-in browser (Chromium), on real data: filter to Göteborg + Mölndal + all Halland, part-time; worktime chips; search and its empty state; star; bookmark and jump back; details fetched live from JobSearch; Saved tab; paging by scrolling; mark shown as read; theme, accent and phone width; restart keeps state; server stopped shows "Server not reachable" and keeps the rows.
- A hostile ad planted in the scratch database (markup in title and employer, `javascript:` URL) showed as plain text with the canonical link, and nothing ran. CSP and Trusted Types blocked `innerHTML`, inline script, string timers and external fetch and images in the page. The `eval` probe came back allowed, most likely because the debugger bypasses CSP for its own evaluation, so `eval` remains unverified in the browser.
- On real processes: only `127.0.0.1:<port>` listens, with `ASPNETCORE_URLS`, `ASPNETCORE_PREFERHOSTINGURLS`, `Kestrel__Endpoints__*`, `ASPNETCORE_ENVIRONMENT=Development`, or `appsettings.json` beside the binary; a search word stays out of the log at `Logging__LogLevel__Microsoft.AspNetCore=Trace`; a foreign Host gets 400, no or cross-site header 403 in either path case, a preflight and POST 405; the network address is unreachable; a second copy exits with code 3 before syncing.
- Not verified: a real DeepL round trip (no key; translation ran against a stub); a genuinely new ad arriving live (marks were simulated by moving the watch position back, and tested with fixtures); Firefox and Safari; the JobStream-offline state in the page (server reachable, upstream not); CI on GitHub, including the new Node step, which hasn't run.

## Hosted pipeline (branch feat/hosted-pipeline, not deployed)

Requested on 2026-12-10: the server side of a phone-usable job-hunting inbox on a private VPS behind Tailscale, with the owner's PC doing the AI work over a worker API. Design, rules, worker API contract, storage and retention, and Tailscale setup are in `docs/pipeline.md`; `docs/web.md` lists the modes.

- Branch from `origin/main` with `origin/feat/web-app` merged (conflict only in this file). Main's 0.1.8 ad-ID search applied to the web branch's three paged queries, with a test.
- Private mode (`ARBETSWATCH_WEB_MODE=private`): explicit listen address, fixed Host names, refuses to start without three distinct worker tokens. Loopback stays the default and unchanged (the 98 existing web tests pass untouched).
- `pipeline.db`: versioned watch profile, explainable rules with repost detection, candidate states with leases, corrections, applied log, export marks. Feeder after each refresh; details from JobSearch per candidate.
- Worker API with three bearer scopes (triage, documents, backup); `/healthz`; streamed export with checksums and `restore`; retention gated by the last export; low-disk guard; bounded file log; reset ad cache.
- `inbox.html`: tabs, actions with undo, details, rules editor with preview-before-save, re-run, rules file import/export, storage screen. The main page gets an Inbox link, "Prepare papers" in ad details and the low-disk status.
- `Dockerfile` (multi-stage, non-root, `/data` volume, health check) and a `web-linux` CI job (web tests, Node tests, image build, never pushed).
- Core: one additive method, `AdStore.QuerySummariesAsync`. No schema change; `git diff origin/main -- src/ArbetsWatch.Desktop` is empty. Lock files unchanged: the image publishes framework-dependent without a runtime identifier, so Core's `win-x64` RuntimeIdentifiers need no Linux entries, and `scripts/publish-windows.ps1` is untouched.

Validation on Windows 11:

```text
dotnet restore ArbetsWatch.slnx --locked-mode → ok; dotnet build -c Release --no-restore → 0 warnings, 0 errors
dotnet test → Core 313 passed (1 new), Web 202 passed (104 new: rules, pipeline, hosting and worker routes)
node --test tests/web/*.test.mjs → 43 passed (12 new)
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed; git diff --check → clean
```

- Live, scratch data folder, real JobStream and JobSearch, at 375 × 812 in the built-in browser (Chromium): rules saved before the first snapshot finished (no baseline ad entered the inbox); place picker, hours, title words; preview on the real cache (781 earlier Göteborg/Mölndal ads, 64 dropped by the title rule with sentences); save disabled after an edit until previewed again; save; re-run over 1 day took in 165 ads and fetched their details; triage and documents worker routes driven with curl (claim, rate, repeat → `unchanged`, folder path refused); review tab ordered by rating, deadline shown, gaps listed; skip, undo, prepare, papers ready, I applied; filtered out with the rule, "should have been kept" recorded; details dialog; storage sizes; export link (ZIP, single use, marks exported); clear plan; retention save and validation; clear logs; reset ad cache (server stopped, cache deleted on restart, new snapshot, the new cache was recognised and watching restarted from then, with no baseline ad entering the inbox; exit code 75 follows from the marker still being there at stop, but the code itself wasn’t observed).
- Docker Desktop (WSL 2): image builds with locked restore; container in private mode is healthy, runs as uid 1654; a foreign Host gets 400, no token 401, another scope's token 403, the backup export downloads. Full snapshot 41,739 ads in 90 s, cache 182 MB; memory peak about 280 MiB without a limit, about 190 MiB with `--memory=256m` (not OOM-killed, settled near 100 MiB).
- Found and fixed while testing: rules saved before the first snapshot would have fed the whole baseline as new; a re-run counted reworded reasons as changes; undo on a moved card failed in the page; the place button stretched in the rules form.
- Not verified: a real tailnet (`tailscale serve` Host header, phone over HTTPS), Coolify, the CI workflow on GitHub (the new job hasn't run), Firefox and Safari, a real browser file download of the export (checked by fetching the ticket URL in the page), the documents lease expiring in real time (tested with a fake clock), arm64.

Paused on 2026-12-10 at the user's request: the personal pipeline state will most likely move to Supabase (Postgres) and the phone interface be rebuilt in TypeScript.

### Second round: Postgres, one interface, the data set (same branch, not deployed)

Requested on 2026-12-10: pipeline state in self-hosted Supabase Postgres behind the C# server, one interface for phone and PC in TypeScript with Solid 2 and UI SDK, and the owner's decisions kept as a data set for tuning the rating. Details and the departures from AGENTS.md are in `docs/pipeline.md`.

- Postgres-only store (Npgsql, parameterised SQL, no ORM) in a dedicated schema, numbered migrations under an advisory lock, `deploy/postgres-setup.sql` for the limited role; streamed export with manifest and checksums, restore into an empty schema only; acted-on ads kept for good, pruning only for ads never acted on.
- Ratings with a required score, model label and preference version (every rating kept); hiding off by default, "no" or below a score, with a what-if over the ads sent to Prepare papers and a weekly check of hidden ads; versioned preference text sent with the triage claim together with balanced recent decisions; optional skip reasons; redo with a note delivered to the documents claim; dated application history with edit and remove, and a confirm-only "no reply" suggestion; the data set (JSON Lines) and activity report (CSV); status with last refresh and PC last seen.
- `ui/` (Solid 2.0.5, UI SDK 0.1.0-beta.25, Vite, Vitest) served at `/app/` under the server's CSP with one Trusted Types policy; the old `inbox.html` removed; the main page's Inbox link opens `/app/`.
- CI: `web-linux` runs the Web tests on Postgres 17 and 15 with a missing database a failure; a new `ui` job type-checks, tests and builds the interface; the image builds it in a Node stage.

Validation on Windows 11, Postgres 17 and 15 in local containers:

```text
dotnet restore --locked-mode → ok; dotnet build -c Release → 0 warnings, 0 errors
dotnet test (ARBETSWATCH_TEST_PG_REQUIRED=1) → Core 313 passed; Web 227 passed on Postgres 17 and 227 on Postgres 15
ui: npm ci; npm run check → clean; npm test → 18 passed; npm run build → ok
node --test tests/web/*.test.mjs → 32 passed
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed; git diff --check → clean
docker build → ok (UI built in the Node stage; /app present, inbox.html absent)
```

- In the built-in browser (Chromium) at 375 × 812 against a trial schema with 30 ads rated over the worker API: prepare and undo from a row; skip with reasons and a note; redo with a note (back to waiting for papers); failed papers with Try again; "I applied", the applied date edited back 7 weeks, the "no reply" banner and its one-tap confirm; preferences saved as version 1; hiding below a score with the what-if (an undone prepare no longer counted, fixed and tested), Review shrinking and Lists → Hidden; the weekly check with both labels; rules: place picker, preview, save; storage: schema size, the Postgres-volume note, the three downloads (ZIP, JSON Lines, CSV with the edited date), clear plan. Markup in titles showed as text; no console errors on the final loads. The main page still renders and its Inbox link opens `/app/`.
- Not verified: a running self-hosted Supabase (only plain Postgres containers), a real tailnet and phone over HTTPS, Firefox and Safari, the CI workflow on GitHub (the `ui` job and the Postgres matrix haven't run there), and a real browser file download (the downloads were fetched by script).

### Third round: the interface as a website (same branch, not deployed)

Requested on 2026-12-10: the owner found the tabbed interface plain and the rules scattered. `/app/` is now a website with a top bar (logo, menu with dropdowns, a drawer on phones), its own address for every screen, the filters split into pages with an overview and a preview-before-save step, and System/Light/Dark with six palettes each. No server behaviour, API or data model changed apart from the `/app/<path>` page fallback. Details in `docs/pipeline.md` under "The interface".

```text
dotnet build ArbetsWatch.slnx -c Debug → 0 warnings, 0 errors
dotnet test (ARBETSWATCH_TEST_PG_REQUIRED=1, Postgres 17) → Core 313 passed; Web 245 passed
ui: npm run check → clean; npm test → 44 passed; npm run contrast → 12 themes, 0 failing; npm run build → ok
node --test tests/web/*.test.mjs → 33 passed
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed; git diff --check → clean
git diff origin/main -- src/ArbetsWatch.Desktop → empty
```

- In the built-in browser (Chromium) against a copy of the trial ad cache on a fresh schema: first run with no rules (empty Review and the "no filters" banner) → Places (search, Göteborg + Mölndal + all of Halland) → Preview → Save → Re-run → 3,354 ads in Review → an ad opened from a pasted address → Prepare papers and Undo → Skip with a reason → I applied, with the event in its history. At 375 × 812 in Daylight, Ember and Sand; at 1280 × 800 in Daylight, Harbour, Night and Forest (dropdown menu, list beside the ad, theme menu, the saved theme applied on reload). Pager, Back and Forward, and every page in the menu rendered with no console errors.
- Not verified: a screen reader, Firefox and Safari, a real phone, and Forward/Back across a page reload on the trial server (it needs a restart to get the fallback).
- Then a "How it works" page at `/app/help` (menu, footer, and links from the Filters overview and the first-run notice), and one or two sentences with an example at the top of each filter page. A new rule test pins what the guide says about ads with missing information. UI tests 45 passed, Web rule tests 32 passed; looked at in the browser at 375 × 812 (Meadow) and 1280 × 800 (Plum), with anchors working from links and pasted addresses. Adding Help made the menu row 29 px too wide at 960 px, so the status chip shows only its dot from 960 to 1152 px.

- Then filter templates (requested on 2026-12-10: example rules for jobs such as data science, C#, Python, data engineering, IT support, networking, warehouse work and cleaning). Sixteen templates in three groups under Filters → Templates, each a rules file without places and hours, loaded as unsaved changes into the usual Preview → Save. Every occupation ID is checked against a snapshot of JobTech taxonomy version 32, and every template passes the rules-file import check. An opt-in live run through the rule engine over the JobSearch ads of the last 30 days (all of Sweden, 2026-12-10) kept: data science 37, C#/.NET 143, Python 269, data engineering 26, IT support 251, networking 41, warehouse 674, driver 650, factory 399, construction 279, recycling 40, cleaner 626, kitchen 743, shop 811, care 1,771, caretaker 286. Tried end to end in the browser on a fresh schema: Warehouse worker at 1280 × 800 (first-run notice → Templates → Use → Places Göteborg → Preview → Save → Re-run 2 days: 287 ads, 4 warehouse ads in To review) and Python developer at 375 × 812 (the replace-or-add dialog → Replace → Preview 15 of 287 → Save → Re-run → Python ads in To review). No console errors. Found there: on a fresh install "Try it" had no ads to test on and showed "0 of 0", so it now says that plainly. Checks: .NET build 0 warnings; Core 313 passed; Web 248 passed, 1 skipped (the opt-in live report); UI 59 passed; static checks 33 passed; contrast 12 themes ok; format, secret scan and `git diff --check` clean; desktop diff empty.

### Fourth round: several searches, and a preview that applies every rule (same branch, not deployed)

Requested on 2026-12-10: "fix preview and make it apply multiple templates together to search for different jobs".
The rules are now shared rules plus up to 20 named searches; an ad is kept when it passes the shared rules and any one
search, and every search it fitted is stored and shown as a label, with a filter by search in the lists. Templates are
ticked and added together, each as its own search. The preview now decides every ad of the period once with the same
rule code as a save and re-run, on facts the server now keeps for every mirror ad (`ad_facet`), and states a range when
some ads pass only on rules it couldn't check. Old rules (saved versions, rule files, scripts posting schema 1) read as
the same shared rules plus "My search" and decide identically. Details in `docs/pipeline.md` under "Rules".

```text
dotnet build ArbetsWatch.slnx -c Debug → 0 warnings, 0 errors
dotnet test (ARBETSWATCH_TEST_PG_REQUIRED=1, Postgres 17) → Core 316 passed; Web 279 passed, 1 skipped (the opt-in live template report)
ui: npm run check → clean; npm test → 63 passed; npm run contrast → 12 themes, 0 failing; npm run build → ok
node --test tests/web/frontend-rules.test.mjs tests/web/logic.test.mjs → 33 passed
dotnet format --verify-no-changes → clean; scripts/check-secrets.ps1 → passed; git diff --check → clean
git diff origin/main -- src/ArbetsWatch.Desktop → empty
```

- New tests: any search keeps an ad and every match is recorded; the "searches" drop with the nearest miss; shared
  rules named first; unsure passes; search limits and validation; a schema 1 profile decides 12 hand-worked cases with
  the same verdict and rule; a stored schema 1 version keeps deciding as before; recorded searches filter the lists and
  reach the API and worker claim; preview kept equals save + re-run + details (`SearchTests`); facts captured from the
  stream and forgotten on removal; old rules files and drafts read the same in the interface (`logic.test.ts`).
- In the built-in browser against a copy of the earlier ad cache on a fresh database: the first start ran the one-off
  snapshot (42,477 ads, facts for all of them, 82 s). At 1280 × 800: Places Göteborg → Templates, Python developer and
  Warehouse worker ticked and added together → Preview: 50–275 of 2,351 ads in 30 days (225 Python passes unsure: their
  text wasn't fetched), Python 225, Warehouse 50, drops named "matched none of your 2 searches" → Save → Re-run 2 days:
  283 ads taken in, details fetched, 19 in To review: 15 labelled Python developer (all mention Python) and 4 labelled
  Warehouse worker (none mentions Python); narrowing to Warehouse worker kept `?search=` in the address. A preview of the
  saved rules over the same 2 days then gave exactly the re-run's result (19 kept: 15 + 4, 262 dropped, 2 reposts,
  nothing unsure). At 375 × 812: overview, a search page, ticking a third template and its preview (then discarded),
  To review and Filtered out. No console errors from the app.
- Found and fixed there: the template tick boxes all had the same accessible name ("Choose"), now "Choose <template>";
  the kept range wrapped over two lines in the phone's stat box; when every search fails on its first rule the reason
  called the first search "Nearest", now "For example".
- Not verified: the migration on the trial server's own database with its saved rules (tested on fresh schemas and by
  storing a schema 1 version directly), Firefox and Safari, a screen reader.

- Then, on 2026-12-11, bringing ads in. In the trial the owner saved eleven searches and found To review empty: saving
  applied only to new ads, the numbers seen were the preview's, and a separate Re-run was needed. Now saving brings in
  the previewed days by default ("Also bring in ads from the last 30 days", with the preview's count as the estimate)
  and lands in To review. There a panel shows "120 of 275 likely matches read", and the list fills by itself as the
  texts are read. The likely matches (by the mirror's facts) are read first, and every ad is still decided on its own
  details. To review no longer lists ads still waiting for their details. Empty, To review says which case it is: no
  filters; ads being read; filters saved but nothing brought in, with a bring-in button; or all caught up. An open ad
  shows its text under "About the job", right after "Why it is here". While the text is being fetched the ad says so,
  hurries it and fills it in. The preview and the guide say a preview only counts.
  Checks: .NET build 0 warnings; Core 316 passed; Web 282 passed, 1 skipped; UI 71 passed; static checks 33
  passed; contrast 12 themes ok; format and `git diff --check` clean; desktop diff empty. In the built-in browser, on a
  fresh schema twice (1280 × 800, then 375 × 812): Places Göteborg → Python developer + Warehouse worker → preview
  49–265 kept → "Save and bring in ads" (30 days) → To review in 2–4 s with "0 of 270 likely matches read" → about 25 ads
  within 25 s, both searches' labels, no refresh → an ad's 6,000-character text under About the job → an ad at the back
  of the queue opened directly: "Fetching the ad text…", filled in after 10 s. No console errors.
  Not verified: the trial server itself, Firefox and Safari, a screen reader, a bring-in running for hours across all of
  Sweden.

- Then, on 2026-12-11, English. With `ARBETSWATCH_DEEPL_KEY` set, the pipeline's lists show titles in English and an
  opened ad's text is translated from Swedish by DeepL, with the same client and key as the title translation. The ad
  view has a switch, English / Swedish (original), kept on the device and applied to the list titles too, and a
  "Translated by DeepL" note. Descriptions are sent line by line (so paragraphs and list markers survive) and only when
  an ad is opened. Every text is cached in Postgres by its SHA-256 (migration 4), so nothing is sent twice and an
  edited ad sends only its changed lines. English text is recognised cheaply and not sent. A used-up quota or a failure
  shows the Swedish with a one-line note. Settings → English: Off, Titles only, Titles and descriptions, and DeepL's
  usage this month. Without a key the switch is absent and the setting says the key is missing. The rating script still
  gets the Swedish.
  Checks: .NET build 0 warnings; Core 316 passed; Web 300 passed, 1 skipped (new: TranslationTests with a fake DeepL:
  cache hit, edited text, English skipped, quota and failures, the key in no answer or log, the three modes, no key);
  UI 80 passed; static checks 33 passed; contrast ok; format, secret scan and `git diff --check` clean; desktop diff
  empty. In the built-in browser with a scratch harness (the real app and pipeline with a fake DeepL), at 1280 × 800
  and 375 × 812: English titles in To review; an opened ad shows the Swedish with "Translating to English…", then the
  English; the switch goes to Swedish (title, text and list) and back without a new DeepL call; an English ad says so;
  Settings → English shows the choices and usage.
  Not verified: a live DeepL call (no key here), the trial server, real DeepL output on list formatting.

## Next step

Publish `v0.1.0` (tag on `main`, Release workflow), then run the manual M6 checks (sleep/resume, DPI change, tray menu). A later `v0.1.1` exercises the in-app update against GitHub end to end.
