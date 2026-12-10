# Changelog

## [0.1.8] - 2026-12-10

- Search by ad ID: type an ad's ID (the number at the end of its Platsbanken link) or paste the whole link into the search box to find that exact ad, even outside your places and worktime. The footer says "by ID, all places" while you do. Ordinary word searches still stay within your filters.

## [0.1.7] - 2026-12-10

- Export: **Export** at the top right saves the newest 100 ads of the current list as JSON or CSV, ready to hand to an AI assistant (or open in a spreadsheet). Your places, worktime and search apply; on the Saved tab it exports your saved ads. By default each ad's full description, requirements, salary and application deadline are fetched from Arbetsförmedlingen and included (a few seconds for 100 ads); untick **Include descriptions and requirements** for a quick summary-only file. Contact persons are never included, and exporting doesn't mark ads as read.

## [0.1.6] - 2026-10-11

- Bookmark: mark the ad where you stop reading. Point at a row and click the bookmark icon (or press Ctrl+B on the selected ad); the row shows "You stopped here". **Go to bookmark** at the top right (Ctrl+G) jumps straight back to it, also from the Saved tab. There is one bookmark; setting it on another ad moves it, and clicking it again removes it. If the bookmarked ad has been taken down or your filters hide it, you land on the next ad after that point, marked "You stopped near here". The bookmark is kept between restarts.

## [0.1.5] - 2026-10-10

- English titles: an **EN** button in the header shows ad titles in English, and a second click brings back the Swedish originals (hover a translated title to see the original). It uses your own free DeepL account: in Settings, paste your DeepL API key under **Translation**. Only the titles on screen are sent, translations are kept in memory only (never saved to the database), and the key is stored encrypted for your Windows account. Without a key the app works exactly as before. This was not tried against the real DeepL service before release; if the key is rejected or titles don't change, the Translation section in Settings says why.
- Search still looks at the Swedish text while English titles are shown.

## [0.1.4] - 2026-10-09

- Saved ads: a star on every ad (or Ctrl+S on the selected one) keeps it on your saved list; the star turns gold in the main list too. A new **Saved** tab above the filters lists every saved ad, newest first, whatever your places, worktime or search. Click the star again to remove an ad. Saved ads stay until you remove them, also after Platsbanken takes them down (then marked "No longer published", with their last known details).

## [0.1.3] - 2026-10-07

- Search: a search box under the filters (Ctrl+F) finds ads by words in the title or the description. It searches only the ads that pass your places and worktime, matches parts of words ("utvecklare" also finds "Systemutvecklare"), requires every word, and takes "quoted phrases". Esc or × clears it. Search only narrows the list; it never changes what counts as new.
- To search descriptions, ArbetsWatch now keeps each current ad's description text locally. After updating, the next refresh downloads the full list once more (about 450 MB) to fetch them; titles are searchable straight away. The database grows accordingly (see the README).

## [0.1.2] - 2026-10-07

- Ad details: a new button next to "Open on Platsbanken" in each row (or Ctrl+D) opens a window with the ad organised into tables: how to apply (the employer's application link or e-mail, reference and instructions when the ad has them), the job (employer, worktime, employment, salary, address, deadline with days left, experience, driving licence), qualifications marked Required or Merit, contacts, and the full description. Details are fetched when you open them and never stored; viewing them marks the ad read.

## [0.1.1] - 2026-10-07

- Accent colors, as in Repo Watch: Settings → Appearance → Accent offers Station cyan (default), Nebula violet, Ion blue and Plasma magenta. The accent colors the frame, highlights and selected chips; status colors never change.
- Fixed: a database created by a pre-release build could fail every refresh ("NOT NULL constraint failed: ad_state.first_seen_utc"). It is now migrated (schema 2) on start, keeping all saved ads and read state.

## [0.1.0] - 2026-10-06

First version: a Windows tray app that keeps a local copy of the ads currently published on Platsbanken and shows them filtered by place and worktime.

- Downloads the full JobStream snapshot once (about 450 MB, a minute or two), then polls the change stream every 5 minutes (1–60, configurable), with a manual refresh (F5) that shares the service's one-request-per-minute limit.
- Filters: All of Sweden, whole län, single kommuner (any combination), and Heltid / Deltid / Ej angiven. Filtering is local and works offline.
- Newly detected ads are marked and glow once; opening an ad on Platsbanken marks it read; "Mark these as read" clears the current results only.
- Survives restarts, offline periods and failed downloads without losing the list or read state; long gaps and a weekly reconciliation use a fresh snapshot. After the computer sleeps it catches up on the next check (detected from a missed timer; not yet verified with a real sleep).
- Tray icon (Show, Refresh, Pause, Settings, Quit; menu not yet verified by automation), single instance, remembered window position (also on a second display), light/dark theme, optional transparency and always-on-top.
- In-app updates: a daily check of this repository's GitHub releases; an UPDATE button shows what changed and installs the new version after checking its published SHA-256, keeping your saved ads, read state and settings. The previous version stays next to the app folder for a manual rollback.
- Portable self-contained ZIP for Windows x64; no installer, not code-signed.
