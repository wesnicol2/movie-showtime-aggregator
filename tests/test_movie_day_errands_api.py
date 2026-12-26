import json
from dataclasses import replace
from datetime import date
from urllib.parse import quote, urlencode

import pytest
from test_movie_day_api_options import StubService, call_movie_day, screening

import movie_showtime_aggregator.api as api
from movie_showtime_aggregator.location import GeoPoint
from movie_showtime_aggregator.routing import GeocodingError
from movie_showtime_aggregator.storage import PersistentSettings

HOME = GeoPoint(33.45, -112.07)
THEATER = GeoPoint(33.46, -112.08)
SHOP = GeoPoint(33.47, -112.09)


def errand(**overrides):
    return {
        "id": "shop",
        "name": "Example Shop",
        "address": "123 Test Avenue",
        "latitude": SHOP.latitude,
        "longitude": SHOP.longitude,
        "duration_minutes": 20,
        "windows": [{"start": "2026-09-10T10:30", "end": "2026-09-10T12:00"}],
        "pinned": True,
        **overrides,
    }


def payload(**overrides):
    return {
        "date": "2026-09-10",
        "movies": ["Alpha"],
        "showtime_ids": ["a"],
        "target_movie_count": 1,
        "errands": [errand()],
        **overrides,
    }


class StubRouter:
    def __init__(self):
        self.points = []

    @staticmethod
    def travel_minutes(home, destinations):
        return dict.fromkeys(destinations, (5, 6))

    def travel_matrix(self, points):
        self.points = points
        return {(a, b): 0 if a == b else 10 for a in points for b in points}


class StubStore:
    @staticmethod
    def load():
        return PersistentSettings(home_latitude=HOME.latitude, home_longitude=HOME.longitude)


def test_movie_day_api_integrates_errands_into_routing_and_score(monkeypatch):
    router = StubRouter()
    monkeypatch.setattr(
        api,
        "_SERVICE",
        StubService(
            [
                replace(
                    screening("a", "Alpha", 9),
                    theatre_latitude=THEATER.latitude,
                    theatre_longitude=THEATER.longitude,
                )
            ]
        ),
    )
    monkeypatch.setattr(api, "_ROUTER", router)
    monkeypatch.setattr(api, "_STORE", StubStore())
    code, result = call_movie_day(payload(priority_order=["errand:shop", "Alpha"], sort_by="want"))
    assert code == 200, result
    assert set(router.points) == {HOME, THEATER, SHOP}
    assert result["target_movie_count"] == 1
    assert result["total_itineraries"] == 1
    itinerary = result["itineraries"][0]
    assert itinerary["movies"] == ["Alpha"]
    assert itinerary["showtime_ids"] == ["a"]
    assert itinerary["errand_minutes"] == 20
    assert itinerary["want_score"] == 3
    assert [stop["kind"] for stop in itinerary["stops"]] == ["movie", "errand"]
    assert itinerary["stops"][1]["starts_at"] == "2026-09-10T10:30"
    assert itinerary["stops"][1]["ends_at"] == "2026-09-10T10:50"
    assert itinerary["home_at"] == "2026-09-10T11:00"
    assert itinerary["legs"][0]["to_showtime_id"] == "errand:shop"


@pytest.mark.parametrize("use_browser_home", [False, True])
@pytest.mark.parametrize("position", ["before", "between", "after"])
def test_home_errand_uses_active_origin_and_correct_travel(monkeypatch, position, use_browser_home):
    router = StubRouter()
    monkeypatch.setattr(
        api,
        "_SERVICE",
        StubService(
            [
                replace(
                    screening("a", "Alpha", 9),
                    theatre_latitude=THEATER.latitude,
                    theatre_longitude=THEATER.longitude,
                ),
                replace(
                    screening("b", "Beta", 12),
                    theatre_latitude=THEATER.latitude,
                    theatre_longitude=THEATER.longitude,
                ),
            ]
        ),
    )
    monkeypatch.setattr(api, "_ROUTER", router)
    monkeypatch.setattr(api, "_STORE", StubStore())
    active_home = SHOP if use_browser_home else HOME
    cookie = (
        "movie_home=" + quote(json.dumps({"latitude": SHOP.latitude, "longitude": SHOP.longitude}))
        if use_browser_home
        else ""
    )
    start, end = {
        "before": ("08:00", "08:20"),
        "between": ("10:30", "10:50"),
        "after": ("13:30", "13:50"),
    }[position]
    home_errand = {
        "id": "home-task",
        "name": "Laundry",
        "location_kind": "home",
        "duration_minutes": 20,
        "windows": [{"start": f"2026-09-10T{start}", "end": f"2026-09-10T{end}"}],
        "pinned": True,
    }
    code, result = call_movie_day(
        payload(
            movies=["Alpha", "Beta"],
            showtime_ids=["a", "b"],
            target_movie_count=2,
            errands=[home_errand],
        ),
        cookie=cookie,
    )
    assert code == 200, result
    assert set(router.points) == {active_home, THEATER}
    assert result["total_itineraries"] == 1
    itinerary = result["itineraries"][0]
    expected_order = {
        "before": ["Laundry", "Alpha", "Beta"],
        "between": ["Alpha", "Laundry", "Beta"],
        "after": ["Alpha", "Beta", "Laundry"],
    }
    assert [stop["name"] for stop in itinerary["stops"]] == expected_order[position]
    stop = next(stop for stop in itinerary["stops"] if stop["kind"] == "errand")
    assert stop["address"] == "Home"
    assert stop["drive_to_minutes"] == stop["drive_home_minutes"] == 0
    assert itinerary["errand_minutes"] == 20
    assert itinerary["movies"] == ["Alpha", "Beta"]
    assert itinerary["travel_minutes"] == {"before": 16, "between": 31, "after": 15}[position]
    if position == "after":
        assert itinerary["home_at"] == f"2026-09-10T{end}"


def test_home_errand_without_configured_home_rejected_before_upstream(monkeypatch):
    monkeypatch.setattr(api._STORE, "load", lambda: PersistentSettings())
    monkeypatch.setattr(
        api._SERVICE,
        "get_screenings",
        lambda *args, **kwargs: pytest.fail("missing home should not call upstream"),
    )
    code, result = call_movie_day(payload(errands=[errand(location_kind="home")]))
    assert code == 400
    assert "set a home address" in result["error"]


@pytest.mark.parametrize(
    "overrides",
    [
        {"duration_minutes": 0},
        {"duration_minutes": True},
        {"duration_minutes": 721},
        {"latitude": float("nan")},
        {"longitude": 181},
        {"location_kind": "invalid"},
        {"pinned": "true"},
        {"windows": []},
        {"windows": [{"start": "2026-09-10T09:00", "end": "2026-09-10T09:10"}]},
        {"windows": [{"start": "2026-09-09T09:00", "end": "2026-09-09T10:00"}]},
        {"windows": [{"start": "2026-09-10T09:00Z", "end": "2026-09-10T10:00Z"}]},
        {"windows": [{"start": "2026-09-10T09:00:10", "end": "2026-09-10T10:00"}]},
    ],
)
def test_movie_day_rejects_invalid_errands_before_upstream(overrides, monkeypatch):
    def fail(*args, **kwargs):
        pytest.fail("invalid errands should not call upstream")

    monkeypatch.setattr(api._SERVICE, "get_screenings", fail)
    code, result = call_movie_day(payload(errands=[errand(**overrides)]))
    assert code == 400
    assert "errands" in result["error"]


def test_movie_day_rejects_duplicate_ids_and_bad_priority():
    for overrides in (
        {"errands": [errand(), errand()]},
        {"errands": [errand(id=str(i)) for i in range(6)]},
        {"priority_order": ["Alpha", "wrong"]},
        {"priority_order": ["Alpha", "Alpha"]},
    ):
        code, result = call_movie_day(payload(**overrides))
        assert code == 400, result


def places_request(query):
    import json

    captured = {}

    def start_response(status, headers):
        captured["status"] = status

    body = b"".join(
        api.application(
            {
                "PATH_INFO": "/api/location/places",
                "REQUEST_METHOD": "GET",
                "QUERY_STRING": urlencode(query),
            },
            start_response,
        )
    )
    return int(captured["status"].split()[0]), json.loads(body)


def test_places_api_returns_reported_hours_with_market_bias(monkeypatch):
    expected = {
        "name": "Example Shop",
        "address": "123 Test Avenue",
        "latitude": SHOP.latitude,
        "longitude": SHOP.longitude,
        "windows": [{"start": "2026-09-10T09:00", "end": "2026-09-10T20:00"}],
        "hours_status": "known",
    }
    monkeypatch.setattr(api, "_safe_zip_point", lambda zip_code: THEATER)

    def lookup(query, show_date, *, geocoder, center, radius_miles):
        assert query == "Example Shop"
        assert show_date == date(2026, 9, 10)
        assert geocoder is api._GEOCODER
        assert center == THEATER
        return [expected]

    monkeypatch.setattr(api, "search_places", lookup)
    code, result = places_request({"q": "Example Shop", "date": "2026-09-10"})
    assert code == 200
    assert result == {"places": [expected]}


def test_places_api_rejects_invalid_query_and_surfaces_provider_failure(monkeypatch):
    assert places_request({"q": "a", "date": "2026-09-10"})[0] == 400
    assert places_request({"q": "Shop", "date": "bogus"})[0] == 400
    monkeypatch.setattr(api, "_safe_zip_point", lambda zip_code: None)

    def fail(*args, **kwargs):
        raise GeocodingError("place lookup unavailable")

    monkeypatch.setattr(api, "search_places", fail)
    code, result = places_request({"q": "Shop", "date": "2026-09-10"})
    assert code == 503
    assert result["error"] == "place lookup unavailable"
