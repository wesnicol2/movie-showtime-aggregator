import type { MovieDayErrand } from "./types";

const ERRAND_PREFERENCES_KEY = "movie-showtime-aggregator.day-errands.v1";

export const MAX_ERRANDS = 5;
export const MAX_ERRAND_DURATION = 720;
export const MAX_ERRAND_WINDOWS = 8;

export interface RankedErrand extends MovieDayErrand {
  scheduleMode: "fixed" | "window";
}

export interface DayErrandPreferences {
  errands: RankedErrand[];
  ranking: string[];
}

export type ErrandPreferences = Record<string, DayErrandPreferences>;
export const EMPTY_ERRAND_PREFERENCES: DayErrandPreferences = { errands: [], ranking: [] };

export function errandPriorityId(errand: RankedErrand): string {
  return `errand:${errand.id}`;
}

export function readErrandPreferences(): ErrandPreferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ERRAND_PREFERENCES_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, entry]) => entry && Array.isArray(entry.errands) && Array.isArray(entry.ranking),
      ),
    );
  } catch {
    return {};
  }
}

export function persistErrandPreferences(preferences: ErrandPreferences): void {
  try {
    localStorage.setItem(ERRAND_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Errands still work for the current page if storage is unavailable.
  }
}

export function toErrandRequest(errand: RankedErrand): MovieDayErrand {
  const { scheduleMode: _, ...request } = errand;
  return request;
}

export function dateOffset(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function addLocalMinutes(value: string, minutes: number): string {
  // Planner datetimes are wall-clock timestamps, not UTC instants. Perform
  // calendar arithmetic in UTC to avoid local daylight-saving conversion.
  const time = Date.parse(`${value.slice(0, 16)}:00Z`);
  return new Date(time + minutes * 60_000).toISOString().slice(0, 16);
}

export function formatErrandDateTime(value: string, date: string): string {
  const time = new Date(value).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (value.slice(0, 10) === date) return time;
  if (value.slice(0, 10) === dateOffset(date, 1)) return `Next day ${time}`;
  return `${new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

export function errandTimingLabel(errand: RankedErrand, date: string): string {
  if (errand.scheduleMode === "fixed") {
    const start = errand.windows[0]?.start;
    return start ? `Fixed at ${formatErrandDateTime(start, date)}` : "Fixed";
  }
  return errand.windows
    .map(
      (window) =>
        `${formatErrandDateTime(window.start, date)}–${formatErrandDateTime(window.end, date)}`,
    )
    .join(" / ");
}
