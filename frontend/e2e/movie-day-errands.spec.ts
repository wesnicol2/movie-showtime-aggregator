import { expect, type Page, test } from "@playwright/test";
import { dateOffset } from "../src/errands";
import type { MovieDayPlanRequest } from "../src/types";

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const address = "123 Test Avenue, Phoenix, AZ";
const business = "Computer Store";

async function mockDay(
  page: Page,
  date: string,
  marketZip = () => "85004",
  homeConfigured = true,
): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("movie-showtime-aggregator.selected-movies.v1", JSON.stringify(["Alpha"]));
  });
  const screening = {
    showtime_id: "alpha-1",
    movie: "Alpha",
    theatre: "AMC Center 8",
    chain: "AMC",
    format: "Standard",
    advertised_start: `${date}T08:35:00`,
    actual_start: `${date}T09:00:00`,
    estimated_end: `${date}T10:00:00`,
    runtime_minutes: 60,
    distance_miles: 4,
    purchase_url: "https://example.test/alpha",
    movie_source_id: "alpha",
    theatre_latitude: 33.45,
    theatre_longitude: -112.07,
    drive_to_minutes: 15,
    drive_home_minutes: 10,
    leave_home: `${date}T08:45:00`,
    home_arrival: `${date}T10:10:00`,
    poster_url: "",
    imdb_id: "",
    imdb_rating: null,
    metacritic_score: null,
    rotten_tomatoes_score: null,
    initial_release_date: null,
    ticket_price: null,
    seats_left_percent: null,
    amc_a_list_eligible: null,
    amc_source_url: "",
    letterboxd_url: "",
    imdb_url: "",
    rotten_tomatoes_url: "",
    metacritic_url: "",
    route_source_url: "",
  };
  await page.route("**/api/screenings?*", async (route) => {
    const zip = marketZip();
    await route.fulfill({
      json: {
        date,
        market_zip: zip,
        radius_miles: 25,
        location: { zip_code: zip, radius_miles: 25 },
        preferences: {
          amc_vendor_key_set: false,
          omdb_api_key_set: false,
          amc_a_list: false,
          home_configured: homeConfigured,
        },
        preview_minutes_by_chain: { AMC: 25 },
        enrichment_enabled: true,
        count: 1,
        total_count: 1,
        facets: {
          chains: ["AMC"],
          movies: ["Alpha"],
          theatres: ["AMC Center 8"],
          formats: ["Standard"],
        },
        screenings: [screening],
      },
    });
  });
  await page.route("**/api/movie-availability?*", async (route) => {
    await route.fulfill({
      json: {
        after_date: date,
        window_end: date,
        checked_dates: [],
        unavailable_dates: [],
        movies: {},
      },
    });
  });
}

async function openRanking(page: Page): Promise<void> {
  await page.getByText("Movie priorities & runtimes", { exact: true }).click();
}

async function choosePlace(page: Page): Promise<void> {
  await page.getByRole("button", { name: "+ Add errand" }).click();
  await page.getByLabel("Business name or address").fill(business);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(business) }).click();
}

test("known hours auto-fill, mixed ranks and pins affect the plan without changing movie count, and the locked calendar shows errands", async ({
  page,
}) => {
  const date = today();
  await mockDay(page, date);
  let requests = 0;
  await page.route("**/api/location/places?*", async (route) => {
    requests += 1;
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("date")).toBe(date);
    expect(params.get("q")).toBe(business);
    await route.fulfill({
      json: {
        places: [
          {
            name: business,
            address,
            latitude: 33.4,
            longitude: -112.1,
            hours_status: "known",
            windows: [{ start: `${date}T08:00`, end: `${date}T18:00` }],
          },
        ],
      },
    });
  });
  let submitted: MovieDayPlanRequest | undefined;
  await page.route("**/api/movie-day", async (route) => {
    submitted = route.request().postDataJSON() as MovieDayPlanRequest;
    const errand = submitted.errands?.[0];
    if (!errand) throw new Error("Expected submitted errand");
    const stopId = `errand:${errand.id}`;
    await route.fulfill({
      json: {
        date,
        selected_movies: ["Alpha"],
        required_movies: [],
        runtime_overrides: {},
        target_movie_count: 1,
        plannable_movie_count: 1,
        sort_by: "want",
        secondary_sort_by: "elapsed",
        earliest_start: null,
        latest_end: null,
        eligible_showings: 1,
        unplannable_showings: 0,
        missing_movies: [],
        missing_required_movies: [],
        missing_required_errands: [],
        total_itineraries: 1,
        offset: 0,
        limit: 25,
        has_more: false,
        minimum_buffer_minutes: 0,
        routing_available: true,
        itineraries: [
          {
            showtime_ids: ["alpha-1"],
            movies: ["Alpha"],
            dropped_movies: [],
            dropped_errands: [],
            want_score: 3,
            starts_at: `${date}T08:30`,
            ends_at: `${date}T10:00`,
            home_at: `${date}T10:10`,
            elapsed_minutes: 115,
            movie_minutes: 60,
            errand_minutes: 20,
            travel_minutes: 35,
            waiting_minutes: 0,
            stops: [
              {
                id: stopId,
                kind: "errand",
                name: business,
                address,
                starts_at: `${date}T08:30`,
                ends_at: `${date}T08:50`,
                drive_to_minutes: 15,
                drive_home_minutes: 15,
              },
              {
                id: "alpha-1",
                kind: "movie",
                name: "Alpha",
                address: null,
                starts_at: `${date}T09:00`,
                ends_at: `${date}T10:00`,
                drive_to_minutes: 15,
                drive_home_minutes: 10,
              },
            ],
            legs: [
              {
                from_showtime_id: stopId,
                to_showtime_id: "alpha-1",
                from_theatre: business,
                to_theatre: "AMC Center 8",
                drive_minutes: 10,
                gap_minutes: 10,
                route_source_url: "https://example.test/route",
              },
            ],
          },
        ],
      },
    });
  });
  await page.goto("/plan");
  await openRanking(page);
  await page.getByRole("button", { name: "+ Add errand" }).click();
  await page.getByLabel("Business name or address").fill(business);
  expect(requests).toBe(0);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(business) }).click();
  await expect(page.getByLabel("Open from")).toHaveValue(`${date}T08:00`);
  await expect(page.getByLabel("Finish by")).toHaveValue(`${date}T18:00`);
  await expect(page.getByLabel("Duration (minutes)")).toHaveValue("20");
  await page.getByRole("button", { name: "Add to ranking" }).click();
  await page.getByRole("button", { name: `Pin ${business}`, exact: true }).click();
  await page.getByRole("button", { name: `Move ${business} up; send to top` }).click();
  await expect(page.locator(".movie-priority-title > strong")).toHaveText([business, "Alpha"]);
  await expect(page.getByLabel("Number of movies")).toHaveValue("any");
  await page.getByRole("button", { name: "Find itineraries" }).click();
  const card = page.locator(".itinerary-card");
  await expect(card.locator(".showing-line strong")).toHaveText([business, "Alpha"]);
  await expect(card.getByText("20 min errands")).toBeVisible();
  await expect(card.getByText("10 min drive")).toBeVisible();
  expect(submitted?.target_movie_count).toBe(1);
  expect(submitted?.movies).toEqual(["Alpha"]);
  expect(submitted?.errands?.[0]).toMatchObject({
    name: business,
    address,
    duration_minutes: 20,
    pinned: true,
    windows: [{ start: `${date}T08:00`, end: `${date}T18:00` }],
  });
  expect(submitted?.priority_order).toEqual([`errand:${submitted?.errands?.[0]?.id}`, "Alpha"]);
  await card.getByRole("button", { name: "Lock in option 1" }).click();
  const day = page.locator(`[data-date="${date}"]`);
  await expect(day.locator(".planner-showing-copy strong")).toHaveText([business, "Alpha"]);
  await expect(day.locator(".planner-plan-metrics").getByText("20m errands")).toBeVisible();
  await expect(day.locator(".planner-plan-time")).toHaveText(/8:15/);
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("movie-showtime-aggregator.selected-movies.v1") ?? "[]"),
  );
  expect(saved).toEqual(["Alpha"]);
});

test("unknown hours require manual timing, fixed appointments persist and are editable, and errands do not leak into another market", async ({
  page,
}) => {
  const date = today();
  let zip = "85004";
  await mockDay(page, date, () => zip);
  await page.route("**/api/location/places?*", async (route) => {
    await route.fulfill({
      json: {
        places: [
          {
            name: business,
            address,
            latitude: 33.4,
            longitude: -112.1,
            hours_status: "unknown",
            windows: null,
          },
        ],
      },
    });
  });
  await page.goto("/plan");
  await openRanking(page);
  await choosePlace(page);
  await expect(
    page.getByText(
      "Hours unavailable. Enter the opening and closing times, or switch to a fixed start.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Open from")).toHaveValue("");
  await page.getByRole("button", { name: "Add to ranking" }).click();
  await expect(page.locator(".errand-rank-row")).toHaveCount(0);
  await page.getByLabel("Timing").selectOption("fixed");
  await page.getByLabel("Exact start").fill(`${date}T08:30`);
  await page.getByLabel("Duration (minutes)").fill("25");
  await page.getByRole("button", { name: "Add to ranking" }).click();
  await expect(
    page.locator(".errand-rank-row").getByText("Fixed at", { exact: false }),
  ).toBeVisible();
  await page.reload();
  await openRanking(page);
  await expect(page.locator(".errand-rank-row").getByText("Errand · 25 min")).toBeVisible();
  await page.getByRole("button", { name: `Edit ${business}` }).click();
  await expect(page.getByLabel("Timing")).toHaveValue("fixed");
  await expect(page.getByLabel("Exact start")).toHaveValue(`${date}T08:30`);
  await page.getByLabel("Duration (minutes)").fill("30");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".errand-rank-row").getByText("Errand · 30 min")).toBeVisible();

  zip = "85281";
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.getByRole("button", { name: "Find itineraries" })).toBeEnabled();
  await openRanking(page);
  await expect(page.locator(".errand-rank-row")).toHaveCount(0);

  zip = "85004";
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await openRanking(page);
  await expect(page.locator(".errand-rank-row").getByText("Errand · 30 min")).toBeVisible();
  await page.getByRole("button", { name: `Remove errand ${business}` }).click();
  await expect(page.locator(".errand-rank-row")).toHaveCount(0);
});

test("Home needs no search, defaults to the full day, and survives editing and planning", async ({
  page,
}) => {
  const date = today();
  await mockDay(page, date);
  let searches = 0;
  await page.route("**/api/location/places?*", async (route) => {
    searches += 1;
    await route.fulfill({ json: { places: [] } });
  });
  let submitted: MovieDayPlanRequest | undefined;
  await page.route("**/api/movie-day", async (route) => {
    submitted = route.request().postDataJSON() as MovieDayPlanRequest;
    await route.fulfill({
      json: {
        date,
        selected_movies: ["Alpha"],
        required_movies: [],
        runtime_overrides: {},
        target_movie_count: 1,
        plannable_movie_count: 1,
        sort_by: "want",
        secondary_sort_by: "elapsed",
        earliest_start: null,
        latest_end: null,
        eligible_showings: 1,
        unplannable_showings: 0,
        missing_movies: [],
        missing_required_movies: [],
        missing_required_errands: [],
        total_itineraries: 0,
        offset: 0,
        limit: 25,
        has_more: false,
        minimum_buffer_minutes: 0,
        routing_available: true,
        itineraries: [],
      },
    });
  });
  await page.goto("/plan");
  await openRanking(page);
  await page.getByRole("button", { name: "+ Add errand" }).click();
  await page.getByRole("button", { name: "Use Home" }).click();
  await expect(page.getByLabel("Errand name")).toHaveValue("Home");
  await expect(page.getByLabel("Open from")).toHaveValue(`${date}T00:00`);
  await expect(page.getByLabel("Finish by")).toHaveValue(`${dateOffset(date, 1)}T00:00`);
  await page.getByLabel("Errand name").fill("Laundry");
  await page.getByLabel("Duration (minutes)").fill("45");
  await page.getByLabel("Pin — must include in every itinerary").check();
  await page.getByRole("button", { name: "Add to ranking" }).click();
  await expect(page.locator(".errand-rank-row").getByText("Home", { exact: true })).toBeVisible();
  await page.reload();
  await openRanking(page);
  await page.getByRole("button", { name: "Edit Laundry" }).click();
  await expect(page.getByLabel("Open from")).toHaveValue(`${date}T00:00`);
  await expect(page.getByLabel("Duration (minutes)")).toHaveValue("45");
  await page.getByLabel("Timing").selectOption("fixed");
  await page.getByLabel("Exact start").fill(`${date}T13:00`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Find itineraries" }).click();
  await expect
    .poll(() => submitted?.errands?.[0])
    .toMatchObject({
      name: "Laundry",
      location_kind: "home",
      address: "Home",
      duration_minutes: 45,
      pinned: true,
      windows: [{ start: `${date}T13:00`, end: `${date}T13:45` }],
    });
  expect(submitted?.errands?.[0]).not.toHaveProperty("latitude");
  expect(submitted?.errands?.[0]).not.toHaveProperty("longitude");
  expect(submitted?.target_movie_count).toBe(1);
  expect(searches).toBe(0);
});

test("Home without a configured route origin directs the user to Settings", async ({ page }) => {
  await mockDay(page, today(), undefined, false);
  await page.goto("/plan");
  await openRanking(page);
  await page.getByRole("button", { name: "+ Add errand" }).click();
  const editor = page.getByRole("region", { name: "Add errand" });
  await expect(editor.getByRole("button", { name: "Use Home" })).toBeDisabled();
  await expect(editor.getByRole("link", { name: "Set a home address" })).toHaveAttribute(
    "href",
    "/settings",
  );
  await expect(editor.getByLabel("Business name or address")).toBeEnabled();
});
