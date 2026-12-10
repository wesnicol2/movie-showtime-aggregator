import { useEffect, useMemo, useState } from "react";

import { fetchScreenings } from "./api";
import { ColumnFilter } from "./components/ColumnFilter";
import { TicketLink } from "./components/TicketLink";
import { COLUMNS, createEmptyFilters, type Filters, filterAndSort } from "./screenings";
import { browserDate } from "./show-date";
import { formatListedTime, type ShowcaseMovie } from "./showcase";
import { useAppStore } from "./store";
import type { ColumnKey, Screening } from "./types";
import "./movie-showtime-calendar.css";

interface Props {
  movie: ShowcaseMovie;
  initialFilters: Filters;
  onBack: () => void;
}

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function weekStart(date: string): string {
  return shiftDate(date, -new Date(`${date}T12:00:00Z`).getUTCDay());
}

function minuteOfDay(value: string): number {
  return Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
}

function endMinute(screening: Screening, start: number): number {
  if (screening.estimated_end) {
    const end = Date.parse(screening.estimated_end);
    const beginning = Date.parse(screening.advertised_start);
    const duration = (end - beginning) / 60_000;
    if (duration > 0) return start + duration;
  }
  return start + (screening.runtime_minutes || 30);
}

function dateLabel(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

function placeEvents(screenings: Screening[]) {
  const laneEnds: number[] = [];
  const events = [...screenings]
    .sort((a, b) => a.advertised_start.localeCompare(b.advertised_start))
    .map((screening) => {
      const start = minuteOfDay(screening.advertised_start);
      const end = endMinute(screening, start);
      const available = laneEnds.findIndex((lastEnd) => lastEnd <= start);
      const lane = available < 0 ? laneEnds.length : available;
      laneEnds[lane] = end;
      return { screening, start, end, lane };
    });
  return { events, lanes: Math.max(1, laneEnds.length) };
}

export function MovieShowtimeCalendar({ movie, initialFilters, onBack }: Props) {
  const date = useAppStore((state) => state.selectedDate);
  const setDate = useAppStore((state) => state.setSelectedDate);
  const revision = useAppStore((state) => state.screeningsRevision);
  const [mode, setMode] = useState<"week" | "day">("week");
  const [expanded, setExpanded] = useState(true);
  // Keep calendar filters independent of the Showtimes workspace and watchlist.
  const [filters, setFilters] = useState<Filters>(() => ({
    ...initialFilters,
    movie: createEmptyFilters().movie,
  }));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openColumn, setOpenColumn] = useState<ColumnKey | null>(null);
  const [result, setResult] = useState<{
    key: string;
    rows: Screening[];
    failed: string[];
  } | null>(null);
  const today = browserDate();
  const first = mode === "week" ? weekStart(date) : date;
  const days = useMemo(
    () => Array.from({ length: mode === "week" ? 7 : 1 }, (_, i) => shiftDate(first, i)),
    [first, mode],
  );
  const key = `${first}|${mode}|${revision}`;
  useEffect(() => {
    let active = true;
    // Use enriched daily responses so all existing column filters and ticket links
    // behave just as they do on Showtimes. Past dates are not offered by the API.
    const requested = days.filter((day) => day >= today);
    void Promise.allSettled(requested.map((day) => fetchScreenings(day))).then((responses) => {
      if (!active) return;
      const rows: Screening[] = [];
      const failed: string[] = [];
      responses.forEach((response, i) => {
        if (response.status === "fulfilled") rows.push(...response.value.screenings);
        else {
          const day = requested[i];
          if (day) failed.push(day);
        }
      });
      setResult({ key, rows, failed });
    });
    return () => {
      active = false;
    };
  }, [days, key, today]);

  const current = result?.key === key ? result : null;
  const movieRows = useMemo(() => {
    if (!current) return [];
    const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
    const titles = new Set(movie.screenings.map((row) => normalize(row.movie)));
    const imdbIds = new Set(movie.screenings.map((row) => row.imdb_id).filter(Boolean));
    const sourceIds = new Set(movie.screenings.map((row) => row.movie_source_id).filter(Boolean));
    const matching = current.rows.filter((row) => {
      if (row.imdb_id && imdbIds.size) return imdbIds.has(row.imdb_id);
      if (row.movie_source_id && sourceIds.has(row.movie_source_id)) return true;
      return titles.has(normalize(row.movie));
    });
    return [
      ...new Map(
        matching.map((row) => [`${row.showtime_id}|${row.advertised_start}`, row]),
      ).values(),
    ];
  }, [current, movie]);
  const visible = filterAndSort(movieRows, filters, { key: "advertised_start", direction: "asc" });
  const columns = days.map((day) =>
    placeEvents(visible.filter((row) => row.advertised_start.slice(0, 10) === day)),
  );
  const firstHour = Math.min(
    9,
    ...visible.map((row) => Math.floor(minuteOfDay(row.advertised_start) / 60)),
  );
  const lastHour = Math.max(
    24,
    ...visible.map((row) => Math.ceil(endMinute(row, minuteOfDay(row.advertised_start)) / 60)),
  );
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const hourHeight = 64;
  const height = hours.length * hourHeight;
  const previous = shiftDate(date, mode === "week" ? -7 : -1);

  function move(direction: number): void {
    const next = shiftDate(date, direction * (mode === "week" ? 7 : 1));
    setDate(next < today ? today : next);
  }

  return (
    <section
      className={`workspace movie-calendar${expanded ? " movie-calendar-expanded" : ""}`}
      aria-labelledby="movie-calendar-heading"
    >
      <div className="workspace-bar">
        <div>
          <p className="eyebrow">SHOWTIME CALENDAR</p>
          <h1 id="movie-calendar-heading">{movie.title}</h1>
          <p className="workflow-subtitle">Listed start times · theater-local time</p>
        </div>
        <div className="movie-calendar-header-actions">
          <button type="button" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show navigation" : "Expand calendar"}
          </button>
          <button type="button" onClick={onBack}>
            Back to showtimes
          </button>
        </div>
      </div>
      <div className="movie-calendar-toolbar">
        <button
          type="button"
          aria-label="Previous calendar period"
          disabled={mode === "week" ? weekStart(date) <= weekStart(today) : previous < today}
          onClick={() => move(-1)}
        >
          ‹
        </button>
        <strong>
          {dateLabel(first)}
          {mode === "week" ? ` – ${dateLabel(shiftDate(first, 6))}` : ""}
        </strong>
        <button type="button" aria-label="Next calendar period" onClick={() => move(1)}>
          ›
        </button>
        <button type="button" onClick={() => setDate(today)}>
          Today
        </button>
        <button type="button" aria-pressed={mode === "day"} onClick={() => setMode("day")}>
          Day
        </button>
        <button type="button" aria-pressed={mode === "week"} onClick={() => setMode("week")}>
          Week
        </button>
        <button
          type="button"
          aria-expanded={filtersOpen}
          onClick={() => {
            setFiltersOpen(!filtersOpen);
            setOpenColumn(null);
          }}
        >
          Filters
        </button>
        <button type="button" onClick={() => setFilters(createEmptyFilters())}>
          Clear filters
        </button>
      </div>
      {filtersOpen ? (
        <fieldset className="showcase-filters">
          <legend className="sr-only">Calendar screening filters</legend>
          {COLUMNS.filter((column) => column.key !== "movie").map((column) => (
            <div className="showcase-filter-chip" key={column.key}>
              <span>{column.label}</span>
              <ColumnFilter
                column={column}
                filter={filters[column.key]}
                screenings={movieRows}
                open={openColumn === column.key}
                onOpenChange={(open) => setOpenColumn(open ? column.key : null)}
                onChange={(patch) =>
                  setFilters((old) => ({
                    ...old,
                    [column.key]: { ...old[column.key], ...patch },
                  }))
                }
              />
            </div>
          ))}
        </fieldset>
      ) : null}
      <div className="result-strip" aria-live="polite">
        {current ? `${visible.length} of ${movieRows.length} showtimes` : "Loading showtimes…"}
      </div>
      {current?.failed.length ? (
        <p className="status-strip error" role="alert">
          Could not load {current.failed.map(dateLabel).join(", ")}. Other dates are shown below.
        </p>
      ) : null}
      {current && visible.length === 0 ? (
        <p className="empty-state">No published showtimes match your filters for this period.</p>
      ) : null}
      <div className="movie-calendar-scroll">
        <div className="movie-calendar-grid" data-testid="showtime-calendar">
          <div className="movie-calendar-axis">
            <div className="movie-calendar-heading">Time</div>
            {hours.map((hour) => (
              <div className="movie-calendar-hour" key={hour} style={{ height: hourHeight }}>
                {hour % 12 || 12} {hour % 24 < 12 ? "AM" : "PM"}
              </div>
            ))}
          </div>
          {days.map((day, index) => {
            const column = columns[index];
            if (!column) return null;
            return (
              <div
                className="movie-calendar-day"
                key={day}
                style={{ minWidth: Math.max(mode === "day" ? 240 : 140, column.lanes * 125) }}
              >
                <div className="movie-calendar-heading">
                  <button
                    type="button"
                    disabled={day < today}
                    onClick={() => {
                      setDate(day);
                      setMode("day");
                    }}
                  >
                    {dateLabel(day)}
                  </button>
                </div>
                <div className="movie-calendar-track" style={{ height }}>
                  {column.events.map(({ screening, start, end, lane }) => (
                    <article
                      className="movie-calendar-event"
                      data-testid="calendar-showtime"
                      key={`${screening.showtime_id}|${screening.advertised_start}`}
                      style={{
                        top: ((start - firstHour * 60) / 60) * hourHeight,
                        height: Math.max(32, ((end - start) / 60) * hourHeight),
                        left: `${(lane / column.lanes) * 100}%`,
                        width: `${100 / column.lanes}%`,
                      }}
                    >
                      <strong>{formatListedTime(screening.advertised_start)}</strong>
                      <span>{screening.theatre}</span>
                      <span>{screening.format}</span>
                      {screening.estimated_end ? (
                        <span>Ends {formatListedTime(screening.estimated_end)}</span>
                      ) : (
                        <span>{screening.runtime_minutes ? "Runtime only" : "End unknown"}</span>
                      )}
                      <TicketLink screening={screening}>Tickets ↗</TicketLink>
                    </article>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
