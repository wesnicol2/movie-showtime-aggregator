"""Continuous-time, mixed fixed-showing and flexible-errand itineraries.

An itinerary identity is an ordered sequence of distinct activities, including a
specific showing for each movie. Different start minutes of the same flexible
errand do not constitute additional itineraries. A feasible sequence has one
earliest-forward schedule. With at least one fixed movie, its prefix before that
movie can be pushed as late as possible; its suffix is already as early as
possible. This simultaneously minimizes elapsed time and home arrival for that
sequence, regardless of the chosen ranking objectives.
"""

from __future__ import annotations

import heapq
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import cache, lru_cache
from itertools import count

from .location import GeoPoint
from .models import Screening
from .planner import (
    MAX_ERRANDS,
    SORT_DRIVING,
    SORT_ELAPSED,
    SORT_HOME,
    SORT_WANT,
    Errand,
    MovieDayItinerary,
    MovieDayLeg,
    MovieDayPlan,
    MovieDayStop,
)
from .routing import route_source_url

# Errands introduce another dimension of temporal states. Fail explicitly on
# unusually large mixed requests instead of hanging the server or returning
# a misleading partial count/ranking.
MAX_COMPLETION_STATES = 500_000
MAX_RANKED_PATHS = 500_000
MAX_REACHABLE_CACHE_SIZE = 8_192
COMPLEXITY_ERROR = (
    "too many movie and errand combinations; reduce the selected movies, "
    "narrow time windows, or request fewer movies"
)


@dataclass(frozen=True, slots=True)
class _Activity:
    id: str
    priority_key: str
    kind: str
    name: str
    theatre: str
    address: str | None
    point: GeoPoint | None
    duration: timedelta
    runtime_minutes: int
    windows: tuple[tuple[datetime, datetime], ...]
    drive_to_minutes: int | None
    drive_home_minutes: int | None
    experience: int = 0

    def earliest_start(self, not_before: datetime | None = None) -> datetime | None:
        for opens, closes in self.windows:
            start = opens if not_before is None else max(opens, not_before)
            if start + self.duration <= closes:
                return start
        return None

    def latest_start(self, end_by: datetime) -> datetime | None:
        starts = (
            min(closes, end_by) - self.duration
            for opens, closes in self.windows
            if min(closes, end_by) - self.duration >= opens
        )
        return max(starts, default=None)


@dataclass(frozen=True, slots=True)
class _Visit:
    index: int
    starts_at: datetime
    ends_at: datetime
    drive_minutes: int


def _route(
    source: GeoPoint | None,
    target: GeoPoint | None,
    travel: dict[tuple[GeoPoint, GeoPoint], int | None],
) -> int | None:
    if source is None or target is None:
        return None
    return 0 if source == target else travel.get((source, target))


def _transition(
    source: _Activity,
    target: _Activity,
    travel: dict[tuple[GeoPoint, GeoPoint], int | None],
) -> int | None:
    if source.kind == target.kind == "movie" and source.theatre == target.theatre:
        return 0
    return _route(source.point, target.point, travel)


def _screening_activity(screening: Screening) -> _Activity:
    start, end = screening.actual_start, screening.estimated_end
    if start is None or end is None:
        raise ValueError("mixed itinerary contains unknown movie timing")
    point = (
        GeoPoint(screening.theatre_latitude, screening.theatre_longitude)
        if screening.theatre_latitude is not None and screening.theatre_longitude is not None
        else None
    )
    return _Activity(
        id=screening.showtime_id,
        priority_key=screening.movie,
        kind="movie",
        name=screening.movie,
        theatre=screening.theatre,
        address=None,
        point=point,
        duration=end - start,
        runtime_minutes=screening.runtime_minutes or 0,
        windows=((start, end),),
        drive_to_minutes=screening.drive_to_minutes,
        drive_home_minutes=screening.drive_home_minutes,
        experience=screening.experience_score_adjustment,
    )


def _errand_activity(
    errand: Errand,
    travel: dict[tuple[GeoPoint, GeoPoint], int | None],
    home_point: GeoPoint | None,
    earliest_start: datetime | None,
    latest_end: datetime | None,
) -> _Activity:
    if not 1 <= errand.duration_minutes <= 720 or isinstance(errand.duration_minutes, bool):
        raise ValueError("errand duration must be between 1 and 720 minutes")
    duration = timedelta(minutes=errand.duration_minutes)
    windows = []
    for opens, closes in errand.windows:
        opens = max(opens, earliest_start) if earliest_start is not None else opens
        closes = min(closes, latest_end) if latest_end is not None else closes
        if opens + duration <= closes:
            windows.append((opens, closes))
    return _Activity(
        id=errand.priority_key,
        priority_key=errand.priority_key,
        kind="errand",
        name=errand.name,
        theatre=errand.name,
        address=errand.address,
        point=errand.point,
        duration=duration,
        runtime_minutes=errand.duration_minutes,
        windows=tuple(sorted(windows)),
        drive_to_minutes=_route(home_point, errand.point, travel),
        drive_home_minutes=_route(errand.point, home_point, travel),
    )


def _compact_prefix(
    activities: list[_Activity], path: tuple[_Visit, ...], buffer: timedelta
) -> tuple[_Visit, ...]:
    first_movie = next(
        (
            position
            for position, visit in enumerate(path)
            if activities[visit.index].kind == "movie"
        ),
        None,
    )
    if not first_movie:
        # If no movie yet, the earliest schedule is needed for feasibility.
        # Otherwise the first stop is already fixed and nothing can be compacted.
        return path
    compacted = list(path)
    for pos in range(first_movie - 1, -1, -1):
        visit = compacted[pos]
        following = compacted[pos + 1]
        activity = activities[visit.index]
        deadline = following.starts_at - timedelta(minutes=following.drive_minutes) - buffer
        start = activity.latest_start(deadline)
        if start is None:
            raise ValueError("feasible itinerary cannot be compacted")
        compacted[pos] = replace(visit, starts_at=start, ends_at=start + activity.duration)
    return tuple(compacted)


def _minutes(duration: timedelta) -> int:
    return int(duration.total_seconds() // 60)


def _make_itinerary(
    activities: list[_Activity],
    movies: tuple[str, ...],
    errands: list[Errand],
    scores: dict[str, int],
    path: tuple[_Visit, ...],
    home_configured: bool,
) -> MovieDayItinerary:
    selected = [activities[visit.index] for visit in path]
    stops = tuple(
        MovieDayStop(
            id=activity.id,
            kind=activity.kind,
            name=activity.name,
            theatre=activity.theatre,
            address=activity.address,
            starts_at=visit.starts_at,
            ends_at=visit.ends_at,
            runtime_minutes=activity.runtime_minutes,
            drive_to_minutes=activity.drive_to_minutes,
            drive_home_minutes=activity.drive_home_minutes,
        )
        for visit, activity in zip(path, selected, strict=True)
    )
    legs = tuple(
        MovieDayLeg(
            from_showtime_id=source.id,
            to_showtime_id=target.id,
            from_theatre=source.theatre,
            to_theatre=target.theatre,
            drive_minutes=destination.drive_minutes,
            gap_minutes=_minutes(destination.starts_at - origin.ends_at),
            route_source_url=(
                route_source_url(source.point, target.point)
                if source.point is not None
                and target.point is not None
                and source.point != target.point
                else ""
            ),
        )
        for source, target, origin, destination in zip(
            selected[:-1], selected[1:], path[:-1], path[1:], strict=True
        )
    )
    starts_at, ends_at = path[0].starts_at, path[-1].ends_at
    outbound, homeward = selected[0].drive_to_minutes or 0, selected[-1].drive_home_minutes or 0
    home_at = (
        ends_at + timedelta(minutes=homeward)
        if home_configured and selected[-1].drive_home_minutes is not None
        else None
    )
    travel = outbound + homeward + sum(leg.drive_minutes for leg in legs)
    elapsed = _minutes(ends_at - starts_at) + outbound + homeward
    movie_minutes = sum(
        activity.runtime_minutes for activity in selected if activity.kind == "movie"
    )
    errand_minutes = sum(
        activity.runtime_minutes for activity in selected if activity.kind == "errand"
    )
    included_movies = tuple(activity.name for activity in selected if activity.kind == "movie")
    included_keys = {activity.priority_key for activity in selected}
    base_score = sum(scores[key] for key in included_keys)
    experience = sum(activity.experience for activity in selected)
    return MovieDayItinerary(
        showtime_ids=tuple(activity.id for activity in selected if activity.kind == "movie"),
        movies=included_movies,
        dropped_movies=tuple(movie for movie in movies if movie not in included_keys),
        dropped_errands=tuple(
            errand.name for errand in errands if errand.priority_key not in included_keys
        ),
        base_want_score=base_score,
        experience_adjustment=experience,
        want_score=base_score + experience,
        starts_at=starts_at,
        ends_at=ends_at,
        home_at=home_at,
        elapsed_minutes=elapsed,
        movie_minutes=movie_minutes,
        errand_minutes=errand_minutes,
        travel_minutes=travel,
        waiting_minutes=elapsed - movie_minutes - errand_minutes - travel,
        legs=legs,
        stops=stops,
    )


def plan_with_errands(
    screenings: list[Screening],
    movies: tuple[str, ...],
    required_movies: tuple[str, ...],
    errands: list[Errand],
    priority_order: list[str] | None,
    travel: dict[tuple[GeoPoint, GeoPoint], int | None],
    *,
    target: int,
    home_point: GeoPoint | None,
    home_configured: bool,
    earliest_start: datetime | None,
    latest_end: datetime | None,
    sort_by: str,
    secondary_sort: str,
    minimum_buffer_minutes: int,
    offset: int,
    limit: int,
    unplannable_showings: int,
) -> MovieDayPlan:
    if len(errands) > MAX_ERRANDS:
        raise ValueError(f"movie-day planning supports at most {MAX_ERRANDS} errands")
    keys = [*movies, *(errand.priority_key for errand in errands)]
    if len(set(keys)) != len(keys):
        raise ValueError("errand IDs must be unique and distinct from movie titles")
    order = keys if priority_order is None else priority_order
    if len(order) != len(keys) or set(order) != set(keys):
        raise ValueError("priority_order must contain each selected movie and errand exactly once")
    bits = {key: 1 << i for i, key in enumerate(keys)}
    scores = {key: len(order) - rank for rank, key in enumerate(order)}
    movie_mask = (1 << len(movies)) - 1
    required_movie_mask = sum(bits[movie] for movie in required_movies)
    required_mask = required_movie_mask | sum(
        bits[errand.priority_key] for errand in errands if errand.pinned
    )
    all_activities = [
        *(_screening_activity(screening) for screening in screenings),
        *(
            _errand_activity(errand, travel, home_point, earliest_start, latest_end)
            for errand in errands
        ),
    ]
    activities = [activity for activity in all_activities if activity.earliest_start() is not None]
    present = {activity.priority_key for activity in activities}
    missing_movies = tuple(movie for movie in movies if movie not in present)
    missing_required_movies = tuple(movie for movie in required_movies if movie not in present)
    missing_required_errands = tuple(
        errand.name for errand in errands if errand.pinned and errand.priority_key not in present
    )
    plannable_movie_count = len(movies) - len(missing_movies)

    def result(total: int, itineraries: list[MovieDayItinerary]) -> MovieDayPlan:
        return MovieDayPlan(
            selected_movies=movies,
            required_movies=required_movies,
            target_movie_count=target,
            plannable_movie_count=plannable_movie_count,
            sort_by=sort_by,
            secondary_sort_by=secondary_sort,
            eligible_showings=len(screenings),
            unplannable_showings=unplannable_showings,
            missing_movies=missing_movies,
            missing_required_movies=missing_required_movies,
            missing_required_errands=missing_required_errands,
            total_itineraries=total,
            offset=offset,
            limit=limit,
            itineraries=tuple(itineraries),
        )

    if plannable_movie_count < target or missing_required_movies or missing_required_errands:
        return result(0, [])
    activity_bits = [bits[activity.priority_key] for activity in activities]
    buffer = timedelta(minutes=minimum_buffer_minutes)
    earliest_starts = [activity.earliest_start() for activity in activities]
    latest_starts = [
        max(closes - activity.duration for _, closes in activity.windows) for activity in activities
    ]
    edges: list[list[tuple[int, int]]] = [[] for _ in activities]
    for index, source in enumerate(activities):
        earliest = earliest_starts[index]
        if earliest is None:
            continue
        earliest_end = earliest + source.duration
        for next_index, destination in enumerate(activities):
            if source.priority_key == destination.priority_key:
                continue
            drive = _transition(source, destination, travel)
            if (
                drive is not None
                and earliest_end + timedelta(minutes=drive) + buffer <= latest_starts[next_index]
            ):
                edges[index].append((next_index, drive))

    def can_finish(index: int, end: datetime, mask: int) -> bool:
        if (mask & movie_mask).bit_count() != target or mask & required_mask != required_mask:
            return False
        activity = activities[index]
        if home_configured and activity.drive_home_minutes is None:
            # A new waypoint may not silently pretend an unknown home leg takes
            # zero minutes. Preserve the existing movie-only fallback otherwise.
            return activity.kind == "movie" and latest_end is None
        return latest_end is None or (
            end + timedelta(minutes=(activity.drive_home_minutes or 0) if home_configured else 0)
            <= latest_end
        )

    @lru_cache(maxsize=MAX_REACHABLE_CACHE_SIZE)
    def reachable(index: int, end: datetime) -> tuple[tuple[_Visit, ...], tuple[_Visit, ...]]:
        # Many distinct visit masks reach the identical stop/time. Compute
        # feasible next appointments once, independently of the visit mask.
        movies_next = []
        errands_next = []
        for next_index, drive in edges[index]:
            activity = activities[next_index]
            start = activity.earliest_start(end + timedelta(minutes=drive) + buffer)
            if start is None:
                continue
            next_end = start + activity.duration
            if latest_end is not None and next_end > latest_end:
                continue
            visit = _Visit(next_index, start, next_end, drive)
            (movies_next if activity.kind == "movie" else errands_next).append(visit)
        return tuple(movies_next), tuple(errands_next)

    def extensions(index: int, end: datetime, mask: int):
        remaining_movies = target - (mask & movie_mask).bit_count()
        required_remaining = required_movie_mask & ~mask
        movies_next, errands_next = reachable(index, end)
        if remaining_movies:
            for visit in movies_next:
                bit = activity_bits[visit.index]
                if bit & mask or (
                    required_remaining.bit_count() == remaining_movies
                    and not bit & required_remaining
                ):
                    continue
                yield visit, mask | bit
        for visit in errands_next:
            bit = activity_bits[visit.index]
            if not bit & mask:
                yield visit, mask | bit

    completion_states = 0

    @cache
    def completion_count(index: int, end: datetime, mask: int) -> int:
        nonlocal completion_states
        completion_states += 1
        if completion_states > MAX_COMPLETION_STATES:
            raise ValueError(COMPLEXITY_ERROR)
        if latest_end is not None and end > latest_end:
            return 0
        count_movies = (mask & movie_mask).bit_count()
        if (required_movie_mask & ~mask).bit_count() > target - count_movies:
            return 0
        total = int(can_finish(index, end, mask))
        if count_movies == target and mask >> len(movies) == (1 << len(errands)) - 1:
            return total
        return total + sum(
            completion_count(visit.index, visit.ends_at, next_mask)
            for visit, next_mask in extensions(index, end, mask)
        )

    starts = []
    for index, (activity, start) in enumerate(zip(activities, earliest_starts, strict=True)):
        if start is None or (
            home_configured and activity.kind == "errand" and activity.drive_to_minutes is None
        ):
            continue
        visit = _Visit(index, start, start + activity.duration, 0)
        mask = activity_bits[index]
        completions = completion_count(index, visit.ends_at, mask)
        if completions:
            starts.append((visit, mask, completions))
    total_itineraries = sum(completions for _, _, completions in starts)
    if offset >= total_itineraries:
        return result(total_itineraries, [])

    score_upper_bounds = {}
    duration_lower_bounds = {}
    for activity in activities:
        bit = bits[activity.priority_key]
        value = scores[activity.priority_key] + activity.experience
        score_upper_bounds[bit] = max(value, score_upper_bounds.get(bit, value))
        duration = _minutes(activity.duration)
        duration_lower_bounds[bit] = min(duration, duration_lower_bounds.get(bit, duration))
    movie_scores_desc = sorted(
        ((bit, value) for bit, value in score_upper_bounds.items() if bit & movie_mask),
        key=lambda item: item[1],
        reverse=True,
    )
    movie_durations_asc = sorted(
        ((bit, value) for bit, value in duration_lower_bounds.items() if bit & movie_mask),
        key=lambda item: item[1],
    )
    errand_scores = [
        (bit, value) for bit, value in score_upper_bounds.items() if not bit & movie_mask
    ]
    required_errand_durations = [
        (bit, value)
        for bit, value in duration_lower_bounds.items()
        if bit & required_mask and not bit & movie_mask
    ]

    @lru_cache(maxsize=MAX_REACHABLE_CACHE_SIZE)
    def remaining_bounds(mask: int) -> tuple[int, int]:
        remaining_slots = target - (mask & movie_mask).bit_count()
        remaining_movie_scores = [value for bit, value in movie_scores_desc if not bit & mask]
        remaining_movie_durations = [value for bit, value in movie_durations_asc if not bit & mask]
        remaining_required_errand_durations = [
            value for bit, value in required_errand_durations if not bit & mask
        ]
        duration = (
            sum(remaining_movie_durations[:remaining_slots])
            + sum(remaining_required_errand_durations)
            + (remaining_slots + len(remaining_required_errand_durations)) * minimum_buffer_minutes
        )
        score = sum(remaining_movie_scores[:remaining_slots]) + sum(
            max(0, value) for bit, value in errand_scores if not bit & mask
        )
        return duration, score

    def objective_key(elapsed, driving, home, want, starts_at, ids):
        objectives = {
            SORT_ELAPSED: elapsed,
            SORT_DRIVING: driving,
            SORT_HOME: home,
            SORT_WANT: -want,
        }
        priorities = [objectives[sort_by], objectives[secondary_sort]]
        if sort_by == SORT_WANT and secondary_sort == SORT_ELAPSED:
            priorities.append(objectives[SORT_DRIVING])
        return (*priorities, starts_at, ids)

    def partial_key(path: tuple[_Visit, ...], mask: int, drive: int, score: int):
        first = activities[path[0].index]
        outbound = first.drive_to_minutes or 0
        # With no movie anchor yet, the earliest-forward prefix might have a
        # large gap that later flexibility can eliminate. Use a strict lower
        # bound for duration rather than mistakenly pruning its better schedule.
        if mask & movie_mask:
            compacted = _compact_prefix(activities, path, buffer)
            start = compacted[0].starts_at
            elapsed = _minutes(path[-1].ends_at - start) + outbound
        else:
            start = path[0].starts_at
            elapsed = (
                _minutes(sum((activities[visit.index].duration for visit in path), timedelta()))
                + drive
                + outbound
                + (len(path) - 1) * minimum_buffer_minutes
            )
        remaining_duration, remaining_score = remaining_bounds(mask)
        return objective_key(
            elapsed + remaining_duration,
            drive + outbound,
            (0, path[-1].ends_at + timedelta(minutes=remaining_duration)),
            score + remaining_score,
            start,
            tuple(activities[visit.index].id for visit in path),
        )

    def complete_key(itinerary: MovieDayItinerary):
        home = (
            (0, itinerary.home_at)
            if itinerary.home_at is not None
            else (int(home_configured), itinerary.ends_at)
        )
        return objective_key(
            itinerary.elapsed_minutes,
            itinerary.travel_minutes,
            home,
            itinerary.want_score,
            itinerary.starts_at,
            tuple(stop.id for stop in itinerary.stops),
        )

    # Count exact feasible completions first. Then best-first traversal sorts
    # globally by the requested objectives without materializing every result.
    # Complete paths have a separate exact-key heap entry: they may also extend
    # through more unpinned errands, whose upper bound can outrank the completion.
    queue = []
    sequence = count()
    ranked_paths = 0

    def enqueue(path: tuple[_Visit, ...], mask: int, drive: int, score: int) -> None:
        nonlocal ranked_paths
        ranked_paths += 1
        if ranked_paths > MAX_RANKED_PATHS:
            raise ValueError(COMPLEXITY_ERROR)
        heapq.heappush(
            queue,
            (partial_key(path, mask, drive, score), next(sequence), (path, mask, drive, score)),
        )

    for visit, mask, _ in starts:
        activity = activities[visit.index]
        enqueue((visit,), mask, 0, scores[activity.priority_key] + activity.experience)

    itineraries = []
    skipped = 0
    while queue and len(itineraries) < limit:
        _, _, item = heapq.heappop(queue)
        if isinstance(item, MovieDayItinerary):
            if skipped < offset:
                skipped += 1
            else:
                itineraries.append(item)
            continue
        path, mask, drive, score = item
        last = path[-1]
        if can_finish(last.index, last.ends_at, mask):
            itinerary = _make_itinerary(
                activities,
                movies,
                errands,
                scores,
                _compact_prefix(activities, path, buffer),
                home_configured,
            )
            heapq.heappush(queue, (complete_key(itinerary), next(sequence), itinerary))
        for visit, next_mask in extensions(last.index, last.ends_at, mask):
            if completion_count(visit.index, visit.ends_at, next_mask):
                activity = activities[visit.index]
                enqueue(
                    (*path, visit),
                    next_mask,
                    drive + visit.drive_minutes,
                    score + scores[activity.priority_key] + activity.experience,
                )
    return result(total_itineraries, itineraries)
