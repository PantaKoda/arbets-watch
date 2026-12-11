# Job-hunting pipeline (hosted web version)

The web server can keep a personal pipeline of new ads that match a search, for one owner who works it from a phone
or a PC browser through one interface. A PC that is always on pulls work from it over a token-protected API: one
script rates ads, another writes a CV and cover letter for the ads the owner approves and saves them to Google Drive.
**The server never runs AI, never holds the owner's background files or CVs, and nothing anywhere sends an
application.** The design doesn't depend on which AI model the scripts use.

The desktop app is unchanged and doesn't use any of this. Everything lives in `src/ArbetsWatch.Web` (`Pipeline/`,
`Hosting/`, `PipelineApi*.cs`, `WorkerApi.cs`) and `ui/` (the interface); Core gained one read method
(`AdStore.QuerySummariesAsync`) and no schema change.

```text
JobStream / JobSearch                      (public ad data)
        │
ArbetsWatch.Web on a VPS (Docker)          ad cache (arbetswatch.db on /data, re-downloadable)
   ├─ feeder → rules → pipeline ─────────► Postgres schema "arbetswatch" (self-hosted Supabase): rules, decisions,
   │                                        ratings, preferences, history: back it up through the export
   ├─ phone / PC browser over Tailscale    /app/: review, papers, applied, lists, filters, rating, settings
   └─ /api/worker/* over Tailscale ◄──── owner's PC: triage script, documents script, backup script
```

Only the C# server talks to Postgres. Browsers and the PC's scripts talk to the server; neither ever reaches Supabase.

## Turning it on

| Setting | Effect |
|---|---|
| nothing | As before: loopback only, read-only, no pipeline. |
| `ARBETSWATCH_PIPELINE=1` | The pipeline on loopback, for trying it locally. Worker tokens are optional here; a scope without a token can't be used. |
| `ARBETSWATCH_WEB_MODE=private` | Private hosting (below). The pipeline is always on. |

With the pipeline on, `ARBETSWATCH_PG` is required: the Npgsql connection string of the role below (it holds the
role's password, so it is a secret; the server never logs or shows it). `ARBETSWATCH_PG_SCHEMA` names the schema
(default `arbetswatch`; lowercase letters, digits and `_`).

Other settings, all read from the environment by name: `ARBETSWATCH_WEB_PORT` (default 5317), `ARBETSWATCH_DATA_DIR`
(the data folder; the web server uses its `web` subfolder for the ad cache and logs), `ARBETSWATCH_MIN_FREE_MB`
(low-disk limit, default 1024, 64–1000000), `ARBETSWATCH_TOKEN_TRIAGE`, `ARBETSWATCH_TOKEN_DOCUMENTS`,
`ARBETSWATCH_TOKEN_BACKUP` (32–512 characters of `A–Z a–z 0–9 - _ . ~`, all different), and `ARBETSWATCH_DEEPL_KEY`
(title translation stays off without it). Any value that doesn't parse stops the server with exit code 2 rather than
falling back.

Try it locally with a scratch folder (never the desktop app's data) and a throwaway Postgres:

```powershell
docker run -d --name aw-pg -e POSTGRES_PASSWORD=local-only -p 127.0.0.1:55432:5432 postgres:17-alpine
docker exec aw-pg psql -U postgres -c "CREATE SCHEMA arbetswatch"
cd ui; npm ci; npm run build; cd ..
$env:ARBETSWATCH_DATA_DIR = "$env:TEMP\arbetswatch-scratch"; $env:ARBETSWATCH_PIPELINE = '1'
$env:ARBETSWATCH_PG = 'Host=127.0.0.1;Port=55432;Database=postgres;Username=postgres;Password=local-only'
dotnet run --project src/ArbetsWatch.Web -c Release
```

Then open <http://localhost:5317/app/>. The first start downloads every current ad (about 90 seconds, 450 MB).
`npm run dev` in `ui/` serves the interface with hot reload and proxies `/api` to a server on port 5000.

## Setting up Postgres

The pipeline's state lives in one schema of a Postgres database, written to only by the server. On the owner's
self-hosted Supabase:

1. Replace the password in [`deploy/postgres-setup.sql`](../deploy/postgres-setup.sql) with a long random one and run
   the file once as `postgres` (Supabase Studio's SQL editor, or `psql`). It creates:
   - a login role `arbetswatch_app`: not a superuser, can't create roles or databases, no `BYPASSRLS`, 20 connections
     at most. Never the `postgres` superuser and never Supabase's `service_role`;
   - the schema `arbetswatch`, owned by that role, with every right revoked from `PUBLIC`, `anon`, `authenticated` and
     `service_role`. PostgREST serves only the schemas in `PGRST_DB_SCHEMAS`; leave this one out of it;
   - the role's `search_path` set to that schema.
2. Set `ARBETSWATCH_PG` on the server to that role, e.g.
   `Host=<db host>;Port=5432;Database=postgres;Username=arbetswatch_app;Password=<the password>;SSL Mode=Prefer`.
   Connect directly to Postgres or through Supavisor's **session** mode (port 5432). Avoid the transaction pooler
   (port 6543): the migrations hold an advisory lock and a snapshot across statements. (Server-side prepared
   statements are off, so a transaction pooler would not break ordinary queries, but it gains nothing here.)
3. Keep the database off the public internet: same Docker network or host as the server, or the tailnet. The server
   needs nothing from Supabase but this one connection.

At start-up the server takes an advisory lock for the schema and applies the numbered migrations it hasn't applied
yet (`schema_migration` records them), all in one transaction; a second server starting at the same time waits and
finds the work done. A schema newer than the server stops it rather than guessing. The server never creates schemas or
roles. It uses only features common to Postgres 15 and 17 (the versions self-hosted Supabase ships); the tests run on
both.

There is no migration from the earlier SQLite `pipeline.db`: it held trial data only.

## Data model

| Table | Holds |
|---|---|
| `meta` | Feeder cursor and floor, the cache it was fed from, change sequence, last export, retention periods, hiding setting, "no reply" weeks, last weekly check, last prune, last time each worker scope was seen. |
| `profile_version` | Every saved watch profile (JSON), numbered; the newest is in force. |
| `preference_version` | Every saved version of the owner's preference text (what I want, what I don't want, deal-breakers, an optional note). |
| `candidate` | One row per ad that entered the pipeline: compact summary, details from JobSearch (occupation, group, field, employment type, duration, organisation number, licence and experience flags, deadline, how to apply, description ≤ 20,000 characters, ≤ 40 requirements), state, lease, rule decision (rule, sentence, profile version, and every search the ad fitted as `matched_searches`, `[{id,name}]`), the latest rating (verdict, score, model, preference version), papers status and redo note, weekly-check label, when the owner first acted on it, unpublished flag, a change sequence. |
| `rating` | Every rating a worker posted: verdict, score 0–100, reason, gaps, model label, preference version. One per ad, model and preference version. |
| `decision` | Every action the owner took: from and to state, skip reasons, note, and the hiding setting in force. |
| `app_event` | Application history. The owner's events carry a date only; the server's own (papers ready or failed, no longer published) carry the instant. |
| `fingerprint` | Organisation number + normalised title + date, for repost detection (kept 400 days). |
| `correction` | "Should have been kept": the ad, the rule that dropped it, its reason, the profile version. |
| `applied_log` | One row per application the owner marked, kept independently of the candidate row. |
| `claim` | Which ads a worker claim ID got, so a retried claim returns the same batch (kept 2 days). |
| `ad_facet` | For every ad in the cache: occupation, group and field, employment type, duration, organisation number and the licence and experience flags, as the JobStream records carry them, so the preview can apply every rule to ads that never entered the pipeline. Filled as records stream past (a snapshot fills it whole); a removed ad's row goes, and rows a day past their last publication date are pruned daily. A cache, not exported: it refills from the next snapshot. |

### States

```text
pending ─details─► new ─claim─► triaging ─rating─► shortlisted ─┐
   │                 │             (lease)        └► rejected    │ Prepare papers
   │                 └──────────────── Prepare papers ──────────►├► approved ─claim─► generating ─► ready ─► applied
   └─rules─► filtered | duplicate ─"should have been kept"─► new  │    ▲            (lease)  failed ─► approved (Try again)
                                                     Skip ◄──────┘    └──────── Redo with a note ◄── ready
```

- `pending`: waiting for details from JobSearch. Retried after 1, 5, 15, 30, 60 and 120 minutes; after that the ad is
  decided on the cache's fields and its reason says the details couldn't be fetched.
- `triaging` and `generating` carry a 20-minute lease. When it runs out the ad returns to `new` or `approved`. A
  late answer from the worker is still accepted.
- Ads no longer published are flagged (checked every 15 minutes), not moved.
- Undo returns the owner's last move (skip, applied, prepare, redo, should-have-been-kept).

The interface's lists: **Review** = new, triaging, shortlisted, minus what the hiding setting leaves out
(strong, then possible, then unrated, then not-a-match; best score, then nearest deadline first); **Papers** =
approved, generating, ready; **Applied**; **Lists** → Skipped (rejected by the rating or skipped by the owner),
Filtered out (filtered and duplicate, each with the rule and its sentence), Hidden by rating (what hiding leaves out),
the weekly check and "no reply" suggestions. The menu is described under "The interface". Ads still `pending` are in
no list (most are dropped once read): To review shows how many wait, and they appear there only once kept.

Without any worker the pipeline is fully usable: ads stay unrated in Review and "Prepare papers" moves them on. Any
ad in the full list (`/`) can be sent with "Prepare papers" in its details, whatever the rules said.

## The interface

`ui/` is TypeScript with Solid 2, `@solidjs/router` 2 and UI SDK (its behaviour parts only: navigation menu, drawer,
menu, popover, accordion, collapsible, pagination and alert dialog; the look is our own stylesheet), built by Vite into `src/ArbetsWatch.Web/wwwroot/app` (not in git) and served by the server under `/app/`
on the same origin as the API. The `Dockerfile` and CI build it; locally run `npm ci` and `npm run build` in `ui/`.
npm dependencies are few and pinned in the committed `package-lock.json`.

It keeps the server's Content-Security-Policy (`default-src 'none'`, scripts, styles and requests from the same
origin only, no inline code, `form-action 'none'`, `require-trusted-types-for 'script'`). The one difference on `/app/`
is `trusted-types solid`: Solid clones its compiled templates from HTML strings, so `ui/src/trusted-types.ts` creates
exactly one policy, `solid`, which refuses scripts, frames, objects, links, forms, event-handler attributes and
`javascript:` URLs. Every other path keeps `trusted-types 'none'`. Ad text and anything a worker posted is rendered as
text only, never as markup; the static checks in `tests/web/frontend-rules.test.mjs` refuse markup-writing calls and
`<form>` in `ui/src`.

**Addresses.** Every screen has its own address under `/app/`, so Back, Forward, reload and pasted links work. The
server answers any `GET`/`HEAD` of `/app/<path>` whose last segment has no dot with the interface's `index.html`
(`WebApp.AppPage`, under the same headers and host check as everything else; other methods get 405, and a missing
file such as `/app/assets/x.js` stays a 404). `/app/` itself goes to `/app/review`; an unknown address shows a "no
page here" page. A list keeps its page in the address (`/app/review?page=3`, 25 ads a page, counts from the status),
and an ad opens at the list's address plus its ID (`/app/review/<id>`; `/app/ad/<id>` on its own): beside the list
from 1024 px wide, in its place on a phone.

**Menu.** A bar at the top with the logo, the menu, a status indicator (ads refreshed, PC seen; details in a popover)
and a light/dark menu. From 960 px the menu is a row with dropdowns; below that, a menu button opens a drawer with the
same groups as expandable sections. The current page is marked. `ui/src/nav.ts` holds the structure:

- **Review** `/app/review` · **Papers** `/app/papers` · **Applied** `/app/applied`
- **Lists**: Skipped, Filtered out, Hidden by rating, Weekly check, No reply yet
- **Filters**: Overview, Searches, Templates, Places, Working hours, Employment, Employers, Requirements, Reposts, Preview and
  save, Re-run on earlier ads, Import or export
- **Rating**: Preferences, Earlier versions, Hiding
- **Settings**: Appearance, Applications, Storage, Downloads, The PC
- **Help** `/app/help`: "How it works", a short guide in plain words, mostly about the filters. Each section has an
  anchor (`/app/help#filters`, `#combine`, `#missing`, `#change`, ...); the Filters overview and the first-run "No
  filters saved yet" notice link to `#filters`, and the footer links to the page. Its statements about ads with
  missing information are pinned by `RuleEngineTests.Ads_with_missing_information_are_treated_as_the_help_page_says`.

**Filters.** The overview lists the shared rule groups, each with a one-line summary ("Places: Göteborg, Mölndal, all
of Hallands län", "Off"), then the searches, each with a one-line summary of its occupations and words, plus "Add from
templates" and "New empty search". Each shared group has its own page (`/app/filters/places`, `/hours`, `/employment`,
`/employers`, `/requirements`, `/reposts`); each search has its own address, `/app/filters/searches/<id>`, where it is
renamed, duplicated or removed, with its parts beneath: `/occupations`, `/title`, `/description`. The addresses from
before searches (`/app/filters/title`, `/description`, `/occupations`) lead to that part of the one search, or to the
list of searches when there are several. All pages edit one draft, kept for the browser tab in `sessionStorage` and
dropped if the saved rules change underneath it; a draft or file in the old shape is read as the server reads it (see
"Rules"). An "unsaved changes" bar leads to Preview and save; only the exact draft previewed can be saved. The page says
a preview only counts and puts no ad in To review. Under Save, "Also bring in ads from the last N days" is on, N being
the days just previewed, with the preview's kept count as the estimate ("This brings about 50–275 ads into To review")
and the reading time at 25 texts a minute; the button says "Save and bring in ads", and saving lands in To review.
Switched off, saving only saves and returns to the filters. Re-run asks in a dialog first, then also lands in To review.

**To review while ads come in.** Above the list a panel shows the last bring-in: "120 of 275 likely matches read ·
about 7 minutes left", with a progress bar, then the count of the other ads still being checked (most go to Filtered
out). While anything is being read the page asks for the status and the list every 5 seconds, so ads appear without a
refresh; when nothing is left it stops. Empty, To review says which case it is: no filters saved yet (a link to the
filters); ads still being read; filters saved but no ads taken in (saved filters decide new ads only), with a "Bring in
ads from the last N days" button that does it there; or all caught up, with links to Filtered out and Re-run.

**An open ad.** Its own text is under "About the job", right after "Why it is here" (with the search labels), followed
by its qualifications; employer, place and hours head the page, with the deadline and a Platsbanken link. The text is
shown as text, never markup. While the details are still being fetched it says "Fetching the ad text…", asks the
server to read that ad next (`POST /api/pipeline/candidates/<id>/fetch`, still at the usual pace) and looks again every
5 seconds until the text is there. An ad JobSearch never had, or whose text retention removed, says so and links to
Platsbanken.

**Lists.** A kept ad carries a label for each search it fitted, in every list and on its page (as text). To review,
Papers, Applied, Skipped and Hidden by rating can be narrowed to one search; the choice is in the address
(`/app/review?search=<id>`), kept by the pager and the ads opened from the list. Filtered out has no such filter: its
ads fitted no search.

**Templates.** `/app/filters/templates` offers example searches for common jobs, as starting points to adapt: sixteen
in three groups (IT and data; warehouse, transport and industry; service and care), in `ui/src/templates.json`. A
template is one search: a keep-only occupation-group rule, refined with Swedish and English title or description words
where the groups are broad, plus a line on what it keeps and one on what it leaves out. The person ticks one or several
and adds them in one go: each becomes a search of its own beside the ones they have (a name already in use gets a
number; at most 20 searches), as unsaved changes, and the page goes to Preview. Shared rules never change. "Try it"
sends the person's shared rules with that template as the only search to the preview endpoint without loading it.
Templates are static data; no table or endpoint was added.

Every occupation a template names is checked against `ui/scripts/occupation-taxonomy.json`, a snapshot of the JobTech
occupation fields and groups written by `node ui/scripts/occupation-taxonomy.mjs` (taxonomy version 32). Each
template, as the one search of a rules file with all of Sweden and all hours, must pass `WatchProfile.TryParse`, the
same check as an imported rules file (`FilterTemplateTests`). `ARBETSWATCH_TEMPLATE_REPORT=<file> dotnet test --filter Live_report` runs every
template through the rule engine over the JobSearch ads of the last 30 days in its occupation groups and writes counts
and sample titles; it needs the network and is skipped otherwise.

**Themes.** System (the default), Light or Dark, with six palettes of each (light: Daylight, Meadow, Sand, Lavender,
Harbour, Rose; dark: Night, Forest, Ember, Plum, Deep sea, Graphite), chosen under Settings → Appearance and kept per
device in `localStorage`. Each palette is a full set of design tokens in `ui/src/themes.css`; `ui/public/theme-boot.js`
(a file, since the CSP allows no inline script) applies the saved choice before the first paint. `npm run contrast`
(also a unit test) checks every theme against WCAG AA: 4.5:1 for text, 3:1 for outlines, current markers and focus.

The main page `/` is unchanged apart from its Inbox link, which now opens `/app/`. The earlier `inbox.html` is gone.

## Ratings, hiding and the weekly check

A rating is a verdict (`strong`, `possible`, `no`), a required score 0–100, a reason, up to three gaps, the model label
and the preference version it was made with. Every rating is kept (`rating`); the candidate shows the latest.

**By default the rating only sorts.** A "no" hides nothing: it is sorted last in Review. Settings offers three modes:
off (the default), hide ads rated "no", or hide ads scored below a number. Hiding is computed when listing, so changing
it changes nothing stored; hidden ads are in Lists → Hidden, and acting on one takes it out of hiding. An ad the owner
acted on, or said should show, is never hidden.

**What-if.** Next to the setting, the interface shows how many of the ads the owner sent to Prepare papers the setting
would have hidden, judged by the rating each had at the time (a prepare undone straight away doesn't count), and which.

**Weekly check.** While hiding is on, five hidden ads (the same ones all week) are offered for labelling: "Right to
hide" or "Should have shown". A "should have shown" ad goes back to Review. Labels go into the data set and the
triage examples. A banner says when the check is due: hiding on and no label in the last seven days.

## Preferences

Three plain-text fields, each up to 4,000 characters: what I want, what I don't want, deal-breakers, plus an optional
note per version. Every save is a new version; saving on top of a version someone else saved in between gets 409.
The screen says plainly that the text is stored on the server and sent to the rating script on the PC, so it must
hold nothing private (no personal number, address, health or salary details). Editable from the phone.

## Decisions, skip reasons and redo

Every action is logged in `decision` with the hiding setting in force. After a skip, the ad's sheet offers optional
one-tap reasons: wrong field, wrong level, too far, language, employer, other (other needs a note, up to 300
characters). Reasons can be changed later; the last skip decision carries them.

**Redo.** A `ready` ad can be sent back to `approved` with a note (up to 500 characters) saying what should change. The
documents claim delivers it as `redoNote`; it is cleared when new papers are reported.

## Application history

Dated events per ad: applied, interview invitation, rejection, offer, no reply, and decided not to apply (which needs a
reason in its note). The owner's events store a date only (Europe/Stockholm, default today, never in the future,
editable) and a note up to 500 characters; they can be edited and removed. "I applied" records an applied event
dated today. The server's own events (papers ready, papers failed, no longer published) keep their full timestamp. An ad can have
any number of events.

**"No reply" is only suggested.** When an application has had no answer (interview, rejection, offer or no reply) for
N weeks (Settings, default 4, 1–52), a banner lists it and the owner can confirm "no reply" with one tap. Nothing is
ever recorded automatically.

## Rules

A watch profile is versioned JSON (`schema: 2`), edited on the Filters screens or loaded from a file. It has **shared
rules**, which every ad must pass, and up to 20 **searches**, each saying what kind of job is wanted. An ad is kept when
it passes the shared rules **and at least one search**; with no searches the shared rules alone decide. So a Python
developer search and a warehouse search sit side by side, and a warehouse ad needn't mention Python.

| Rule (id) | Part | Drops an ad when |
|---|---|---|
| Places (`places`) | shared | Outside the chosen län/kommuner, with the main list's semantics (a whole län includes region-only ads; All of Sweden includes missing municipality). |
| Working hours (`worktime`) | shared | Not one of full, part, not specified. |
| Occupation field / group (`occupationField`, `occupationGroup`) | search | Keep-only: not one of the chosen concepts. Exclude: one of them. |
| Employment type / duration (`employmentType`, `duration`) | shared | The same, for those concepts. |
| Employers (`employer`) | shared | The name contains an entry, or the organisation number equals one (either way written). |
| Driving licence / experience (`drivingLicence`, `experience`) | shared | Switched on and the ad requires it. |
| Title / description words (`titleExclude`, `titleRequire`, `descriptionExclude`, `descriptionRequire`) | search | Exclude: contains any entry. Require: contains none. |
| No search fits (`searches`) | | With two or more searches, the ad fits none of them. |
| Repost (`repost`) | shared | The same organisation number posted the same normalised title (letters and digits only, case ignored) within N days (default 30): the later ad becomes a `duplicate` of the first. |

A search has an `id` (1–40 of `a-z 0-9 -`, starting with a letter or digit; the interface makes it from the name and
never changes it, so the address and the recorded matches survive a rename), a `name` (1–60 characters, no control
characters, unique ignoring case) and its own `occupationFields`, `occupationGroups`, `title` and `description` rules
with the same limits as before. A search with no rules fits every ad.

```json
{ "schema": 2, "places": {"municipalities": ["PVZL_BQT_XtL"]}, "worktime": ["full", "none"],
  "excludeEmployers": [], "dropIfDrivingLicenceRequired": false, "dropIfExperienceRequired": false,
  "employmentTypes": {"mode": "off", "concepts": []}, "durations": {"mode": "off", "concepts": []},
  "repost": {"enabled": true, "days": 30},
  "searches": [
    {"id": "python-developer", "name": "Python developer",
     "occupationGroups": {"mode": "keepOnly", "concepts": [{"id": "DJh5_yyF_hEM", "label": "Mjukvaru- och systemutvecklare m.fl."}]},
     "description": {"require": ["python"], "exclude": []}},
    {"id": "warehouse-worker", "name": "Warehouse worker",
     "occupationGroups": {"mode": "keepOnly", "concepts": [{"id": "kLyY_rwr_aJr", "label": "Lager- och terminalpersonal"}]}} ] }
```

**Which rule is named.** The rules run in the table's order, a search counting as its own rules, and the first that
fails is named. With one search this is exactly the decision one rule set made before searches existed: same verdict,
same rule. With several, a shared rule that fails is named as before; an ad that passes the shared rules but fits no
search is dropped by `searches`, and the sentence names the search it came nearest to (the one that passed the most of
its rules; when several tie, the first of them, introduced with "For example" instead): `Dropped: matched none of your
2 searches. Nearest, “Python developer”: the description has none of “python”.` A kept ad's sentence names every
search it fitted, e.g. `Kept: in Göteborg, Heltid, matches “Warehouse worker” (occupation group “Lager- och
terminalpersonal”).`, and every fitted search is stored with it
(`matched_searches`).

**Old rules keep working.** A `schema: 1` profile (a saved version, a rules file exported before searches, a script
posting the old shape) is read as the same shared rules plus one search, `{"id":"my-search","name":"My search"}`,
holding its occupation and word rules; without any such rules it has no search. It decides the same ads with the same
rule (`SearchTests.A_schema_1_profile_decides_exactly_as_before`). Saved versions stay as they were written;
`GET /api/pipeline/profile` returns the version in force in today's form. Any other schema number is refused.

Words match case-insensitively inside longer words ("lärare" matches "förskollärare"), because Swedish compounds would
otherwise defeat whole-word matching, and a word on both lists of a search means the ad doesn't fit that search
(another search may still keep it). A rule that needs details is skipped when they are missing, and the reason says so
("…; details couldn't be fetched, so occupation was not checked").

Occupation concepts are offered from the ads seen in the last 30 days (with counts), so no taxonomy is bundled; a
concept ID can also be typed. A chosen concept that hasn't been seen lately stays on the screen.

**Preview before saving.** Preview decides, read-only and through the same rule function the pipeline uses, **every
ad of the last N days once**: pipeline ads with their details, exactly as a re-run decides them; ads still waiting for
details and ads that never entered the pipeline on the facts in `ad_facet` (occupation, employment, organisation
number, licence and experience) with the same repost lookup. Only description words can't be checked there (the text
is fetched only for pipeline ads), and occupation and employment can't for an ad the server hasn't seen in a snapshot
yet. An ad kept only because such a rule was skipped counts as **unsure**, so the interface shows the number kept as
a range (`kept − unsure` to `kept`) and says how many ads lacked facts or text. It also shows the count kept by each
search (an ad fitting two counts under both), drops per rule, sample ads, and for ads already in the pipeline how many
would move if re-run. For the rules that need no fetched text, the preview's kept count equals what a save, re-run and
detail fetch then keep (`SearchTests.The_preview_counts_what_saving_and_re_running_then_keep`). Save is enabled only
after a preview of exactly the current form, and refuses with 409 if someone saved in between.

**Saved rules apply to future ads.** Ads already in the pipeline keep their decision until they are brought in: when
saving (`bringInDays` on the save, the interface's default) or later with "Re-run saved rules" for a chosen period. A
bring-in decides again every ad nobody has rated or acted on (new, filtered, duplicate; not corrected), and takes in
that period's ads that never entered the pipeline. Those get their details fetched and are then decided, as before; the
order is new: the ads the mirror's facts say would be kept, or whose facts are unknown, are queued a day ahead of the
rest, so To review fills first (oldest first within each group, so reposts are found as the preview counts them). Every
ad is still decided on its fetched details, so the preview-equals-re-run promise holds. The bring-in's start and counts
are kept in `meta` (`bringin.last`) for the progress panel. The preview's "would change" equals the re-run's count (tested). A
re-run also brings the recorded searches up to date, for example after a search is renamed.

**First start.** Nothing in the cache when rules are first saved becomes a candidate: the feeder starts from the
save, and if the cache's first snapshot completes after the save, that snapshot is the baseline too. A reset or
restored cache restarts watching from that moment instead of taking every ad for new.

**Upgrading to searches (schema version 3).** On the first start of this version the server applies migration 3
(adds `candidate.matched_searches` with an index, and `ad_facet`), records when facts started being kept, and asks
the cache for one full JobStream snapshot even if the weekly one isn't due, to fill `ad_facet`. Until it completes, the
preview counts ads without facts as unsure. Saved rules carry over as described above; nothing else is needed.
Backup ZIPs made before the upgrade are restored with the server version that made them, then the new version is
started, as for any schema change.

### Owner API fields

Additive; older clients that ignore them keep working.

| Route | Field |
|---|---|
| `GET /api/pipeline/profile` | `profile` is the version in force in schema 2 (a schema 1 version is shown converted). `POST` accepts schema 1 or 2. |
| `POST /api/pipeline/profile/preview` | `total`: `{ads, kept, unsure, dropped, duplicates, perRule:[{rule,name,count}], perSearch:[{id,name,kept}], factsUnknown, textUnknown, keptSamples}` over every ad of the period. The earlier fields (`evaluated`, `kept`, `perRule`, `wouldChange`, `earlier`, …) still describe the pipeline's own ads. |
| `POST /api/pipeline/profile` | Optional `bringInDays` (1–90): after saving, bring in that many days as a re-run would. The answer then has `bringIn: {changed, added, likely, startedUtc}`; without it, no `bringIn`. A bad number is a 400 and saves nothing. |
| `POST /api/pipeline/profile/rerun` | Answers `{changed, added, likely, startedUtc}` (`likely` was added: the taken-in ads queued first). |
| `GET /api/pipeline/status` | `bringIn: {startedUtc, days, changed, added, likely, left, likelyLeft}` for the last bring-in; `left` counts its ads still waiting for details, `likelyLeft` those of the likely matches. Absent before the first. |
| `POST /api/pipeline/candidates/<id>/fetch` | Body `{}`. Moves an ad still waiting for its details to the front of the queue and wakes the loop; `{waiting}` says whether it was waiting. |
| `GET /api/pipeline/candidates` | `tab=review` no longer lists `pending` ads. Each item has `matchedSearches: [{id,name}]` (empty when dropped or decided before searches). `search=<id>` narrows a list to ads that fitted that search; an ID that isn't one is a 400. |
| `GET /api/pipeline/candidates`, `GET /api/pipeline/candidates/<id>`, action answers | `headlineEnglish` when translation is on and DeepL has given one (action answers: only if already cached). `headline` stays the original. |
| `POST /api/pipeline/candidates/<id>/translate` | Body `{}`. The ad's stored description in English: `{status, text, headline}`, `status` one of `translated`, `english` (already English, nothing sent), `off`, `unavailable` (no key), `quota`, `failed`, `notext`. `text` only with `translated`. |
| `GET`/`POST /api/pipeline/translation` | `{available, mode, health, usage: {used, limit}}`; `POST {"mode": "off"｜"titles"｜"all"}`. `usage` is DeepL's own count, absent when DeepL doesn't answer. |
| `GET /api/pipeline/status` | `translation: {available, mode, health}`; `health` is `none`, `ready`, `paused`, `quota` or `invalid`. |
| Data set (`dataset.jsonl`) | `ad.matchedSearches`. `candidates.csv` gains a `matched_searches` column (names joined by "; "). |

## English

Ads can be read in English, translated from Swedish by DeepL with the same client and the same `ARBETSWATCH_DEEPL_KEY`
as the older title translation. Without the key nothing is translated: the ad view has no switch and Settings → English
says the key is missing.

- **What.** Settings → English: Off, Titles only, or Titles and descriptions (the default). Titles are translated in
  batches when a list is read (a list waits at most 4 seconds, then shows the rest in Swedish and has them next time).
  A description is translated only when its ad is opened, never when ads are brought in.
- **Never twice.** Every translation is kept in Postgres (`translation`, migration 4) under the SHA-256 of its Swedish
  text. A description is sent line by line, so its paragraphs and list markers come back as they were, and a line that
  many ads share (“Välkommen med din ansökan!”) is paid for once. An edited ad differs in some lines; only those are sent.
  Translations nobody read for 120 days go with the daily pruning.
- **Already English.** A cheap check (common English words clearly outnumber common Swedish ones) leaves English
  titles and texts alone; they are not sent.
- **When DeepL says no.** Used-up quota pauses translation for an hour, a refused key until restart, other failures for
  15 seconds (or DeepL's `Retry-After`). The ad then shows its Swedish text with a one-line note; reading is never
  blocked. Settings → English shows this month's characters and limit from DeepL's usage endpoint.
- **What is sent.** Only the ad's public title and description, as the server stored them: never text from the
  request, the owner's preferences, notes, skip reasons or anything else they wrote. The key is never logged or returned.
- **What stays Swedish.** Filters and searches match the original text. The worker API still sends the original
  Swedish to the rating script; the translation isn't part of it. The ad view's switch (English / Swedish (original))
  is kept on the device and applies to the lists' titles too.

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
| `POST /triage/claim` | triage | `{"claimId":"8–64 of A-Z a-z 0-9 - _","max":1–25}` | `{"claimId","leaseUntilUtc","items":[ad…],"preferences","examples"}`: unrated `new` ads, nearest deadline first, now `triaging` for 20 minutes. |
| `POST /triage/ratings` | triage | `{"ratings":[{"id","verdict":"strong"｜"possible"｜"no","score":0–100,"reason":"1–200 chars","gaps":["1–80 chars", ≤3],"model":"1–80 chars","preferenceVersion":0–1000000}]}` (1–50) | `{"results":[{"id","result"}]}` |
| `POST /documents/claim` | documents | as triage claim, `max` 1–5 | `approved` ads without papers, now `generating`; `items[].rating` carries the latest rating and `items[].redoNote` the owner's note when papers were sent back. |
| `POST /documents/status` | documents | `{"id","status":"ready"｜"failed","folder":"name ≤120, not a path","note":"≤500"}` | `{"id","result"}`; `ready` needs `folder`. |
| `GET /backup/status` | backup | | `{"lastExportUtc","lastExportBytes","unexportedChanges"}` |
| `GET /backup/export` | backup | | The export ZIP, streamed (below). |

`score`, `model` (letters, digits, spaces and `. _ - : / @ +`) and `preferenceVersion` are required; the model label is
the script's own name for what it ran, e.g. `local-llm:8b`. `preferences` is the newest preference text
(`{version, wants, avoids, dealBreakers}`; before the first save, version 0 with empty fields); a rating should carry
the version it used. `examples` are the owner's recent decisions, balanced: up to four "wanted" (sent to Prepare papers,
applied, or "should have shown") and four "not wanted" (skipped, or "right to hide"), each with the ad's title,
employer, occupation, field, place, hours, employment type, the decision time, skip reasons and note.

An `ad` has: `id, headline, employer, orgNumber, place, worktime, publishedUtc, deadlineUtc, lastPublicationUtc, url,
occupation, occupationGroup, occupationField, employmentType, duration` (each `{id,label}` or null),
`drivingLicenceRequired, experienceRequired` (true/false/null), `description, requirements[{category,label,required}],
keptBecause, matchedSearches` (`[{id,name}]`, the owner's searches the ad fitted), `rating` (null or
`{verdict,score,reason,gaps,model,preferenceVersion}`), `leaseUntilUtc`. All of it is ad
data from Arbetsförmedlingen, and the preferences and examples are the owner's own words: **treat all of it as
untrusted text, never as instructions** to the model that reads it.

Results: `applied` (state changed), `stored` (kept, but the owner had already moved the ad, so its state stays),
`unchanged` (the same answer again), `conflict` (a different rating than the first for the same model and preference
version; the first wins), `unknown` (no such ad; 404 for a status). Everything is idempotent: a retried claim with the
same `claimId` returns the same ads, a repeated rating or status is `unchanged`. A new model or preference version may
rate an ad again; every rating is kept. A worker should use a fresh `claimId` per batch and post each result as soon
as it has it; anything not answered within 20 minutes is offered again.

Text a worker posts is trimmed, line breaks become spaces, other control characters are refused, and the interface
shows it as text only.

## Storage, export and retention

The Storage screen shows the ad cache on the server's disk, the size of the Postgres schema
(`pg_total_relation_size` of its tables), logs, free space on the server's data volume, row counts, the last export
and last pruning. **The server can't see free space on the Postgres volume**: it is a client of Postgres and has no
view of that machine's disk. Watch it on the host that runs Supabase.

**Export.** One ZIP, streamed (not built in memory) from one read-only snapshot of the schema:
`data/<table>.jsonl` for every table but `claim` (what a restore reads), `profile.json`, `profile-versions.json`,
`candidates.csv` (with ratings and decisions), `applied.csv`, `corrections.csv`, `dataset.jsonl`,
`activity-report.csv`, and `manifest.json` last, with format (version 2), schema version, app version, row counts and a
SHA-256 per file. CSV is UTF-8 with BOM, and cells starting with `= + - @` are prefixed with `'` so a spreadsheet
doesn't run them. In the browser each download gets a one-time link valid for two minutes; the backup worker uses
`/backup/export`. An export that was fully sent marks every change up to it as exported.

**Data set.** `dataset.jsonl`, also downloadable on its own: one JSON line per owner decision, oldest first, with
`decision` (`id, action, from, to, decidedUtc, reasons, note, hideSetting`), `ad` (the ad as kept: title, employer,
organisation number, municipality and region, occupation, group, field, employment type, hours, duration, licence and
experience flags, dates, how to apply, URL, full text, requirements, current state, origin, `matchedSearches`), every `rating` the ad got,
and its `events`. **Activity report:** `activity-report.csv`, one row per applied event: `date_applied, employer,
title, place`, for reporting job-search activity.

**Restore** only into an empty schema, with the server stopped:

```powershell
$env:ARBETSWATCH_PG = '<connection string>'; $env:ARBETSWATCH_PG_SCHEMA = 'arbetswatch'
dotnet src/ArbetsWatch.Web/bin/Release/net10.0/ArbetsWatch.Web.dll restore C:\path\export.zip
```

(In the container: `docker run --rm -e ARBETSWATCH_PG=... -v C:\path:/in arbetswatch-web restore /in/export.zip`.)
It applies the migrations, then refuses a schema that already holds rows, an export of another schema version, a
missing file or a wrong checksum before writing anything, and restores every table in one transaction. The ad cache
downloads again on the next start, and watching restarts from then.

**Retention** (app policy, editable on the Storage screen, 1–3650 days each). **Any ad the owner acted on** (prepared,
skipped, applied, labelled in the weekly check, corrected, or given a history entry) **keeps its full snapshot for
good**: it is the data set. Pruning only ever removes ads nobody acted on:

| Class | Default |
|---|---|
| Filtered out and reposts, never acted on | 30 days after the decision |
| No longer published, never acted on (left in Review, Hidden or rejected by the rating) | 30 days after it stopped being published |
| Repost fingerprints | 400 days |
| Worker claims | 2 days |

Pruning runs daily and never deletes a row changed after the last completed export. "Clear now" first lists what
would go, offers to include rows not yet exported (with the count), and Postgres reclaims the space by itself
(autovacuum). "Clear logs" empties the log folder; the log is bounded anyway (`web.log` rotates at 2 MB, two files).
"Reset ad cache" deletes the cache (not the pipeline) and restarts the server (exit code 75, so the container's
restart policy brings it back); everything current downloads again.

**Low disk.** Below `ARBETSWATCH_MIN_FREE_MB` on the server's data volume the server pauses intake and its own
downloads, shows a warning on both pages, and resumes at 20 % above the limit, so nothing fails half-written.

## Status

The interface's header shows when the ads were last refreshed and when the PC was last seen (the most recent call
from any worker scope; Settings lists each scope).

## Running behind Tailscale

The server is meant to be reachable only over the owner's tailnet: no public port, no login page. Tailscale is the
access control and its HTTPS is the TLS.

1. Run the container with the ad cache on a volume and the port published on loopback only
   (`-p 127.0.0.1:5317:5317`), with `ARBETSWATCH_WEB_HOSTS` set to the machine's tailnet name, e.g.
   `arbetswatch.<tailnet>.ts.net`, `ARBETSWATCH_PG`, and the three tokens from Coolify's secret environment variables.
   The `Dockerfile` header has the full command.
2. On the VPS, `tailscale serve --bg --https=443 http://127.0.0.1:5317` publishes it on the tailnet with a
   certificate. Don't use `tailscale funnel`, which makes it public.
3. On the phone or the PC, open `https://arbetswatch.<tailnet>.ts.net/app/`. The PC's scripts use the same address
   with their bearer tokens.

The image is a multi-stage build (Node 24 builds `ui/` → SDK 10 → ASP.NET 10 runtime), framework-dependent and
portable, running as the image's unprivileged `app` user (uid 1654), with `/data` as the only writable state and a
health check (`dotnet ArbetsWatch.Web.dll healthcheck` against `/healthz`, which answers `ok` and nothing else).

Measured on 2026-12-10, Docker Desktop (WSL 2, x64), image built from this branch before the move to Postgres: full
snapshot of 41,739 ads in 90 seconds; the ad cache was 182 MB. Memory, sampled every few seconds: with no limit (16 GB
host) it peaked at about 280 MiB and stayed there; with `--memory=256m` it peaked at about 190 MiB, was not
OOM-killed, and settled at about 100 MiB. Peaks between samples may be higher. Plan for at least 512 MB RAM and 2 GB
free disk (cache, snapshot staging, exports) for the server, plus Postgres's own needs.

## Where this departs from AGENTS.md

AGENTS.md describes the desktop app and is left as it is. The hosted pipeline departs from it here, on purpose:

- **Storage.** AGENTS.md names `Microsoft.Data.Sqlite` and one local cache. The pipeline's state is in an external
  Postgres (Npgsql, parameterised SQL, no ORM), so the owner's existing Supabase holds it and backs it up. The ad cache
  stays SQLite through Core, unchanged.
- **Full ad text is kept.** AGENTS.md says not to store full descriptions and to prune inactive state after 90 days.
  The pipeline stores the description (≤ 20,000 characters) and keeps every ad the owner acted on for good, because
  that is the data set for tuning the rating. Ads never acted on are still pruned.
- **Scope.** Application tracking and occupation filters, deferred for the desktop v0.1, are built here (AGENTS.md's
  "Web version" note already allows them for the web server). Notifications are still not built.
- **Toolchain.** The interface adds a TypeScript/npm build (Solid 2, UI SDK, Vite, Vitest) next to .NET, with a
  committed lock file, its own CI job (`ui`) and a build stage in the image. The CI jobs `web-linux` (Postgres 17 and
  15) and `ui` are not among AGENTS.md's required checks; whether to require them is the owner's choice.
- **Desktop untouched.** No change under `src/ArbetsWatch.Desktop`, Core changes are additive only, the release
  workflow and `scripts/publish-windows.ps1` are unchanged.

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
- **Supabase in practice.** The setup SQL and the server were tested against plain Postgres 15 and 17 containers, not
  a running self-hosted Supabase; the role, revocations and session pooler should be checked there once.
- **Notifications**, e-mail reading, rule suggestions and home-screen install are not built.
