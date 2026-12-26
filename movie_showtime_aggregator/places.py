"""Interactive waypoint lookup and a deliberately conservative OSM hours evaluator."""

from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta

from .location import GeoPoint
from .routing import AddressGeocoder, GeocodingError

_WEEKDAYS = ("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
_DAY = "(?:" + "|".join(_WEEKDAYS) + ")"
_DAY_RANGE = rf"{_DAY}(?:\s*-\s*{_DAY})?"
_RULE = re.compile(rf"(?:(?P<days>{_DAY_RANGE}(?:\s*,\s*{_DAY_RANGE})*)\s+)?(?P<hours>.+)")
_TIME_RANGE = re.compile(r"(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})")
_Window = tuple[datetime, datetime]
_MinuteRange = tuple[int, int]


def search_places(
    query: str,
    show_date: date,
    *,
    geocoder: AddressGeocoder,
    center: GeoPoint | None = None,
    radius_miles: float = 25,
) -> list[dict[str, object]]:
    """Return selectable places, including date-local hours when the tag is usable."""
    payload = geocoder.search_places(query, center=center, radius_miles=radius_miles)
    places: list[dict[str, object]] = []
    seen: set[tuple[float, float, str, str]] = set()
    for row in payload:
        if not isinstance(row, dict):
            continue
        if isinstance(row.get("lat"), bool) or isinstance(row.get("lon"), bool):
            continue
        try:
            latitude, longitude = float(row["lat"]), float(row["lon"])
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            continue
        display_name = row.get("display_name")
        if not isinstance(display_name, str) or not 1 <= len(display_name.strip()) <= 600:
            continue
        address = display_name.strip()
        details = row.get("address")
        details = details if isinstance(details, dict) else {}
        street = details.get("road")
        house = details.get("house_number")
        name = row.get("name")
        if not isinstance(name, str) or not name.strip() or name == house:
            name = f"{house} {street}" if house and street else address.split(",", 1)[0]
        name = name.strip()
        if not name:
            continue
        identity = (latitude, longitude, name.casefold(), address.casefold())
        if identity in seen:
            continue
        seen.add(identity)
        tags = row.get("extratags")
        raw_hours = tags.get("opening_hours") if isinstance(tags, dict) else None
        windows = opening_windows(raw_hours, show_date)
        # The errand editor accepts a bounded number of disjoint windows. Ask
        # the user to pick a suitable subset instead of silently dropping hours.
        if windows is not None and len(windows) > 8:
            windows = None
        places.append(
            {
                "name": name,
                "address": address,
                "latitude": latitude,
                "longitude": longitude,
                "windows": None
                if windows is None
                else [
                    {
                        "start": start.isoformat(timespec="minutes"),
                        "end": end.isoformat(timespec="minutes"),
                    }
                    for start, end in windows
                ],
                "hours_status": "unknown" if windows is None else "known" if windows else "closed",
            }
        )
    if payload and not places:
        raise GeocodingError("place lookup returned no usable coordinates or addresses")
    return places


def opening_windows(raw_hours: object, show_date: date) -> list[_Window] | None:
    """Evaluate unambiguous weekly OSM rules, not the entire opening_hours grammar.

    None means unknown (including holidays, date exceptions, appointment-only
    hours, and complex syntax); an empty list means explicitly/regularly closed
    for the selected date. Never guess when a tag cannot be evaluated. Published
    hours, even when parseable, still need confirmation for special dates.
    """
    if not isinstance(raw_hours, str) or not raw_hours.strip() or len(raw_hours) > 1024:
        return None
    raw_hours = raw_hours.strip()
    # Each recurring day points to the last applicable rule; semicolons replace
    # earlier normal rules for matching weekdays.
    schedules: dict[int, tuple[int, list[_MinuteRange]]] = {}
    ambiguous_spill_days: set[int] = set()
    for index, text in enumerate(raw_hours.split(";")):
        parsed = _weekly_rule(text.strip())
        if parsed is None:
            return None
        days, ranges = parsed
        for day in days:
            prior = schedules.get(day)
            if prior is not None and any(end > 1440 for _, end in prior[1]):
                # An earlier overnight rule starting on this day has been
                # overwritten. Do not assert whether its spill on the next
                # day remains without a full opening_hours grammar evaluator.
                ambiguous_spill_days.add((day + 1) % 7)
            schedules[day] = (index, ranges)

    midnight = datetime.combine(show_date, time.min)

    weekday = show_date.weekday()
    if weekday in ambiguous_spill_days:
        return None
    previous = schedules.get((weekday - 1) % 7)
    current = schedules.get(weekday)
    following = schedules.get((weekday + 1) % 7)
    windows: list[_Window] = []

    # A previous day's overnight time range may provide an early-morning
    # opportunity today. If different explicit rules cross that boundary, the
    # subset evaluator declines to guess at override semantics.
    if previous is not None:
        for _, end in previous[1]:
            if end <= 1440:
                continue
            if current is not None and current[0] != previous[0]:
                return None
            windows.append((midnight, midnight + timedelta(minutes=end - 1440)))
    if current is not None:
        for start, end in current[1]:
            if end > 1440 and following is not None and following[0] != current[0]:
                return None
            try:
                windows.append(
                    (midnight + timedelta(minutes=start), midnight + timedelta(minutes=end))
                )
            except OverflowError:
                return None

    # Keep today bounded for a continuously open site, but allow explicitly
    # overnight operating hours to finish after midnight (like movie showings).
    merged: list[_Window] = []
    for start, end in sorted(windows):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _weekly_rule(text: str) -> tuple[set[int], list[_MinuteRange]] | None:
    match = _RULE.fullmatch(text)
    if not match:
        return None
    days = _parse_days(match.group("days"))
    hours = match.group("hours").strip()
    if hours in {"off", "closed"}:
        return days, []
    if hours in {"24/7", "open"}:
        return days, [(0, 1440)]
    if hours.endswith(" open"):
        hours = hours.removesuffix(" open").strip()
    ranges: list[_MinuteRange] = []
    for period in hours.split(","):
        span = _TIME_RANGE.fullmatch(period.strip())
        if not span:
            return None
        start_hour, start_minute, end_hour, end_minute = map(int, span.groups())
        if (
            start_hour > 23
            or start_minute > 59
            or end_hour > 24
            or end_minute > 59
            or (end_hour == 24 and end_minute)
        ):
            return None
        start = start_hour * 60 + start_minute
        end = end_hour * 60 + end_minute
        if start == end:
            return None
        if end < start:
            end += 1440
        ranges.append((start, end))
    return days, ranges


def _parse_days(selector: str | None) -> set[int]:
    if selector is None:
        return set(range(7))
    days: set[int] = set()
    for item in selector.split(","):
        bounds = item.split("-")
        first = _WEEKDAYS.index(bounds[0].strip())
        last = _WEEKDAYS.index(bounds[-1].strip())
        count = (last - first) % 7 + 1
        days.update((first + offset) % 7 for offset in range(count))
    return days
