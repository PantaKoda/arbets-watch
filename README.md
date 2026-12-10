# ArbetsWatch

A Windows-first desktop app that keeps a local, filterable view of the job ads currently published on Platsbanken, using Arbetsförmedlingen's public JobTech APIs. Built with C#, .NET 10 and Avalonia; the shared core stays portable for later macOS/Linux builds.

> **Status: in development (v0.1).** See [docs/progress.md](docs/progress.md) for what works and what has been verified.

![ArbetsWatch filtered to Göteborg, Mölndal and Hallands län, part-time](docs/images/filtered-goteborg-molndal-halland-deltid.png)

## How it works

- On first start, ArbetsWatch downloads the complete JobStream snapshot (≈ 450 MB, about a minute on a fast connection) and keeps a compact summary of every current ad in a local SQLite database.
- It then polls the JobStream change feed (default every 5 minutes) and applies new, changed and removed ads.
- Filtering by län, kommun and worktime (Heltid, Deltid, not specified) happens locally, so changing filters is instant and works offline.
- Search (Ctrl+F) looks for words in the titles and descriptions of the ads that pass those filters, also locally. For that, the description text of every current ad is kept too, which makes the database a few hundred MB rather than about 30 MB.
- "New" means newly detected by this monitor while it was running, not necessarily newly published.

No account or API key is needed. Data stays on your PC in `%LOCALAPPDATA%\ArbetsWatch`.

## Install and run (Windows)

1. Build the portable ZIP with `pwsh scripts/publish-windows.ps1` (see below), or take `ArbetsWatch-<version>-win-x64.zip` from a release.
2. Check the download: `Get-FileHash ArbetsWatch-<version>-win-x64.zip -Algorithm SHA256` must match the `.sha256` file.
3. Extract it into a folder you can write to, for example `%LOCALAPPDATA%\Programs` (the zip contains an `ArbetsWatch` folder), and start `ArbetsWatch\ArbetsWatch.exe`.

The ZIP is self-contained (the .NET runtime is included) and needs no administrator rights. The executable is not code-signed, so Windows SmartScreen may warn; continue only when the hash matches.

- **First start** downloads all current ads; the window shows progress. Later starts open instantly with the saved list.
- **Close** (or the – button) hides the window to the notification area; monitoring continues. **Quit** is in the tray menu and in Settings.
- **Details:** the (i) button on a row, or Ctrl+D on the selected row, opens the ad's details: how to apply (with the employer's application link or e-mail when the ad has one), the key facts, qualifications, contacts and the full description. They are fetched from Arbetsförmedlingen when you open them.
- **Search:** type in the box under the filters. Every word must appear in the title or description, parts of words count ("utvecklare" also finds "Systemutvecklare"), and "quotes" keep a phrase together. Your places and worktime still apply; Esc clears the search.
- **Saved ads:** the star on a row (or Ctrl+S) saves the ad; saved ads have a gold star in the list and are all on the **Saved** tab, whatever the filters. Click the star again to remove one. They stay until you remove them, even after Platsbanken takes the ad down ("No longer published").
- **Bookmark:** point at a row and click the bookmark icon (or Ctrl+B) to mark where you stopped reading; **Go to bookmark** (Ctrl+G) jumps back there later, or to the nearest ad after it if that ad is gone.
- **Search by ad ID:** every Platsbanken ad has a unique number, the one at the end of its link (`…/platsbanken/annonser/31835136`). Type that number, or paste the whole link, into the search box to find exactly that ad, whatever your places and worktime. Numbers shorter than six digits or starting with 0 are searched as text.
- **Export:** **Export** at the top right saves the newest 100 ads of the list you're looking at (your places, worktime and search, or the Saved tab) as JSON or CSV, for example to give to an AI assistant to analyse. With **Include descriptions and requirements** on (the default), each ad's description, requirements, salary and deadline are fetched from Arbetsförmedlingen first, which takes a few seconds; contact persons are left out. Exporting doesn't mark anything read.
- **Keys:** F5 refresh, Ctrl+F search, Ctrl+S save or unsave, Ctrl+B bookmark, Ctrl+G go to bookmark, Ctrl+L places, Ctrl+, settings, Enter opens the selected ad on Platsbanken, Ctrl+D opens its details, Esc closes a panel or the details window, or clears the search.
- **Updates:** ArbetsWatch checks this repository's releases daily. When there is a newer one, an **UPDATE** button appears in the header; it shows what changed and installs it after checking the published SHA-256 (your data is kept; the previous version stays next to the app folder). Details: [docs/updates.md](docs/updates.md).
- **Remove:** quit, delete the app folder and `%LOCALAPPDATA%\ArbetsWatch` (database, preferences, logs).

## Web version (local only)

`src/ArbetsWatch.Web` is the same monitor in a browser. It runs on your own PC and listens on `127.0.0.1` only; it is not hosted anywhere.

```powershell
dotnet run --project src/ArbetsWatch.Web --configuration Release
```

Then open <http://localhost:5317>. The first start downloads all current ads, like the desktop app does, into its own folder (`%LOCALAPPDATA%\ArbetsWatch\web`). Your filters, saved ads, bookmark and read marks stay in the browser; the server has no accounts and stores nothing about you. How it is built, what is protected and what must change before it could be hosted: [docs/web.md](docs/web.md).

## Build

Requires the .NET 10 SDK.

```powershell
dotnet restore ArbetsWatch.slnx --locked-mode
dotnet build ArbetsWatch.slnx --configuration Release --no-restore
dotnet test ArbetsWatch.slnx --configuration Release --no-build --no-restore
node --test "tests/web/*.test.mjs"
```

## Repository layout

| Path | Contents |
|---|---|
| `src/ArbetsWatch.Core` | Models, matching rules, synchronization, HTTP adapters, SQLite persistence, bundled geography. No UI dependency. |
| `src/ArbetsWatch.Desktop` | Avalonia views, view models, tray and window integration. |
| `src/ArbetsWatch.Web` | Local web version: read-only API over Core, plus a dependency-free frontend in `wwwroot`. |
| `tests/ArbetsWatch.Core.Tests` | Deterministic unit and SQLite tests with sanitized fixtures. |
| `tests/ArbetsWatch.Web.Tests`, `tests/web` | Server security and API tests on a real loopback socket; frontend rules under Node's test runner. |
| `tools/TaxonomyExport` | Regenerates `src/ArbetsWatch.Core/Places/places.json` from the Taxonomy API. |
| `docs/api-contracts.md` | Verified API behavior and open questions. |
| `docs/progress.md` | Milestone status and validation evidence. |

## Release build

```powershell
pwsh scripts/publish-windows.ps1
```

Writes `artifacts/release/ArbetsWatch-<version>-win-x64.zip` and its `.sha256`. `-SkipTests` skips the build/test step.

Publishing a release: bump `<Version>`, add a `## [x.y.z]` section to `CHANGELOG.md`, merge to `main`, push tag `vx.y.z`. The Release workflow does the rest ([docs/updates.md](docs/updates.md)).

## Regenerating the geography

```powershell
dotnet run --project tools/TaxonomyExport
```

The tool pins the latest taxonomy version and stops if the region or municipality count differs from the expected 21/290.
