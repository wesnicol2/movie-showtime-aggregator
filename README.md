# movie-showtime-aggregator

A React-based movie-going planner built around one simple loop:

**Calendar → choose movies → choose an itinerary → calendar.**

- the home screen is an infinite-scroll future calendar with saved plans;
- choosing a day opens a poster-first movie picker containing only movies actually playing that date;
- chosen titles persist as a browser-local **want list**, so movies remain remembered across days until explicitly removed;
- **Watchlist** at `/watchlist` manages wanted, planned, unplanned, and watched movies;
- the itinerary step defaults to **Any valid count** (all feasible movie counts), while time windows, filters, ranking, pins, runtimes, and alternate sort objectives stay available behind advanced controls;
- the spreadsheet-style showtime table remains available as a secondary inspection/power-user surface at `/showtimes`.

The app discovers theaters around a configured ZIP code and radius, applies user-known preview times with a 10-minute fallback when none is set, and can optionally enrich screenings with movie ratings/posters, rough home travel times, and official AMC pricing/seating data. The Python backend remains authoritative for screening data, provider semantics, calculations, and enrichment; the React frontend consumes typed API contracts and performs only already-loaded interaction such as table sorting/filtering.

> **Fresh from the template?** Work through
> [docs/new-repo-checklist.md](docs/new-repo-checklist.md) first. It covers the
> handful of things GitHub does not copy when you click *Use this template*.

## Traveling and changing cities

### Secure-origin requirement

Automatic device location uses the browser Geolocation API, which **only runs
in secure browser contexts**. An HTTP URL using a LAN address or hostname
(for example, `http://192.168.x.x:8000` or `http://mother.local:8000`)
is **not** a secure browser context. The app cannot grant itself an
exception, and the browser will reject any geolocation request.

On an HTTP origin, the header now shows **Set location** instead of
**Use current location**. You can enter a five-digit US ZIP code to search
nearby theaters without location permission, or use
**Settings → Homes for this browser** to geocode and save your hotel/home
address for route timings. Neither action changes the server's shared home.

To restore **automatic** current-location detection, open the app through
an HTTPS URL with a certificate trusted by your device. The application can
continue to serve HTTP **behind** a TLS-terminating reverse proxy (for
example Caddy), or you can use Tailscale Serve for private access:

1. Enable Tailscale MagicDNS and HTTPS certificates on the tailnet.
2. On a machine running Tailscale with access to the app on its loopback
   interface, run `tailscale serve --bg <app-port>` (replace with the
   host-mapped port; check `tailscale serve --help` for your version).
3. Open the HTTPS `*.ts.net` URL shown by `tailscale serve status`
   on a phone/device connected to the same tailnet.

The Tailscale Serve instructions assume the app is reachable from the
machine where Tailscale runs. A containerized/remote Tailscale setup may
require additional routing. Simply changing an HTTP link to `https://`
without TLS configured, or using an untrusted self-signed certificate,
does not resolve this problem. The loopback `http://localhost` exception
applies to the device running the browser, not to a server elsewhere on
your LAN.

The header's **Use current location** button uses browser geolocation (only with your permission)
to suggest a nearby ZIP code and an optional new route origin. If location permission
was previously granted, the app may detect that you are well outside the current
theater search radius and offer to switch when you return; it never silently
changes theaters or the configured home. If permission was not granted, the
browser's location permission dialog appears **only** after you press the button.

Choose **Add as home & search here** to save the approximate device position as
a browser-specific home and use its nearby ZIP for local showtimes. Choose
**Change theaters only** to leave the route origin unchanged. You can instead
enter a precise hotel or another address in **Settings → Homes for this browser**,
which resolves the address and selects its ZIP for theater search where possible.
Switch back to any saved browser home, or to the shared server default, from the
same settings section. Home and theater preferences are browser-local; the
server's shared default home remains unchanged unless explicitly edited.

A saved itinerary records its original theater ZIP and remains associated with
that search city when switching locations. Older saved itineraries without ZIP
metadata are kept for compatibility. Changes invalidate location-sensitive
showtimes and later-availability caches; an unfamiliar city may take a first
provider fetch before background warming catches up. Locations are limited to
US ZIP codes and supported showtime-provider markets. Browser geolocation is
an approximate position, not necessarily the hotel entrance.

## Daily showtime cache

Showtime listings are saved in the server's `./data` volume and refreshed
automatically every four hours and at Phoenix midnight, even when no
browser is connected. A server-side background worker warms today and the next
14 days for the most recently used browser theater location. Settings → **Daily showtime cache** shows progress and
includes **Force refresh** for this browser's ZIP code, radius, and preview settings.
Requests for known dates reuse cached data, even after server restarts. Poster
images from supported Fandango/OMDb CDNs are downloaded once into the same
persistent server volume and served from the app, rather than fetched by every
browser separately. A successful movie listing is also kept in browser session
storage to make reopening the same date immediate. Test and Production use
separate storage.

Existing cached pages remain available throughout each refresh, and the browser
revalidates old session snapshots silently every ten minutes while visible.
The refresh runs without blocking screen navigation. Initial loads of dates outside
the 15-day window, newly changed preferences, and uncached combinations may still
need a provider request. Posters that fail to download or use other hosts still
use their original URLs. Complex itinerary computation is not precomputed.

## Calendar-first planning

The app opens on the infinite-scroll calendar. Pick any future day to choose from that date's available movies. Locking an itinerary saves it to the calendar and returns directly to that day.

The want list persists across dates. A wanted movie is therefore always in one of three states: already scheduled on a current/future calendar day, available as a candidate while planning the selected day, or reported by the calendar as still unplanned. Existing saved future plans are migrated into the want list so upgrading does not lose prior intent.

## Watchlist and later published showtimes

Open **Watchlist** or `/watchlist` to manage your persistent wanted titles. Search and sort by
title, release date, ratings, listed showing days, or showtime count; filter to planned,
unplanned, and watched titles. Marking a title **Watched** moves it out of the wanted
selection into browser-local watched history, with a reversible **Mark unwatched** action.
Removing a title deletes it from the local watchlist; neither action silently deletes
an existing saved movie-day itinerary (a warning is shown if a future plan contains it).
The **Plan this movie** action returns to the calendar to choose a day.

The Watchlist **defaults to movies with confirmed upcoming published showtimes**, including screenings remaining **today** and future dates over the next 14 days. Check **Include movies without upcoming showtimes** to see every saved wanted/watched title, even if no showings are listed. Both views are non-destructive. Every displayed movie shows either how many screenings remain today (with the latest listed time) or its later scheduled listings, including watched titles. When a schedule fetch fails or some dates are unavailable, only confirmed upcoming titles appear by default and a warning explains that other titles could have listings.

The availability indicator counts **individual published showtimes** and **distinct
listed dates** strictly *after* the reference day over the next 14 calendar days,
using the configured ZIP and radius. The Watchlist references today; Movie Day uses
the chosen planning date, including a future date. Later availability uses a bounded
concurrent fetch of the existing cached base-screening provider without expensive
OMDb, AMC, or routing enrichment. Dates that fail to load are reported and the
counts become lower bounds. No later listings does **not** establish an actual
theatrical exit date; it only describes currently published schedules. Wanted
movies remain visible even with no showtimes.

Browser-local watchlist state does not synchronize across devices.

## Now Playing / Showtimes

Open **Showtimes** or `/showtimes` to browse one poster-left card per movie playing on the selected date (today by default). Each card shows available release/runtime/ratings metadata, its formats, total matching showtimes, distinct theaters per chain, nearest distance, lowest listed ticket price, and an expandable theater/showtime listing with ticket links. The movie list can sort by title, ratings, release date, theaters, showtimes, or nearest distance.

The **Movies / Table** switch preserves the original spreadsheet inspection surface. Both views share exactly the same screening filters; the movie list groups the **matching screenings** rather than counting theaters from filtered-out rows. Open **Filters** in Movies view to use the same per-column exact-value and rule controls as the table. A movie appears only once across its matching showtimes and chains; distinct verified IMDb identities remain separate even if they share a title.

The list shows the movies returned by the configured provider within the selected ZIP/radius, not a guarantee that all theaters in the geographic area have published listings. Missing ratings, posters, prices, and other optional enrichment never remove a movie.

Each movie card highlights **how many days or weeks remain until the latest published screening** at any nearby theater, with its date. The countdown is measured from the selected Showtimes date, not necessarily today's date. It is based on published listings, **not an estimated theatrical exit date**; a last listing at the 14-day scan boundary or a partially unavailable scan is shown as **at least** that much remaining. A warning is displayed instead of a countdown if later listings cannot be fetched. Active filters do not shorten this all-theater indicator.

Each movie card also identifies the **latest published screening matching your active Showtimes filters**, with its listed date, time, theater, and chain. If an even later listing exists outside those filters, the card names its theater/chain (or labels a same-venue filter mismatch). The comparison covers the selected date plus the next **14 days** within the selected ZIP/radius; it is **not** a verified final theatrical showing. The backend reuses its cached daily base listings for this comparison, so no future AMC/OMDb/travel enrichment is requested. Filters requiring future enriched data (ratings, ticket prices/seats, home times) are explicitly reported as unverifiable rather than silently claiming a last screening; provider failures also make the checked range incomplete.

Each movie card's **View showtime calendar** opens a dedicated, expanded day/week timeline by default, using nearly the full screen. **Show navigation** restores the app header; **Expand calendar** hides it again. The date and time labels stay pinned while scrolling the timeline, and filters can be adjusted independently of the Showtimes list.

## Showtimes table

Open **Showtimes** or `/showtimes` for the detailed spreadsheet-style screening view. Click a column name to sort it. Click the dropdown at the right side of any column header to filter that column. Every column supports exact-value checkboxes. Text columns add contains/equals-style rules, time columns add before/after rules, and numeric columns add less-than/greater-than rules.

Current first-class columns include movie, IMDb, Rotten Tomatoes, Metacritic, theater, distance, seats left, ticket price, chain, listed start, actual start, leave-home time, end, back-home time, and format.

Known external values are source links:

- movie title → Letterboxd;
- IMDb → IMDb;
- Rotten Tomatoes → Rotten Tomatoes;
- Metacritic → Metacritic;
- AMC ticket price / seat availability → the matched AMC performance;
- leave-home / back-home → the OpenStreetMap/OSRM route;
- Fandango-derived screening fields → the screening's Fandango purchase/listing link.
- **Tickets** in Movie Day, saved Calendar plans, Now Playing and the inspector → the matched official AMC HTTPS ticket link for AMC showings when available; otherwise the original Fandango ticket link. On Android the AMC link may open the installed AMC app if its verified app-link association supports that URL, otherwise it opens the AMC website.

`Unknown` stays plain text rather than linking to an invented source. An AMC performance is used only when its official listing matches the film title (ignoring a trailing `(YYYY)` suffix), venue, and showtime. If no match or no official purchase URL is available, **Tickets** continues to use Fandango. The AMC developer key must be configured under Settings for AMC enrichment. Older saved Calendar plans missing AMC links refresh their ticket links on the next Calendar visit, only for future showings, through the same verification fetch with AMC enrichment. Saved itineraries, prices, timings and historical snapshots remain unchanged; failed refreshes retain original links.

On the **Test** image only, a compact fixed overlay displays `TEST`, the short Git commit SHA, and its last commit timestamp (with full build details on hover). This is based on the running image’s `/health` metadata, not the current GitHub branch. Production (`latest`) never renders the overlay.

**Distance** is straight-line distance from the configured ZIP center to the theater. It is not driving distance.

**Saved views** store table filter/sort state in that browser's local storage, but deliberately do not own or modify the want list. Settings are also deliberately separate from Saved Views.

## Movie Selection

Movie Selection is normally entered by choosing a day on the calendar. The page is a dark, poster-first grid containing only movies that actually have screenings on that selected date. The poster itself is the want-list control: choosing a movie remembers it across days, while movies already scheduled on another current/future date are visibly marked planned instead of silently becoming candidates again.

Movie Selection has local filters for title, minimum IMDb/Rotten Tomatoes/Metacritic ratings, and initial release date, plus multi-value checkbox filters for selection state, theater, chain, format, and listed showtime window (matinee, afternoon, evening, late night). Those controls are collapsed by default behind the **Filters** button so the poster grid remains primary; the button keeps an active-filter count visible while collapsed. Each checkbox filter opens the same **All** / **None** / per-value checkbox menu the screening table uses, and reads `All` until you narrow it.

Theater, chain, format, and listed-time checkboxes describe screenings rather than movies, so a movie stays visible while at least one of its screenings matches every active screening filter — selecting `AMC Center 8` and a late-night window keeps only movies that actually play late at that theater. Listed showtime windows come from the provider's listed start time, not the calculated actual start, so configured preview minutes or the 10-minute fallback never shift those filter buckets.

Movie Selection can sort in either direction by title, initial release date, IMDb, Rotten Tomatoes, or Metacritic. The active sort field and value are shown under every title so the current ordering is visible without opening a detail view.

Posters, ratings, and initial release date require an OMDb API key configured in Settings. The backend normalizes OMDb's `Released` value for the release-date sort/filter; unavailable values remain `Unknown`. The page and the core showtime table still work when that metadata is unavailable.

## Movie Day planner

After movie selection, the itinerary page defaults to **Any valid count** and **Find itineraries**. This searches feasible itineraries across movie counts, rather than forcing a single movie. A saved/default Movie Day view may explicitly override the count. Locking an option saves it and returns to the calendar. The durable want list is not cleared when an itinerary is saved.

Power-user controls remain available without dominating the first-time path. **Advanced options** contains candidate editing, Start, Home by, primary/secondary sort, transfer buffer, saved views, and showing filters. **Movie priorities & runtimes** contains ranking, pins, runtime overrides, and custom errands. The planner still uses any active Screening-table filters when determining eligible showtimes, but those controls are no longer required knowledge for a novice flow.

**Watch** can require every selected movie or an exact smaller count. If five movies are selected and Watch is set to three, the backend evaluates feasible three-movie paths across the whole five-movie pool; different results may omit different titles. The planner currently accepts up to 20 selected movie candidates as an experimental limit; exact combinatorial search may be slow for large selections.

The **Movie Priority** list ranks the selected pool from most wanted to least wanted. With N selected movies, rank #1 is worth N want points, rank #2 is worth N-1, down to one point for the last-ranked movie; an itinerary's want score is the sum of the ranked items it contains (plus movie experience adjustments). Rankings and pins are browser-persistent Movie Day preferences. **Pin** marks a movie as mandatory, so every returned itinerary contains it; Watch cannot be set below the number of pinned movies. If a pinned movie has no eligible showing under the current filters/time bounds, the planner reports that conflict rather than silently dropping it.

**Errands** can be added alongside movies in the ranking. Search for a business or street address, select the matching location, enter the time needed (use the upper estimate, e.g. 20 minutes), and choose either an exact start or one or more flexible availability windows. OpenStreetMap-reported opening hours for the planning date populate when available; check and edit them, especially around holidays. If reported hours are absent, ambiguous, or unavailable, enter the timing yourself. Business search is submitted explicitly, not as autocomplete, and uses Nominatim (configurable via `NOMINATIM_BASE_URL` for deployments with another instance). Select **Use Home** for a task at the active route home (including a selected hotel). It defaults to the entire planning day, with editable availability or a fixed start. No location lookup is required; configure a home in Settings first. Home errands follow the active route origin at calculation time.

Errands are saved locally for the selected date and theater market, not added to the movie watchlist. The movie count still counts only movies; errands add to want score according to their position in the shared ranking. Pin an errand to require it in every itinerary; an unpinned errand can be omitted. The optimizer accounts for the entire stop duration, availability, transfer buffer, and driving including home legs. It chooses a feasible time within the window, considers each stop order only once, and preserves the chosen times and route when an itinerary is locked. Up to five errands are supported per day to keep exact search manageable. Unusually large combinations are rejected with a request to narrow the search, rather than reporting a partial result as complete.

**Start** constrains the first stop's calculated start, and **Home by** constrains returning home (or the last stop's end without a configured home). When both are supplied and End is at or before Start, End is interpreted as the following calendar day. A missing preview setting uses the 10-minute fallback; a missing runtime still makes a showing unplannable.

Results can be globally ranked by **Minimum time** (full door-to-door elapsed time from leaving home for the first theater through arriving home after the final movie), **Minimum driving** (outbound home-to-first-theater drive + theater-to-theater drives + final-theater-to-home drive), **Earliest home** (the earliest estimated arrival back home after the final movie), or **Highest want score** (rank-weight sum). When home is not configured, Earliest home falls back to the final movie end time. **Secondary sort** explicitly chooses how ties on the primary objective are broken. Changing the primary sort resets the secondary choice to the planner's historical default — Minimum time → Minimum driving; Minimum driving, Earliest home, and Highest want score → Minimum time; equal want score and elapsed time still use driving as the final legacy tie-breaker. Ranking happens in the backend across the complete feasible solution set, not by re-sorting one 25-result browser page.

Mathematically this is a cardinality-constrained time-window routing problem, closely related to selective TSP/orienteering with fixed-duration appointments. Showtimes give the graph a strong forward-time structure: screenings are nodes in a directed acyclic graph, and an edge exists only when the first movie can end, travel to the next theater, include the requested transfer buffer, and reach the next calculated actual start. Dynamic programming counts exact feasible completions, including mandatory pinned-movie coverage; best-first traversal then emits globally ranked complete paths without materializing the full Cartesian product.

Different-location transitions require coordinates and an OSRM route; staying at the same theater/location takes zero travel minutes. Drive estimates are directional and static, not live traffic. Each result displays its want score and identifies any unpinned selected movies it skipped when Watch is smaller than the selected pool.

## Settings

Open `/settings`. There are two persistence scopes.

### Browser-local settings

**Theater search** stores a five-digit US ZIP plus a 1–100 mile radius. The default is `85004` / 25 miles. The backend resolves the ZIP, broadens Fandango discovery through nearby returned theater ZIP markets, deduplicates screenings, calculates exact straight-line theater distance, and removes theaters outside the configured radius.

**Preview time by chain** stores the number of minutes between the listed showtime and the actual movie start. `0` is valid. Blank uses the 10-minute default. These browser settings live in `localStorage` and are mirrored into cookies so `/api/screenings` can apply them.

### Shared persistent settings

Home address, API credentials, and the A-List preference are stored server-side in `./common/settings.json`. Compose mounts the same host `./common` directory into Test and Production as `/srv/common`, so these deliberate user settings survive container/image replacement and are shared across environments. The file is git-ignored and written with restrictive permissions when the filesystem permits it.

The Settings API never returns saved API-key values. The UI can only see whether each key is configured. Entering a blank key leaves the existing key unchanged; explicit **Clear** buttons remove it.

**Home address** is geocoded through OpenStreetMap Nominatim and stored as the entered address, matched display address, and coordinates. Route estimates use OSRM's public driving router. These are static route estimates, not live-traffic predictions.

**AMC developer key** enables official AMC enrichment for matched AMC performances: display ticket price, A-List exclusion status, and reserved-seat availability where the issued key has access. If **I have AMC A-List** is enabled, a matched AMC performance is shown as `$0.00` only when official AMC attributes make eligibility known and do not contain the A-List exclusion. Missing attributes remain unknown. Geographic A-List plan-tier coverage is not inferred; the toggle assumes the user's plan covers the searched AMC locations.

**OMDb API key** enables posters plus IMDb, Rotten Tomatoes, Metacritic, and release-date metadata. Metadata failures are fail-soft: they produce `Unknown` values instead of preventing showtimes from loading.

### Provider cache and usage status

Optional enrichment APIs are protected by a persistent SQLite cache and request ledger at `./common/provider-cache.sqlite3`. Because Test and Production mount the same `./common`, a container restart or switching environments does not throw away cached provider responses or reset the app's request counters.

Current cache policy is intentionally conservative about request usage:

- OMDb records with all three ratings: 7 days; matched records missing any rating, search results, and missing-title responses: 6 hours. Versioned cache keys force the corrected partial-rating policy to take effect immediately after deployment. The app enforces a hard 1,000-request UTC-day budget before making an upstream call.
- AMC current-location showtime pages: 5 minutes.
- AMC theatre metadata: 30 days.
- AMC reserved-seat layouts: 5 minutes because availability is dynamic.
- An AMC seating `401`/`403` is remembered for 6 hours so a catalog-only key does not trigger one failed seating request per performance.
- Duplicate AMC performances in one response share one seat-layout lookup.

Settings shows requests made today, cache hits, percentage/estimated remaining for OMDb's published 1,000/day limit, and the time until the app's UTC accounting window rolls over. That countdown is **not claimed to be OMDb's provider reset time** because OMDb does not publish one. AMC request count/cache hits are always shown; AMC percentage/remaining/reset are shown only if AMC supplies rate-limit headers, because no public AMC quota is assumed by the app.

## Time model

Every screening always has a **Listed** time. Calculated timing uses an explicit per-chain preview value when present and otherwise falls back to 10 minutes:

```text
actual start = listed showtime + (configured preview minutes or 10-minute default)
end          = actual start + movie runtime
```

If runtime is unavailable, end remains unknown.

When a home address and route are also available:

```text
leave home = actual start - estimated drive-to minutes
back home  = estimated end + estimated drive-home minutes
```

Travel columns remain unknown when the runtime, theater coordinates, home address, or route estimate needed for the calculation is unavailable. After-midnight values use full datetimes and are displayed with `(+1d)` when applicable.

## Seats and ticket prices

AMC is currently the authoritative provider for these fields. With a configured AMC developer key, the app matches Fandango screenings to official AMC performances by title, listed local time, and theater identity/location.

- **Ticket price** prefers the reported Adult price and includes any tax amount returned with that price. It is a display estimate; final checkout can differ.
- **Seats left** uses AMC's v3 reserved-seating layout and calculates available `CanReserve` positions divided by total `CanReserve` positions.
- If the key or seating permission is unavailable, or the AMC performance cannot be matched confidently, the values stay `Unknown`.
- Non-AMC theaters currently remain `Unknown` for price and seat percentage rather than using brittle checkout scraping.

## Run it

The intended deployment is Compose because shared settings and provider caches need a persistent host mount:

```bash
cp .env.example .env
docker compose up -d
```

The production image is multi-stage: Node builds the Vite/React application, then only compiled frontend assets are copied into the Python runtime image. Python serves the SPA and API from the same process.

Production tracks `:latest`; Test tracks `:test`. Their base screening caches are isolated in `./data` and `./data-test`, while deliberate user configuration and optional-provider cache/accounting are shared in `./common`.

For a one-off container, mount a common directory yourself:

```bash
docker run -d \
  --name movie-showtime-aggregator \
  -p 8080:8000 \
  -v "$PWD/common:/srv/common" \
  -e FANDANGO_ZIP_CODE=85004 \
  -e FANDANGO_RADIUS_MILES=25 \
  ghcr.io/wesnicol2/movie-showtime-aggregator:latest
```

Then open `http://<host>:8080/`. Health is at `http://<host>:8080/health`.

### Environment defaults

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `FANDANGO_ZIP_CODE` | no | `85004` | Default ZIP when the browser has no saved location |
| `FANDANGO_RADIUS_MILES` | no | `25` | Default theater radius, 1–100 miles |
| `FANDANGO_PAGE_LIMIT` | no | `50` | Theater results requested per upstream page |
| `CACHE_TTL_SECONDS` | no | `300` | In-memory Fandango response cache lifetime |
| `COMMON_DATA_DIR` | no | `common` | Server-side shared settings/provider-cache directory |
| `PROD_PORT` | no | `8080` | Host port for Production |
| `TEST_PORT` | no | `8081` | Host port for Test |
| `TZ` | no | `America/Phoenix` in `.env.example` | Container timezone |

API keys are intentionally entered through `/settings`, not committed to `.env` or the repository.

## Run from source

Install deterministic frontend dependencies and Python development dependencies:

```bash
npm ci
pip install -r requirements.txt
pip install -e ".[dev]"
```

For frontend development, run the Python API and Vite dev server in separate terminals:

```bash
python -m movie_showtime_aggregator.api --host 127.0.0.1 --port 8000
```

```bash
npm run dev
```

Vite proxies `/api` and `/health` to the Python process. Open the Vite URL printed in the terminal.

To exercise the same serving shape used by the production container without Docker, build first and then start Python:

```bash
npm run build
python -m movie_showtime_aggregator.api --host 0.0.0.0 --port 8000
```

The WSGI runtime serves the generated `frontend/dist` SPA in a source checkout and the copied package-static assets inside the production image.

## Verify changes

Install dependencies once for the checkout:

```bash
npm ci
pip install -r requirements.txt
pip install -e ".[dev]"
```

After editing frontend or Python code:

```bash
bash scripts/fix
bash scripts/verify
```

For browser/UI work, reproduce a specific failing test directly against the built
production container instead of debugging from CI logs:

```bash
bash scripts/verify-browser frontend/e2e/filter-none.spec.ts --project=desktop-chromium
bash scripts/verify-browser frontend/e2e/filter-none.spec.ts --project=mobile-chromium
```

Playwright retains a trace and failure screenshot under `test-results/`. Inspect
those artifacts before changing implementation or assertions, rerun the specific
test on both projects, then run the full browser suite.

Before every push, commit the intended changes and run:

```bash
bash scripts/prepush
```

The prepush gate only runs on a clean `dev/*` branch. It installs pinned frontend
dependencies, runs the fixer and fails if the fixer changes tracked files, then runs
the deterministic source gate. It runs the production-container browser gate only
when Docker is available, explicitly logging a skip otherwise. If there is no
local checkout or a dependency cannot run in the current environment, document
that limitation and push for CI verification rather than treating it as a blocker.
CI still runs the complete gates and uploads `test-results/` on browser failures;
a genuine check failure is not treated as a missing-tool exception.

A deployed Test environment remains the integration gate for real upstream credentials, networking, persistent volumes, AMC matching/seating permissions, and external-provider behavior.

## Endpoints

- `/` — infinite-scroll movie calendar and primary planning home.
- `/movies` — date-specific poster-first movie picker backed by the persistent want list.
- `/plan` — itinerary builder for the selected date; defaults to one movie with power-user controls progressively disclosed.
- `/showtimes` — spreadsheet-style screening inspection and saved-view surface.
- `/settings` — browser settings plus shared server settings/integration credentials and provider usage/cache status.
- `/api/settings` — GET public settings/provider-usage state; POST shared settings. Secret values are never returned.
- `/api/screenings` — normalized/enriched screenings and facets. Direct API consumers can still use server-side `movie`, `theatre`, `format`, `start_after`, `start_before`, `end_by`, `preview=Chain:minutes`, `zip=`, `radius=`, and `date=` parameters; browser cookies take precedence for location/preview settings.
- `/api/movie-day` — POST the ranked movie pool, required/pinned movies, eligible showtime IDs, exact target movie count, optional start/end bounds, primary and secondary sort objectives, transfer buffer, and pagination to count and return feasible itineraries.
- `/health` — `{"status": "ok"}`.

## Project structure

- `frontend/` — React 19 + strict TypeScript + Vite UI, Zustand state, Biome configuration target, and Playwright smoke tests.
- `movie_showtime_aggregator/api.py` — WSGI API routes and production SPA/static-asset serving.
- `movie_showtime_aggregator/fandango.py` — base theater/showtime discovery.
- `movie_showtime_aggregator/location.py` — ZIP lookup and geographic calculations.
- `movie_showtime_aggregator/routing.py` — address geocoding and static driving-route estimates.
- `movie_showtime_aggregator/metadata.py` — optional OMDb poster/rating/release-date enrichment and persistent metadata cache use.
- `movie_showtime_aggregator/amc.py` — optional official AMC showtime/price/seating enrichment and provider cache use.
- `movie_showtime_aggregator/provider_cache.py` — shared persistent provider responses, request accounting, and observed rate-limit state.
- `movie_showtime_aggregator/enrichment.py` — fail-soft enrichment orchestration.
- `movie_showtime_aggregator/storage.py` — shared persistent user settings and secrets.
- `movie_showtime_aggregator/models.py` — normalized screening and derived fields.
- `movie_showtime_aggregator/planner.py` — cardinality-constrained time-window graph construction, exact path counting, and globally ranked itinerary pagination.
- `movie_showtime_aggregator/service.py` — Fandango caching, radius discovery, facets, filters.
- `tests/` — Python unit/API tests, including the SPA-serving contract.
- `scripts/` — deterministic local fix/verification commands used by agents and CI.
- `Dockerfile` — multi-stage React build plus Python production runtime.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch/Test/Production process, [AGENTS.md](AGENTS.md) for architecture decisions, and [docs/design.md](docs/design.md) for the durable UI/UX contract.
