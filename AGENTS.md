# AGENTS.md — why this repo is shaped the way it is

`README.md` covers how to use the app and `CONTRIBUTING.md` covers process; this file holds architectural intent and decisions future agents should preserve.

## Which docs an agent may change

**Keep current as you go — `README.md` and `AGENTS.md`.** If implementation contradicts either file, update it in the same work.

**Do not touch without explicit human approval — `CONTRIBUTING.md` and `docs/*.md`.** These are human-owned contracts.

## Agent delivery contract: feature-to-main handoff

For implementation requests, the assistant/engineering agent owns the whole
delivery path **through a non-draft `feature/*` → `main` PR ready for owner
review**. This includes resolving implementation blockers, preparing and
merging the internal `dev/*` → `feature/*` PR after green checks, confirming
the feature-branch verification and `:test` image publication, and opening
the final PR with concrete Test instructions. Do **not** tell the owner a
`dev/*` PR is "ready" as if that finishes the task, or hand off an
intermediate merge for the owner to do.

The **owner**, not the agent, manually tests on the Test container and
reviews/approves the final `feature/*` → `main` PR; the agent does not
merge to production without explicit owner authorization. Open the final PR
*before* owner manual testing so it is already waiting for approval. A
successful GHCR `:test` publish does not itself prove Watchtower has updated
the running Test container. Report observed CI, image publication, and
running-container status distinctly. If blocked, state the specific obstacle
rather than claiming the final PR is ready.

See `CONTRIBUTING.md` for the authoritative promotion workflow.

## Local fix and verification contract

After editing frontend or Python code, run:

```bash
bash scripts/fix
```

Use the fast source gate while iterating:

```bash
bash scripts/verify
```

For browser/UI changes, reproduce the affected behavior locally against the built production container before broadening the test run. `scripts/verify-browser` forwards arguments to Playwright, so a single failure can be reproduced directly:

```bash
bash scripts/verify-browser frontend/e2e/filter-none.spec.ts --project=desktop-chromium
bash scripts/verify-browser frontend/e2e/filter-none.spec.ts --project=mobile-chromium
```

When a browser test fails, inspect the retained trace and failure screenshot under `test-results/` before changing code or assertions. Do not infer the cause from the CI log alone. Fix based on the observed DOM/state, rerun that exact test on desktop and mobile, then run the full browser suite.

Before every push, commit the intended changes and run:

```bash
bash scripts/prepush
```

`scripts/prepush` only runs on `dev/*` and requires a clean tree. With available tools, it installs pinned dependencies, runs `scripts/fix`, checks for formatter changes, runs `scripts/verify`, and runs `scripts/verify-browser`. It skips only the browser gate if Docker or its daemon is unavailable, explicitly recording the skipped check. CI still runs the complete source and browser gates; genuine local test failures remain blocking.

Use the strongest verification the active environment supports. If an environment lacks a checkout, Docker, Playwright, dependencies, or network access, attempt available static/source checks and proceed with a `dev/*` push and CI instead of repeatedly stopping. Document each unrun check in the PR; never describe it as passing. A failed runnable check is not an environment exception. Never commit to `main` directly, and preserve `dev/*` → `feature/*` → `main` review unless the user explicitly directs otherwise. Test deployment and a real Android ticket-link check are still needed for upstream/app-link behavior.

---

---

## Travel locations and per-browser route origins

**Secure-context guard:** `LocationAssistant` must check
`window.isSecureContext` before accessing browser geolocation or the
geolocation permission API. Remote HTTP LAN addresses/hostnames are not
trustworthy origins, even if network access is otherwise private or VPN
encrypted. Never spoof or bypass the restriction. On insecure origins,
show **Set location** with a manual ZIP form, retaining the browser-local
search cookie and preserving the active route home. Manual hotel/address
geocoding remains available through Settings. Automatic detection is
supported only after the app is reached through HTTPS with a trusted
certificate (or an eligible loopback origin). Configure HTTPS at the
deployment reverse proxy/Tailscale Serve layer, not via frontend hacks.

The header's `LocationAssistant` asks for browser geolocation only on deliberate
user interaction; when Geolocation Permissions reports `granted`, it can
recheck passively. `/api/location/nearby` reverse-geocodes coordinates
(with Nominatim's existing per-second throttling), returns a nearby US ZIP,
and measures distance to the current search ZIP. The prompt is shown beyond
the greater of 30 miles or 125% of the selected radius, and choosing an
option is mandatory before changing theater search. If the user rejects a
city suggestion, it is suppressed for that browser tab session.

`browser-location.ts` retains a list of optional browser-only home and hotel
locations in the existing localStorage settings key, synchronizes the
`movie_location`, `movie_preview_minutes`, and `movie_home` compatibility
cookies before the first app request, and broadcasts changes. The shared
server default home persists unchanged. Request-specific `movie_home`
coordinates override the shared home for movie-day route calculations and
screening travel-time enrichments. The response-cache key includes the
effective home coordinates to prevent route leakage between clients, and
the browser invalidates its screening/availability snapshots on a change.

A manually entered browser home uses `/api/location/geocode` to resolve
coordinates and a US ZIP if available; users can edit the theater ZIP
independently. Saved plans now carry the original market ZIP and use
date-plus-ZIP storage identifiers; original date-keyed plans remain readable.
Calendar, Watchlist and planned-elsewhere calculations exclude new plans
from unrelated theater markets.

The existing background scheduler still warms only the most recently active
location and rolls its shared cache snapshots at Phoenix midnight. Other
locations are cached independently on demand, but cold travel-city queries
cannot be promised instant. App dates use the browser's local calendar; this
is not a multi-timezone market scheduling service, so cross-timezone
remote planning may need further work.

## Daily snapshot performance model

`daily_cache.py` stores date-versioned JSON in the environment-specific
`./data/daily-showtimes.sqlite3` volume. Dates roll over at Phoenix local
midnight, not UTC midnight. The service caches location-filtered raw showtimes
by date, ZIP, radius, and provider page limit; previews are still applied to
freshly reconstructed Screening objects per request. Per-key locks prevent
concurrent cold misses from making duplicate provider requests.

The API also caches completed screening responses (including optional AMC,
OMDb, and routing enrichment) per date/location/previews/filters and the hash of
server preferences. Do not put actual API keys into cache identifiers.
The scheduler warms today through 14 future dates for the last-seen
browser location and preview configuration, retained across restarts (falling
back to the configured server defaults), every four hours and when
Phoenix calendar-day rollover expires the date-scoped snapshots. The worker
runs inside the server container even with no connected browsers. Its last
start/completion timestamps are durable in SQLite to avoid redundant work on restarts
and retry an interrupted job after process or container restart. `POST /api/cache/refresh` queues a background refresh
using the requesting browser's location and previews; `GET /api/cache/status`
reports progress. Completed base snapshots are replaced only after a successful
upstream fetch, with enriched responses atomically replaced only after a
successful rebuild: stale but complete pages stay usable during refresh.
The WSGI HTTP server is threaded so refresh work cannot block unrelated
page requests. Test and Production intentionally keep distinct snapshot volumes.

The typed frontend API keeps an in-memory, day-scoped request cache and
coalesces identical requests for fast page navigation. Loaded browser
snapshots also have a ten-minute freshness TTL; pages render stale local
data immediately and quietly revalidate on entry, visibility changes, and
while a page is open. Transient failures retain the prior usable page. On browser preference
changes or completed forced refreshes, Settings clears this client cache.
The separate arbitrary itinerary optimization remains request-dependent.
A forced refresh also invalidates the Watchlist's in-memory future-availability cache.

## Poster and browser snapshot caching

`poster_cache.py` downloads deduplicated poster bytes into the per-environment
`./data/posters/` volume when an enriched or plain date response is assembled,
including during the daily background warm. It serves stable same-origin
`/api/posters/<sha256-of-source-URL>` paths with immutable browser caching.
The downloader rejects arbitrary hosts, redirects, oversized responses, and
non-image magic signatures; unsupported/broken CDN URLs fall back to the
provider's original URL. Poster assets survive midnight and restarts to
avoid re-downloading identical movie art on 15 warmed dates. The daily
response signature includes a cache-version marker to bypass pre-upgrade
external-poster snapshots.

`frontend/src/api.ts` retains successful enriched date responses in
sessionStorage keyed by Phoenix-local browser day, requested show date,
and browser cookie preferences. Zustand reads that synchronous snapshot on
initialization and date changes rather than flashing a loading screen while
revisiting known data. A Force refresh, server settings edit, ZIP change,
or preview edit invalidates both session and in-memory copies. Quota/full
storage is best-effort; the server remains canonical.

## Test-only build provenance

Like Odds Fantasy, `/health` exposes Docker-baked Git commit, commit timestamp, image tag, and build timestamp. The frontend renders the small fixed `TEST`/short SHA/`Updated` badge **only** when `/health.build.image_tag` equals `test`; never on `latest`/Production or unknown/local builds. The timestamp is the Git commit time, **not** the build or deploy time. Docker build args come from the CI publish workflow because `.git` is excluded from images. Local Git lookup is a best-effort development fallback. An old image cannot report a newer commit; always read the running image, not the GitHub branch head.

## Frontend architecture

The user interface is React 19 + TypeScript + Vite. Keep TypeScript strict. Biome is the only JS/TS formatter and linter. Zustand owns the small amount of explicit shared application state used to synchronize screenings, filters, Saved Views, movie selection, and inspection state.

The architecture is intentionally:

```text
Python backend / canonical logic
→ HTTP API contracts
→ typed frontend API layer
→ Zustand shared application state
→ React components
```

Do not recreate backend calculations, provider semantics, filtering semantics for API consumers, or enrichment logic in the browser. Client code may sort/filter already-loaded rows for immediate workstation interaction, but canonical screening values come from the backend.

Apache ECharts is not currently installed because the product has no analytical visualization that improves the primary decision. Add it only when a real chart use case exists; charts must consume application state rather than own it.

Keep component boundaries clear. Avoid monolithic page files and avoid using modal flows when a persistent inspector can preserve context.

## Product surfaces

The product has one primary planning workflow plus secondary inspection/settings surfaces. Preserve the orientation model: **Calendar → Movie Selection → Movie Day → Calendar**. A persistent Watchlist page is an independent management surface, not a replacement for Movie Selection. A first-time user should not need to understand internal feature names or visit the showtime table to make a plan.

### Calendar

`/` is the infinite-scroll future calendar and the application home. It is the source of orientation: choosing a day sets the shared date and opens Movie Selection; locking an itinerary returns to the calendar focused on that same date. Saved current/future plans render inline on their dates.

The browser-local movie set is a durable **want list**, not a temporary table filter or a basket that is emptied after saving a plan. A wanted movie must always be explainable as planned on a current/future saved day, a candidate for the day currently being planned, or still unplanned. The calendar must surface unplanned wanted movies rather than silently losing them. Past plans do not satisfy the current/future planned invariant.

### Watchlist

`/watchlist` manages the existing browser-local wanted movie set and a separate,
reversible watched-history list. Watched titles stop being wanted without altering
saved itineraries. Removal from either group does not silently change saved
plans. Cache only small, non-authoritative display metadata for wanted/watched
movies so they stay visible after their published run; the backend remains
authoritative for showtime facts. This remains a no-account product.

Watchlist is upcoming-only by default: an unchecked **Include movies without upcoming showtimes** control hides any title for which neither remaining same-day showtimes nor future availability shows a confirmed scheduled screening. The user can opt into the full saved wanted/watched list without mutating it. The default filter remains conservative even while requests load or fail; unverified titles are not passed through as confirmed upcoming. Loading, failed feeds, and partially unavailable future dates are distinguished in the status text rather than implying the movie ended its run. Every listed title, including watched history, displays its available remaining-today count/latest listed time or future listings so the reason for inclusion is visible. A minute timer updates today-only eligibility as showtimes pass and refreshes the date at local midnight.

Future schedule visibility comes from `/api/movie-availability?after=YYYY-MM-DD`,
which counts only published listings on distinct dates strictly after the
reference date, within the following 14 days. It uses the configured ZIP/radius
and cached base screenings, without AMC/OMDb/travel enrichment. Watchlist
references today; Movie Day references the chosen planning date. Partial
provider failures must remain explicit; no future listing is *not* evidence
of a movie's exit date.

### Now Playing showcase and Showtimes table

`/showtimes` defaults to a poster-left movie list, with a Movies/Table switch. The showcase aggregates *filtered* screening rows, so all counts (unique theaters per chain, showtimes, formats, prices, nearest distance, expanded ticket links) reflect the same column filters as the original table. Count unique `(chain, theater)` combinations, not individual performances; stable IMDb identities must not be merged when films share a title. Unmatched title aliases can still be ambiguous; do not silently claim geographic completeness beyond the Fandango listings in the configured radius. Missing optional enrichment must not hide base movies.

The Movie showcase places a compact **published showtime runway** next to each title: calendar weeks and days from the selected date to the latest known showing across all theaters in the configured radius, *ignoring active column filters*. Do not confuse this with the final theatrical exit date; providers may publish further schedules. At the 14-day availability boundary or when some future days failed, show a lower-bound `At least … of showtimes listed` instead of claiming the film is ending. When future availability is loading or fails, show the unknown state rather than implying only today's screenings exist. Keep a visible calendar date in the badge; warm colors are reserved for the imminent (under one week) published last showing.

Each movie card computes the latest listed showtime **matching the shared column filters** from the chosen date plus 14 following published dates. When a later showing exists outside the chosen filters, show its listed date/time and theater/chain, distinguishing another venue from a different format/time at the same venue. The availability endpoint accepts `include_screenings=1` only when the Showtimes page needs this; its small, typed future screening projection reuses the cached base showtimes without duplicating the provider fanout or requesting costly enrichment. The default Watchlist availability response remains summary-only. Reuse `filterAndSort` on the projected `ColumnKey` values so the filter logic stays shared; current-day display counts remain from enriched current-day rows only. Match future records using compatible Fandango source or IMDb IDs and never attach ambiguous identity-free showings to two same-titled movies. Base data cannot verify rating, AMC ticket/seat, or home-routing filters; do not claim future matches for those dimensions, and display any later base listings as unverified. Partial/failing future dates and the 14-day horizon must remain visible, since the latest published screening is not a confirmed final theatrical screening.

Keep the spreadsheet-style power-user inspection surface behind Table, with original per-column sorting, filters, inspector and saved views. Reuse `COLUMNS` and `ColumnFilter` in the collapsible showcase filter panel; do not implement a second incompatible set of screening-filter semantics. Keep the main planning `/movies` poster-selection workflow independent.

The shared `ColumnFilter` positions open menus against the visible viewport rather than the narrow filter-chip trigger. Measure the current trigger and menu, clamp the popover to viewport edges, and place it above when there is insufficient room below. Keep this behavior shared by the showcase and the table; fixed left/right mobile offsets clip or detach menus when wrapping, zooming, or scrolling.

The per-movie showtime calendar is a dedicated expanded day/week timeline by default. It hides the shared app header only while expanded (Show navigation restores it); its own title, dates, filters and Back to showtimes remain available. Compact controls and a 55dvh minimum timeline prevent wrapped/open filter controls from squeezing the grid into an unusably small viewport. The time axis and date headings stay sticky within the independently scrolling grid; short viewports can also scroll the page when controls need extra room.

### Showtimes table

`/showtimes` is the spreadsheet-style power-user inspection surface. Do not recreate standalone filtering panels. Every displayed column is a first-class sort/filter dimension:

- click the column label to sort;
- click the dropdown side of the header to filter;
- all columns get exact-value checkboxes;
- text columns get text rules;
- time columns get time rules;
- numeric columns get numeric comparison rules.

New data should normally become another ordinary typed column rather than a special filter panel.

### Movie Selection

`/movies` is a poster-first, dark Now Playing grid inspired by the supplied AMC mobile layout. The poster tile itself is the checkbox; it should not become a detail-heavy card grid. The page may expose compact local filters and sorting controls, but posters remain the visual focus. When sorting by a field, show that field's value directly under each title so the ordering is auditable. Initial release date is one supported sort/filter dimension and must come from backend metadata rather than frontend inference. Show **Already seen** rather than **Available** for watched titles without disabling the poster tile.

Movie Selection's local filter panel is collapsed by default behind a compact **Filters** button. Keep the active-filter count on that button while collapsed and close any open checkbox submenu when collapsing the whole panel. This is a presentation choice only; filter state survives opening/closing the panel.

Discrete dimensions on this page are multi-value checkbox filters (selection state, theater, chain, format, listed showtime window) sharing the table's All/None value-menu vocabulary; open-ended ones stay typed inputs. The screening-derived facets come from `screening-facets.ts`, shared with Movie Day so both pages bucket listed time identically. `null` means every value is included, so an untouched filter is inactive and an emptied one legitimately matches nothing. Theater, chain, format, and listed time constrain screenings rather than movies: a movie survives when one of its screenings satisfies every active screening filter, so combining them answers "can I actually watch this here, in this format, at this time of day."

Listed showtime windows bucket the provider's listed start, never the calculated actual start, so configured preview minutes or the 10-minute fallback never shift those filter buckets. New movie-page dimensions should normally become another checkbox filter over base screening facts rather than a bespoke control.

Wanted movie titles live in browser local storage independently from the Screening table's Movie filter. Do not couple the want list back to table filter state: clearing or loading Screening filters must never erase movie intent. This is browser convenience state, not an account/profile system.

### Movie Day

`/plan` is the final step of the calendar workflow. It consumes wanted movies that are available on the selected date while excluding movies already scheduled on another current/future day. The browser submits only eligible showtime IDs; the backend reloads canonical showtimes for the same date/location/preview cookies before planning.

The novice surface intentionally exposes only **How many movies?** (default **Any valid count**) and **Find itineraries**. Start/Home by, candidate editing, primary/secondary sort, transfer buffer, saved views, and showing facets belong under **Advanced options**. Ranking, pins, runtime overrides, and errands belong under **Movie priorities & runtimes**, including date-relative future-showtime counts per ranked title. Only a complete provider search with 0–2 later days or 0–3 later showtimes should trigger a scarcity warning; missing days imply lower-bound counts, not urgency. Do not duplicate these details in a standalone Movie Day section. Keep the optimization power available, but do not make a first-time user parse it before producing a valid one-movie plan. Locking an itinerary preserves the want list and returns directly to the calendar.

The persistent wanted-movie set is the sole source of truth for day-eligible Movie Selection and Movie Day ranking. Deselecting a poster or removing a ranking entry must remove that title from wanted movies, without altering saved itineraries. Wanted titles without showtimes must remain visible in Movie Selection and are excluded only from that day’s schedulable candidates. Movie Day priority/pin state is browser-local planner preference state, separate from the shared selected-movie set. Preserve the user's ordering as selected titles are added or removed. The ranked movie array is submitted to the backend in priority order. With `N` selected movies, rank #1 is worth `N` points, rank #2 is worth `N-1`, down to one point for the last-ranked movie; an itinerary's want score is the sum of its included movies. Pins are submitted separately as `required_movies`.

**Custom errands are scheduled stops, not movies.** Persist edits and mixed priority order browser-locally per planning date and theater ZIP. Do not modify the wanted/watched movie sets or the movie cardinality controls when adding, removing, or pinning an errand. Submit `errands` with stable IDs, coordinates, positive required duration, time windows with full local start/end datetimes (fixed starts are windows exactly as long as the duration), and mandatory flags. A maximum of five errands is enforced explicitly. `priority_order` contains ranked movie titles and namespaced `errand:<id>` IDs; the rank weights use the combined pool. Unpinned errands are optional; pinned ones are part of every completion. Count each distinct stop order once, not every possible minute of a flexible stop. Fail explicitly if the mixed solver exceeds its defined resource guard; never return a truncated count as exact. Schedule the complete duration within a single allowed window. Include errands and home in the directional route matrix; a missing inter-stop route is not zero travel. Home errands use a symbolic `location_kind: home` instead of coordinates; resolve it on the server using the same request-specific active home as the departure/return legs, reject when no home is configured, and default availability to the entire planning day. Co-located home legs are zero; inter-stop drives still use the directional matrix. Do not geocode or duplicate private home addresses in errand preferences. Preserve the original optimized movie-only path when no errands are supplied. Mixed itinerary `stops` and `legs` include both kinds in chronological order, while `movies` and `showtime_ids` contain only actual movie showings for existing availability and want-list behavior. Preserve mixed stop snapshots with locked plans.

Business/address search (`GET /api/location/places`) is user-triggered only and uses shared throttled/cached Nominatim requests with market bias. Populate date-specific availability from supported, reported OpenStreetMap opening-hours rules; do not silently interpret unknown, complex, holiday-sensitive, or absent rules as open. Prompt for user-entered times if no usable hours are available, and allow editing any suggested windows. Display OpenStreetMap attribution and treat routing estimates as static, not live traffic.

The larger mathematical problem is a cardinality-constrained time-window routing problem, closely related to selective TSP/orienteering with fixed-duration appointments. Showings have a stronger forward-time structure than a generic TSP: represent them as nodes in a directed acyclic graph and add an edge only when a movie can end, travel to the next theater, include the requested transfer buffer, and reach the next calculated actual start.

**Watch is exact cardinality.** With `N` selected candidates and target `K`, every itinerary contains exactly one showing from exactly `K` distinct selected movies. When `K < N`, different feasible paths may omit different movies; do not pre-drop a fixed subset before solving. Every pinned/required movie must be present in every completion, so the number of pins may not exceed `K`; the UI must not offer a Watch count below the pin count. The selected-pool cap is provisionally 20 for performance evaluation; do not silently truncate selections. If more than 20 eligible wanted movies exist on a day, display an error and block scheduling until the user deselects enough movies.

Start and End are planner constraints over canonical calculated timing: a used showing's actual start cannot precede Start, and its calculated end cannot exceed End. The UI may interpret an End clock time at or before a supplied Start as the following date, but the API accepts complete local datetimes and the backend compares those complete datetimes. Do not regress this to clock-only comparisons.

Dynamic programming counts exact feasible completions from `(showing, visited-movie-mask)` states and prunes paths that cannot reach the requested cardinality or still cover all required movie bits. Pins must be enforced in this completion state, not post-filtered after pagination/counting. Result ordering is a separate backend responsibility: best-first traversal uses monotone lower bounds (and the optimistic want-score upper bound) so the **primary sort and Secondary sort are applied globally before pagination**, never to only the browser's current page. The selectable objectives are full door-to-door **Minimum time**, full round-trip **Minimum driving**, absolute **Earliest home**, and **Highest want score**. Earliest home ranks by final movie end plus the return-home estimate; without a configured home it falls back to final movie end, and unknown return routes sort after known home arrivals. Secondary sort must differ from the primary objective. When the primary objective changes, the UI resets Secondary sort to the historical implicit tie-breaker so existing behavior is preserved by default: elapsed → driving; driving, home, and want → elapsed. The legacy want-score order still uses driving after equal score and equal elapsed time. API callers that omit `secondary_sort_by` receive those same defaults. A caller that explicitly chooses another secondary objective changes only the tie-break order after the primary metric; deterministic start/showtime identity remains after the requested ordering.

Same-theater transitions take zero minutes. Different-theater transitions use directional OSRM drive time and require coordinates/routes. Missing preview configuration uses the 10-minute default; unknown runtime still makes that showing unplannable, and missing cross-theater routing makes that transition infeasible. When Watch is smaller than the selected pool, missing/unplannable unpinned movies are not fatal unless fewer than `K` distinct movies remain. A missing/unplannable pinned movie is a hard conflict and must be reported explicitly. Each returned itinerary identifies which unpinned selected movies it omitted and includes its want score.

### Settings

Application configuration belongs on `/settings`, never in table filter dropdowns. There are two persistence scopes and they must remain visibly distinct.

**Browser-local:** ZIP/radius and per-chain preview minutes. These use `localStorage` plus cookies because the screening endpoint must see them before returning calculated times/location results.

**Shared server settings:** home address/geocoded coordinates, AMC developer key, OMDb key, and A-List preference. These live in `./common/settings.json` through `SettingsStore`. Compose mounts the same `./common` directory into Test and Production as `/srv/common`, while caches remain isolated in `./data` and `./data-test`.

Never return stored API-key values to the browser. `/api/settings` may return booleans indicating whether a key is configured, but the key itself is write-only from the UI's point of view. `common/` is git-ignored. The current store is plaintext on the trusted home server with best-effort mode `0600`; do not describe it as encrypted.

## Core data model

Fandango remains the base screening provider. Every normalized row can then be enriched independently and fail-soft.

Base facts include movie, theater, chain, listed start, runtime, format, purchase URL, theater coordinates, and straight-line distance. Enrichment fields are nullable/defaulted so upstream enrichment failure never invalidates the base row.

The important derived timing model is:

```text
actual start = listed start + explicit chain preview minutes, or 10 minutes when unset
end          = actual start + runtime
leave home   = actual start - outbound drive estimate
back home    = end + return drive estimate
```

Preview duration defaults to 10 minutes when no per-chain value is configured; an explicit value, including `0`, overrides the fallback. Missing runtime means end/back-home remain unknown. Missing home/theater route means leave/back-home remain unknown.

All time filtering compares complete datetimes. Do not regress to clock-only `HH:MM` comparisons; after-midnight rows must remain ordered correctly and display `(+1d)` when applicable.

## Location discovery

The product's location is ZIP + radius, not “whatever Fandango returns for one ZIP.” `ZipLocator` resolves the ZIP center, then `ScreeningService` starts with that Fandango market, probes a bounded set of geographically distributed returned theater ZIPs, deduplicates showtimes, calculates Haversine distance, and removes rows outside the requested radius.

The cache key is `(date, ZIP, radius)`. Preview settings are applied after base-screening caching so changing trailer time does not force another Fandango fetch.

Distance is straight-line distance, not drive distance. Drive estimates are a separate optional enrichment.

## Enrichment architecture

Enrichment is deliberately optional and must not make showtime retrieval brittle. A missing key, unavailable upstream API, unmatched movie/performance, or denied seating endpoint produces `Unknown`, not an error for the whole screening table.

### OMDb metadata

`metadata.py` supplies poster URL, IMDb ID/rating, Metacritic score, Rotten Tomatoes percentage, and normalized initial release date. `enrichment.py` queries unique titles concurrently and caches through `OmdbClient`. OMDb's `Released` value is normalized to an ISO date for frontend sort/filter use; missing or invalid values stay unknown.

Cache complete three-rating OMDb records for seven days, but cache matched records missing any rating, search responses, and misses for only six hours. Current theatrical records often acquire ratings shortly after their first lookup; treating a partial success as complete preserves stale `Unknown` values. Keep the Fandango-to-IMDb identity mapping long-lived so refreshing a partial record normally costs one OMDb ID lookup rather than repeating title resolution. Provider failures must be logged with the movie identity while remaining fail-soft for the screening response.

The IMDb ID is also the stable bridge for source links:

- IMDb → exact IMDb title page;
- Letterboxd → `letterboxd.com/imdb/{tt...}/`, which redirects to the film;
- Rotten Tomatoes and Metacritic currently use provider search URLs for the title because OMDb does not supply canonical provider URLs.

Do not block base screenings when metadata lookup fails.

### AMC enrichment

`amc.py` uses the official AMC developer API with `X-AMC-Vendor-Key`. It fetches nearby official AMC showtimes and matches them to Fandango rows using movie title, listed local time, and theater identity/location.

The Calendar preserves archived screening snapshots. It checks saved showtime IDs with `enrich=0` by default, but when a future saved AMC showing lacks an official AMC link it uses the **same verification request**, with enrichment enabled, to refresh ticket destinations. Merge only official AMC URLs for identical IDs, titles, theatres, and advertised starts into the rendered view. Never overwrite saved itineraries, snapshots, prices, or routes. Past plans and complete future plans stay unenriched; request failures leave original ticket URLs untouched.

Only confidently matched AMC performances may populate AMC-derived fields. Provider titles can differ by a trailing parenthesized release year (e.g. `Whalefall (2026)` versus `Whalefall`); strip only that suffix for title matching, retaining the exact venue and five-minute start-time constraints. A missing AMC key, failed AMC request, unavailable provider showtime, or title/theater/time mismatch still leaves the original Fandango link. For ticket links, prefer an HTTPS `amctheatres.com` URL from that match on AMC screenings; otherwise keep the original Fandango purchase URL. Do not infer AMC performance IDs or fabricate app URI schemes. Android may open associated HTTPS links in the AMC app, but the AMC website is the fallback.

**Ticket price:** prefer a reported Adult price and include reported tax. Treat it as a display estimate; final checkout may differ.

**A-List:** the official performance attribute `NOALIST` / “Excluded from A-List” is the authoritative exclusion signal. If the user enables A-List, a matched AMC performance may be displayed as `$0.00` only when it is not excluded. The app does not infer geographic plan-tier eligibility; Settings explicitly says the toggle assumes the user's plan covers the searched locations.

**Seats left:** use the official reserved-seating layout when available. Calculate available / total reservable seats, excluding wheelchair and companion positions. Seating permission/API failure leaves this field unknown.

Do not scrape AMC checkout pages as a fallback for price or seat availability. Non-AMC ticket price/seats stay unknown until an equally defensible source is added.

### Home geocoding and routing

`routing.py` uses OpenStreetMap Nominatim to geocode the saved home address and public OSRM for static driving durations. Geocode once when Settings saves the address; persist the resulting coordinates. Route estimates are cached in-process by home/destination coordinates.

Movie Day routing uses OSRM's table service for a directional all-theater matrix and caches individual directed legs in-process. Preserve the one-call matrix behavior for the normal case rather than issuing one route request for each possible itinerary transition.

These are rough static drive estimates, not live traffic. Source links for Leave home / Back home should open the underlying OpenStreetMap/OSRM route.

## Cell-level provenance

Known externally sourced table values should be clickable to their most specific defensible source. Current intent:

- Movie → Letterboxd film;
- IMDb → IMDb;
- Rotten Tomatoes → Rotten Tomatoes;
- Metacritic → Metacritic;
- price/seats → matched AMC performance when AMC supplied them;
- leave/back-home → route source;
- Fandango-derived screening fields → Fandango screening/ticket URL.

Unknown values stay plain text. Never manufacture a source link solely to make the table look complete.

## Client-side table behavior

The browser fetches the complete normalized radius result once and performs table sort/filter changes client-side for immediate spreadsheet-like interaction. The Python server retains server-side filter helpers for direct API consumers and independent testing.

Saved Views remain browser-local table state only. They deliberately exclude the exact selected-movie set: saving strips it, loading preserves the current Movie Selection, and older stored views are migrated by stripping any saved exact selection. Non-selection Movie-column rules may still be saved. Application Settings are not part of a Saved View.

## Frontend production assets

Vite builds production assets; do not hand-edit compiled JavaScript or CSS. The production Docker image uses a Node build stage and then serves the compiled assets from the existing Python runtime. Development uses Vite's proxy for `/api` and `/health`.

The browser smoke suite must run against the built production container and mock screening/settings API responses so CI remains deterministic and does not consume provider quota.

## Deployment shape

Two environments:

- Test follows GHCR `:test` from `feature/*`;
- Production follows `:latest` from `main`.

There is no per-dev environment. Dev branches get deterministic verification but no published image. Test and Production intentionally share `./common` settings while keeping mutable cache/data directories separate.

See `CONTRIBUTING.md` for the full promotion contract.

## Repo history worth not relearning

- A single Fandango ZIP response can omit nearby theaters; radius discovery therefore expands through nearby returned ZIP markets before enforcing the exact app-defined radius.
- Preview/trailer time is user knowledge, not a provider fact. Explicit per-chain values belong in Settings; an unset chain uses the product's 10-minute fallback.
- Preview configuration briefly lived inside the Chain filter menu. It was intentionally moved out.
- The first UI used standalone filter panels. Product direction changed to an Excel-style table where headers own sorting/filtering.
- Movie Selection and Movie Day optional filter facets were later collapsed behind compact Filters buttons so filters remain available without dominating the primary selection/planning surfaces.
- Movie Day originally required every selected movie and enumerated in graph order. It intentionally became a cardinality-constrained optimizer so a user can ask for `K` of `N` movies, rank those candidates by personal priority, pin mandatory titles, and globally sort feasible paths by elapsed time, theater-to-theater driving, or want score. Secondary sort now makes the previously implicit tie-break objective explicit while retaining the old defaults.
- Time filtering once compared clock values and broke next-day rows. Always compare full datetimes.
- Ratings/posters are enrichment, not a dependency of screening retrieval.
- AMC price/A-List/seats should use the official AMC API and fail to Unknown rather than rely on checkout scraping.
- Shared API credentials must survive image/container replacement through the host-mounted common storage, not browser local storage or committed env files.
- Ruff formatting previously caused CI back-and-forth. Use `scripts/fix` and `scripts/verify` instead of guessing formatter output.
- The React modernization deliberately kept the old static UI serving until parity code passed deterministic verification; after cutover, do not reintroduce parallel frontend implementations.

## Things deliberately not done

- No accounts or cross-device browser-state sync.
- No live-traffic ETA prediction.
- No automatic inference of AMC A-List geographic plan tier.
- No non-AMC price/seat scraping.
- No ticket purchasing inside the app.
- No chart dependency without a concrete visualization use case.
- No persistent server cache beyond deliberate shared settings; upstream caches remain in-process.
- No mypy, ESLint, or Prettier; Ruff is the Python gate and Biome is the JS/TS gate.
