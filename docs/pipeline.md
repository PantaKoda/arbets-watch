# Job-hunting pipeline (hosted web version)

The web server can keep a personal inbox of new ads that match a search, for one owner who checks it from a phone. A
PC that is always on pulls work from it over a token-protected API: one script rates ads, another writes a CV and
cover letter for the ads the owner approves and saves them to Google Drive. **The server never runs AI, never holds the
owner's background files or CVs, and nothing anywhere sends an application.** The design doesn't depend on which AI
model the scripts use.

The desktop app is unchanged and doesn't use any of this. Everything lives in `src/ArbetsWatch.Web` (`Pipeline/`,
`Hosting/`, `PipelineApi.cs`, `WorkerApi.cs`, `wwwroot/inbox.html`); Core gained one read method
(`AdStore.QuerySummariesAsync`) and no schema change.

```text
JobStream / JobSearch                      (public ad data)
        │
ArbetsWatch.Web on a VPS (Docker)          ad cache (arbetswatch.db, re-downloadable)
   ├─ feeder → rules → inbox               pipeline.db (rules, decisions, ratings, applied log: back it up)
   ├─ phone browser over Tailscale         /inbox.html: review, rules, storage
   └─ /api/worker/* over Tailscale ◄──── owner's PC: triage script, documents script, backup script
```

## Turning it on

| Setting | Effect |
|---|---|
| nothing | As before: loopback only, read-only, no inbox. |
| `ARBETSWATCH_PIPELINE=1` | The inbox on loopback, for trying it locally. Worker tokens are optional here; a scope without a token can't be used. |
| `ARBETSWATCH_WEB_MODE=private` | Private hosting (below). The inbox is always on. |

Other settings, all read from the environment by name: `ARBETSWATCH_WEB_PORT` (default 5317), `ARBETSWATCH_DATA_DIR`
(the data folder; the web server uses its `web` subfolder), `ARBETSWATCH_MIN_FREE_MB` (low-disk limit, default 1024,
64–1000000), `ARBETSWATCH_TOKEN_TRIAGE`, `ARBETSWATCH_TOKEN_DOCUMENTS`, `ARBETSWATCH_TOKEN_BACKUP` (32–512 characters of
`A–Z a–z 0–9 - _ . ~`, all different), and `ARBETSWATCH_DEEPL_KEY` (title translation stays off without it). Any value
that doesn't parse stops the server with exit code 2 rather than falling back.

Try it locally with a scratch folder (never the desktop app's data):

```powershell
$env:ARBETSWATCH_DATA_DIR = "$env:TEMP\arbetswatch-scratch"; $env:ARBETSWATCH_PIPELINE = '1'; dotnet run --project src/ArbetsWatch.Web -c Release
```

Then open <http://localhost:5317/inbox.html>. The first start downloads every current ad (about 90 seconds, 450 MB).

## Data model

`pipeline.db` is its own SQLite file next to the ad cache, with migrations by `PRAGMA user_version`, WAL, and
incremental auto-vacuum. The cache can be deleted and downloaded again; `pipeline.db` can't, which is why it has an
export.

| Table | Holds |
|---|---|
| `meta` | Feeder cursor and floor, the cache it was fed from, change sequence, last export, retention periods, last prune, last time each worker scope was seen. |
| `profile_version` | Every saved watch profile (JSON), numbered; the newest is in force. |
| `candidate` | One row per ad that entered the inbox: compact summary, details from JobSearch (occupation, group, field, employment type, duration, organisation number, licence and experience flags, deadline, description ≤ 20,000 characters, ≤ 40 requirements), state, lease, decision (rule, sentence, profile version), rating, papers status, applied time, unpublished flag, a change sequence. |
| `fingerprint` | Organisation number + normalised title + date, for repost detection (kept 400 days). |
| `correction` | "Should have been kept": the ad, the rule that dropped it, its reason, the profile version. |
| `applied_log` | One row per application the owner marked, kept independently of the candidate row. |
| `claim` | Which ads a worker claim ID got, so a retried claim returns the same batch (kept 2 days). |

### States

```text
pending ─details─► new ─claim─► triaging ─rating─► shortlisted ─┐
   │                 │             (lease)        └► rejected    │ Prepare papers
   │                 └──────────────── Prepare papers ──────────►├► approved ─claim─► generating ─► ready ─► applied
   └─rules─► filtered | duplicate ─"should have been kept"─► new  │                 (lease)  failed ─► approved (Try again)
                                                     Skip ◄──────┘
```

- `pending`: waiting for details from JobSearch. Retried after 1, 5, 15, 30, 60 and 120 minutes; after that the ad is
  decided on the cache's fields and its reason says the details couldn't be fetched.
- `triaging` and `generating` carry a 20-minute lease. When it runs out the ad returns to `new` or `approved`. A
  late answer from the worker is still accepted.
- Ads no longer published are flagged (checked every 15 minutes), not moved.
- Undo returns the owner's last move (skip, applied, prepare, should-have-been-kept).

Tabs: To review = new, triaging, shortlisted, pending (strong, then possible, then unrated, then not-a-match; nearest
deadline first within each); In progress = approved, generating, ready; Applied; Rejected = rejected by the rating or
skipped by the owner; Filtered out = filtered and duplicate, each with the rule and its sentence.

Without any worker the inbox is fully usable: ads stay unrated in To review and "Prepare papers" moves them on. Any
ad in the full list (`/`) can be sent with "Prepare papers" in its details, whatever the rules said.

## Rules

A watch profile is versioned JSON (`schema: 1`), edited on the Rules screen or loaded from a file:

| Rule (id) | Drops an ad when |
|---|---|
| Places (`places`) | Outside the chosen län/kommuner, with the main list's semantics (a whole län includes region-only ads; All of Sweden includes missing municipality). |
| Working hours (`worktime`) | Not one of full, part, not specified. |
| Occupation field / group (`occupationField`, `occupationGroup`) | Keep-only: not one of the chosen concepts. Exclude: one of them. |
| Employment type / duration (`employmentType`, `duration`) | The same, for those concepts. |
| Employers (`employer`) | The name contains an entry, or the organisation number equals one (either way written). |
| Driving licence / experience (`drivingLicence`, `experience`) | Switched on and the ad requires it. |
| Title / description words (`titleExclude`, `titleRequire`, `descriptionExclude`, `descriptionRequire`) | Exclude: contains any entry. Require: contains none. |
| Repost (`repost`) | The same organisation number posted the same normalised title (letters and digits only, case ignored) within N days (default 30): the later ad becomes a `duplicate` of the first. |

Rules run in that order and the first that drops decides. Words match case-insensitively inside longer words
("lärare" matches "förskollärare"), because Swedish compounds would otherwise defeat whole-word matching. A rule that
needs details is skipped when they are missing, and the reason says so ("…; details couldn't be fetched, so
occupation was not checked"). Every decision is stored with its rule, a plain sentence and the profile version, e.g.
`Dropped: the title contains “senior”.` or `Kept: in Göteborg, Heltid; occupation field “Data/IT”.`

Occupation concepts are offered from the ads seen in the last 30 days (with counts), so no taxonomy is bundled; a
concept ID can also be typed. A chosen concept that hasn't been seen lately stays on the screen.

**Preview before saving.** Preview decides the candidates of the last N days with the draft, read-only, and shows
counts per rule, how many would move if re-run, and sample kept and dropped ads with their sentences. It also
estimates the period's ads that never entered the inbox, on title, place, hours and employer name only. Save is
enabled only after a preview of exactly the current form, and refuses with 409 if someone saved in between.

**Saved rules apply to future ads.** Ads already in the inbox keep their decision until "Re-run saved rules" for a
chosen period: it decides again every ad nobody has acted on (new, filtered, duplicate; not corrected), and takes in
that period's ads that never entered the inbox (they get details fetched, then decided). The preview's "would change"
equals the re-run's count (tested).

**First start.** Nothing in the cache when rules are first saved becomes a candidate: the feeder starts from the
save, and if the cache's first snapshot completes after the save, that snapshot is the baseline too. A reset or
restored cache restarts watching from that moment instead of taking every ad for new.

## Feeder

After every successful refresh (and at least every minute) the feeder lists ads first seen since its cursor, minus a
one-minute overlap for commits that became visible late, filtered by the profile's places and hours. Inserting is
idempotent (`ON CONFLICT DO NOTHING`), so a crash before the cursor moves only repeats work. Details are fetched from
JobSearch `GET /ad/{id}`, 25 per minute, about 140 a weekday.

## Worker API

For the owner's scripts on their PC. Base path `/api/worker`, JSON in and out, `Authorization: Bearer <token>`. Each
token has one scope. A missing or unknown token gets **401**, a token of another scope **403**, a request a browser
marks as cross-site **403**. Rate limit 240 requests a minute. Bodies: 8 KB, ratings 64 KB.

| Route | Scope | Body | Answer |
|---|---|---|---|
| `POST /triage/claim` | triage | `{"claimId":"8–64 of A-Z a-z 0-9 - _","max":1–25}` | `{"claimId","leaseUntilUtc","items":[ad…]}`: unrated `new` ads, nearest deadline first, now `triaging` for 20 minutes. |
| `POST /triage/ratings` | triage | `{"ratings":[{"id","verdict":"strong"｜"possible"｜"no","reason":"1–200 chars","gaps":["1–80 chars", ≤3]}]}` (1–50) | `{"results":[{"id","result"}]}` |
| `POST /documents/claim` | documents | as triage claim, `max` 1–5 | `approved` ads without papers, now `generating`; `items[].rating` carries the rating. |
| `POST /documents/status` | documents | `{"id","status":"ready"｜"failed","folder":"name ≤120, not a path","note":"≤500"}` | `{"id","result"}`; `ready` needs `folder`. |
| `GET /backup/status` | backup | | `{"lastExportUtc","lastExportBytes","unexportedChanges"}` |
| `GET /backup/export` | backup | | The export ZIP, streamed (below). |

An `ad` has: `id, headline, employer, orgNumber, place, worktime, publishedUtc, deadlineUtc, lastPublicationUtc, url,
occupation, occupationGroup, occupationField, employmentType, duration` (each `{id,label}` or null),
`drivingLicenceRequired, experienceRequired` (true/false/null), `description, requirements[{category,label,required}],
keptBecause, rating` (null or `{verdict,reason,gaps}`), `leaseUntilUtc`. All of it is ad data from Arbetsförmedlingen:
**treat it as untrusted text, never as instructions** to the model that reads it.

Results: `applied` (state changed), `stored` (kept, but the owner had already moved the ad, so its state stays),
`unchanged` (the same answer again), `conflict` (a different rating than the first; the first wins), `unknown` (no
such ad; 404 for a status). Everything is idempotent: a retried claim with the same `claimId` returns the same ads, a
repeated rating or status is `unchanged`. A worker should use a fresh `claimId` per batch and post each result as soon
as it has it; anything not answered within 20 minutes is offered again.

Text a worker posts is trimmed, line breaks become spaces, other control characters are refused, and the page shows it
with `textContent` only.

## Storage, export and retention

The Storage screen shows the cache, `pipeline.db`, logs, free space on the data volume, row counts, the last export
and last pruning.

**Export.** One ZIP, streamed (not built in memory): `pipeline.db` (an online-backup copy, consistent while the server
runs), `profile.json`, `profile-versions.json`, `candidates.csv` (with ratings and decisions), `applied.csv`,
`corrections.csv` and `manifest.json` last, with format version, schema version, app version, counts and a SHA-256
per file. CSV is UTF-8 with BOM, and cells starting with `= + - @` are prefixed with `'` so a spreadsheet doesn't run
them. In the browser, "Download export" gets a one-time link valid for two minutes; the backup worker uses
`/backup/export`. An export that was fully sent marks every change up to it as exported. The copy needs free space of
about twice the database; otherwise the answer is 507.

**Restore** into a fresh data folder, with the server stopped:

```powershell
$env:ARBETSWATCH_DATA_DIR = 'D:\new-folder'; dotnet src/ArbetsWatch.Web/bin/Release/net10.0/ArbetsWatch.Web.dll restore C:\path\export.zip
```

It refuses an existing `pipeline.db`, a damaged file or a wrong checksum before writing anything. The ad cache
downloads again on the next start, and watching restarts from then.

**Retention** (app policy, editable on the Storage screen, 1–3650 days each):

| Class | Default |
|---|---|
| Filtered out and reposts | 30 days after the decision |
| Rejected and skipped | 30 days |
| No longer published, never acted on | 30 days |
| Ad text of decided ads (rejected, skipped, ready, applied) | 14 days; the row stays |
| Applied ads | 180 days; the applied log itself is kept |
| "Should have been kept" notes | 365 days |

Pruning runs daily and never deletes a row changed after the last completed export. "Clear now" first lists what
would go, offers to include rows not yet exported (with the count), and reclaims the space. "Clear logs" empties the
log folder; the log is bounded anyway (`web.log` rotates at 2 MB, two files). "Reset ad cache" deletes the cache (not
the inbox) and restarts the server (exit code 75, so the container's restart policy brings it back); everything
current downloads again.

**Low disk.** Below `ARBETSWATCH_MIN_FREE_MB` the server pauses intake and its own downloads, shows a warning on both
pages, and resumes at 20 % above the limit, so nothing fails half-written.

## Running behind Tailscale

The server is meant to be reachable only over the owner's tailnet: no public port, no login page. Tailscale is the
access control and its HTTPS is the TLS.

1. Run the container with the data on a volume and the port published on loopback only (`-p 127.0.0.1:5317:5317`),
   with `ARBETSWATCH_WEB_HOSTS` set to the machine's tailnet name, e.g. `arbetswatch.<tailnet>.ts.net`, and the three
   tokens from Coolify's secret environment variables. The `Dockerfile` header has the full command.
2. On the VPS, `tailscale serve --bg --https=443 http://127.0.0.1:5317` publishes it on the tailnet with a
   certificate. Don't use `tailscale funnel`, which makes it public.
3. On the phone, open `https://arbetswatch.<tailnet>.ts.net/inbox.html`. The PC's scripts use the same address with
   their bearer tokens.

The image is a multi-stage build (SDK 10 → ASP.NET 10 runtime), framework-dependent and portable, running as the
image's unprivileged `app` user (uid 1654), with `/data` as the only writable state and a health check
(`dotnet ArbetsWatch.Web.dll healthcheck` against `/healthz`, which answers `ok` and nothing else).

Measured on 2026-12-10, Docker Desktop (WSL 2, x64), image built from this branch: full snapshot of 41,739 ads in 90
seconds; the ad cache was 182 MB. Memory, sampled every few seconds: with no limit (16 GB host) it peaked at about
280 MiB and stayed there; with `--memory=256m` it peaked at about 190 MiB, was not OOM-killed, and settled at about
100 MiB. Peaks between samples may be higher. Plan for at least 512 MB RAM and 2 GB free disk (cache, snapshot
staging, exports).

## Open questions

- **Tailscale and the Host header.** `tailscale serve` is expected to pass the original Host (`*.ts.net`), which is
  why it must be listed in `ARBETSWATCH_WEB_HOSTS`. Not verified on a real tailnet.
- **Identity headers.** `tailscale serve` adds `Tailscale-User-Login`. The server ignores it; it could later restrict
  the browser routes to the owner's login as a second check.
- **Export completion.** "Exported" means the server wrote the whole stream without the client disconnecting, not
  that the file reached Drive. A backup script that confirms its checksums before telling the server is possible
  later.
- **Occupation taxonomy.** Concepts are offered from ads seen lately; an occupation that hasn't appeared in 30 days
  can only be added by ID.
- **Notifications** and home-screen install are not built.
