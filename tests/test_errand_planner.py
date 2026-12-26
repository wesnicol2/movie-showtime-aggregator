from datetime import datetime, timedelta
from itertools import permutations

import pytest

from movie_showtime_aggregator import errand_planner
from movie_showtime_aggregator.location import GeoPoint
from movie_showtime_aggregator.models import Screening
from movie_showtime_aggregator.planner import SORT_MODES, Errand, plan_movie_day

A = GeoPoint(33.45, -112.07)
B = GeoPoint(33.5, -112.1)
HOME = GeoPoint(33.4, -112.05)


def at(hour: int, minute: int = 0, day: int = 10) -> datetime:
    return datetime(2026, 9, day, hour, minute)


def movie(id_: str, name: str, starts_at: datetime, duration: int = 60) -> Screening:
    return Screening(
        showtime_id=id_,
        movie=name,
        theatre="Theatre",
        chain="Chain",
        format="Standard",
        advertised_start=starts_at,
        actual_start=starts_at,
        estimated_end=starts_at + timedelta(minutes=duration),
        runtime_minutes=duration,
        distance_miles=1,
        purchase_url="https://example.test/tickets",
        theatre_latitude=A.latitude,
        theatre_longitude=A.longitude,
        drive_to_minutes=7,
        drive_home_minutes=9,
    )


def errand(
    id_: str,
    windows: tuple[tuple[datetime, datetime], ...],
    *,
    duration: int = 20,
    pinned: bool = True,
    point: GeoPoint = B,
) -> Errand:
    return Errand(id_, id_.title(), "123 Example St", point, duration, windows, pinned)


def plan(screenings, errands, travel=None, **kwargs):
    return plan_movie_day(
        screenings,
        list(dict.fromkeys(screen.movie for screen in screenings)),
        travel if travel is not None else {(A, B): 10, (B, A): 12},
        errands=errands,
        home_configured=False,
        **kwargs,
    )


def test_fixed_errand_between_movies_uses_directional_routes_and_duration():
    screenings = [movie("a", "Alpha", at(9)), movie("b", "Beta", at(11))]
    appointment = errand("pickup", ((at(10, 15), at(10, 35)),))
    result = plan_movie_day(
        screenings,
        ["Alpha", "Beta"],
        {(A, B): 10, (B, A): 12, (HOME, B): 8, (B, HOME): 14},
        errands=[appointment],
        home_configured=True,
        home_point=HOME,
        minimum_buffer_minutes=5,
    )
    assert result.total_itineraries == 1
    item = result.itineraries[0]
    assert item.showtime_ids == ("a", "b")
    assert [stop.id for stop in item.stops] == ["a", "errand:pickup", "b"]
    assert item.stops[1].starts_at == at(10, 15)
    assert item.stops[1].ends_at == at(10, 35)
    assert item.stops[1].drive_to_minutes == 8
    assert item.stops[1].drive_home_minutes == 14
    assert [leg.drive_minutes for leg in item.legs] == [10, 12]
    assert item.movie_minutes == 120
    assert item.errand_minutes == 20
    assert item.travel_minutes == 7 + 10 + 12 + 9
    assert item.waiting_minutes == 18
    assert item.elapsed_minutes == 196
    assert item.home_at == at(12, 9)
    assert item.to_dict()["stops"][1]["address"] == "123 Example St"


def test_flexible_errand_is_compacted_before_movie_and_obeys_close_time():
    screenings = [movie("a", "Alpha", at(12, 30))]
    pickup = errand("pickup", ((at(8), at(9)), (at(10), at(12))))
    result = plan(screenings, [pickup], minimum_buffer_minutes=5)
    assert result.total_itineraries == 1  # Not one result per start minute or window.
    item = result.itineraries[0]
    assert item.starts_at == at(11, 40)
    assert item.stops[0].ends_at == at(12)
    assert item.stops[1].starts_at == at(12, 30)
    assert item.legs[0].drive_minutes == 12


def test_optional_errand_adds_want_score_without_changing_movie_count():
    screenings = [movie("a", "Alpha", at(12))]
    pickup = errand("pickup", ((at(9), at(17)),), pinned=False)
    result = plan(
        screenings,
        [pickup],
        target_movie_count=1,
        sort_by="want",
        priority_order=["errand:pickup", "Alpha"],
    )
    assert result.total_itineraries == 3  # Before movie, after movie, or skipped.
    assert [item.want_score for item in result.itineraries] == [3, 3, 1]
    assert all(item.movies == ("Alpha",) for item in result.itineraries)
    assert result.itineraries[-1].dropped_errands == ("Pickup",)
    assert result.itineraries[-1].errand_minutes == 0


def test_pinned_errand_cannot_start_before_open_or_finish_after_close():
    screenings = [movie("a", "Alpha", at(12))]
    pickup = errand("pickup", ((at(11, 45), at(12, 5)),))
    result = plan(screenings, [pickup])
    assert result.total_itineraries == 0
    too_short = errand("pickup", ((at(8), at(8, 19)),))
    result = plan(screenings, [too_short])
    assert result.total_itineraries == 0
    assert result.missing_required_errands == ("Pickup",)


def test_missing_directional_route_only_blocks_affected_order():
    screenings = [movie("a", "Alpha", at(12))]
    pickup = errand("pickup", ((at(9), at(17)),))
    result = plan(screenings, [pickup], {(B, A): 12})
    assert result.total_itineraries == 1
    assert [stop.id for stop in result.itineraries[0].stops] == ["errand:pickup", "a"]
    assert plan(screenings, [pickup], {}).total_itineraries == 0


def test_home_by_deadline_counts_return_from_last_errand_across_midnight():
    screenings = [movie("a", "Alpha", at(23))]
    pickup = errand("pickup", ((at(0, 10, 11), at(1, 0, 11)),))
    travel = {(A, B): 10, (B, HOME): 15}
    result = plan_movie_day(
        screenings,
        ["Alpha"],
        travel,
        errands=[pickup],
        home_point=HOME,
        latest_end=at(0, 45, 11),
    )
    assert result.total_itineraries == 1
    item = result.itineraries[0]
    assert item.ends_at == at(0, 30, 11)
    assert item.home_at == at(0, 45, 11)
    assert (
        plan_movie_day(
            screenings,
            ["Alpha"],
            travel,
            errands=[pickup],
            home_point=HOME,
            latest_end=at(0, 44, 11),
        ).total_itineraries
        == 0
    )
    assert (
        plan_movie_day(
            screenings,
            ["Alpha"],
            {(A, B): 10},
            errands=[pickup],
            home_point=HOME,
        ).total_itineraries
        == 0
    )


def test_two_flexible_prefix_errands_can_use_later_opening_windows():
    screenings = [movie("a", "Alpha", at(12))]
    first = errand("first", ((at(7), at(8)), (at(10), at(12))), point=A)
    second = errand("second", ((at(9), at(12)),), point=A)
    result = plan(screenings, [first, second], {}, minimum_buffer_minutes=5)
    assert result.total_itineraries == 2
    for item in result.itineraries:
        assert item.starts_at == at(11, 10)
        assert item.stops[0].ends_at == at(11, 30)
        assert item.stops[1].starts_at == at(11, 35)
        assert item.stops[1].ends_at == at(11, 55)


def test_mixed_primary_and_secondary_sorting_and_pagination_are_global():
    screenings = [
        movie("a-early", "Alpha", at(9)),
        movie("a-late", "Alpha", at(14)),
        movie("b", "Beta", at(12), duration=90),
    ]
    errands = [
        errand("one", ((at(8), at(15)),), pinned=False),
        errand("two", ((at(9), at(16)),), pinned=False, point=A),
    ]

    def key(item, primary, secondary):
        metrics = {
            "elapsed": item.elapsed_minutes,
            "driving": item.travel_minutes,
            "home": item.ends_at,
            "want": -item.want_score,
        }
        base = [metrics[primary], metrics[secondary]]
        if primary == "want" and secondary == "elapsed":
            base.append(metrics["driving"])
        return (*base, item.starts_at, tuple(stop.id for stop in item.stops))

    baseline = plan(screenings, errands, target_movie_count=1, limit=100)
    # There must be enough results to exercise pagination, but no hidden
    # duplicates arising from discrete start times.
    assert 20 < baseline.total_itineraries <= 100
    identities = [tuple(stop.id for stop in item.stops) for item in baseline.itineraries]
    assert len(set(identities)) == baseline.total_itineraries
    for primary, secondary in permutations(SORT_MODES, 2):
        expected = sorted(baseline.itineraries, key=lambda item: key(item, primary, secondary))
        actual = plan(
            screenings,
            errands,
            target_movie_count=1,
            sort_by=primary,
            secondary_sort_by=secondary,
            offset=7,
            limit=13,
        )
        assert actual.total_itineraries == baseline.total_itineraries
        assert actual.itineraries == tuple(expected[7:20])


def test_complexity_limit_rejects_request_instead_of_reporting_partial_results(monkeypatch):
    screenings = [movie("a", "Alpha", at(12))]
    errands = [errand("pickup", ((at(9), at(17)),), pinned=False)]
    monkeypatch.setattr(errand_planner, "MAX_COMPLETION_STATES", 1)
    with pytest.raises(ValueError, match="too many movie and errand combinations"):
        plan(screenings, errands)
    monkeypatch.setattr(errand_planner, "MAX_COMPLETION_STATES", 500_000)
    monkeypatch.setattr(errand_planner, "MAX_RANKED_PATHS", 1)
    with pytest.raises(ValueError, match="too many movie and errand combinations"):
        plan(screenings, errands)
