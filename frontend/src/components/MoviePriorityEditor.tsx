import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { errandPriorityId, errandTimingLabel, MAX_ERRANDS, type RankedErrand } from "../errands";
import {
  availabilityForMovie,
  movieAvailabilityText,
  shortAvailabilityDate,
} from "../movie-availability";
import type { MovieAvailabilityResponse, Screening } from "../types";
import "../movie-priority-drag.css";
import { ErrandEditor } from "./ErrandEditor";

const LONG_PRESS_MS = 450;
const HOLD_MOVE_TOLERANCE_PX = 8;

interface Props {
  movies: readonly string[];
  priorityOrder: readonly string[];
  errands: readonly RankedErrand[];
  planDate: string;
  homeConfigured: boolean;
  screeningsByMovie: ReadonlyMap<string, Screening>;
  availability: MovieAvailabilityResponse | null;
  availabilityError: boolean;
  selectedDate: string;
  pinnedMovies: readonly string[];
  defaultRuntimeByMovie: Readonly<Record<string, number | null>>;
  runtimeOverrides: Readonly<Record<string, number>>;
  onMove: (item: string, destinationIndex: number) => void;
  onSaveErrand: (errand: RankedErrand) => void;
  onRemoveErrand: (id: string) => void;
  onToggleErrandPin: (id: string) => void;
  onTogglePinned: (movie: string) => void;
  onRemoveMovie: (movie: string) => void;
  onRuntimeOverrideChange: (movie: string, minutes: number | null) => void;
}

export function MoviePriorityEditor({
  movies,
  priorityOrder,
  errands,
  planDate,
  homeConfigured,
  screeningsByMovie,
  availability,
  availabilityError,
  selectedDate,
  pinnedMovies,
  defaultRuntimeByMovie,
  runtimeOverrides,
  onMove,
  onSaveErrand,
  onRemoveErrand,
  onToggleErrandPin,
  onTogglePinned,
  onRemoveMovie,
  onRuntimeOverrideChange,
}: Props) {
  const listRef = useRef<HTMLOListElement>(null);
  const activePointerId = useRef<number | null>(null);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMovieRef = useRef<string | null>(null);
  const pointerStartYRef = useRef(0);
  const lastPointerYRef = useRef(0);
  const draggedMovieRef = useRef<string | null>(null);
  const dragDestinationRef = useRef<number | null>(null);
  const rowCentersRef = useRef<number[]>([]);
  const rowShiftDistanceRef = useRef(0);
  const [pressingMovie, setPressingMovie] = useState<string | null>(null);
  const [draggingMovie, setDraggingMovie] = useState<string | null>(null);
  const [dragSourceIndex, setDragSourceIndex] = useState<number | null>(null);
  const [dragDestinationIndex, setDragDestinationIndex] = useState<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [letterboxdRatings, setLetterboxdRatings] = useState<Record<string, number | null>>({});
  const requestedRatings = useRef(new Set<string>());
  const [editingErrand, setEditingErrand] = useState<"new" | RankedErrand | null>(null);
  const errandsByKey = new Map(errands.map((errand) => [errandPriorityId(errand), errand]));

  useEffect(() => {
    for (const movie of movies) {
      const imdbId = screeningsByMovie.get(movie)?.imdb_id;
      if (!imdbId || requestedRatings.current.has(imdbId)) continue;
      requestedRatings.current.add(imdbId);
      void fetch(`/api/letterboxd-rating?imdb_id=${encodeURIComponent(imdbId)}`)
        .then((response) => {
          if (!response.ok) throw new Error("Letterboxd rating unavailable");
          return response.json() as Promise<{ rating: number | null }>;
        })
        .then(({ rating }) => {
          setLetterboxdRatings((current) => ({
            ...current,
            [imdbId]:
              typeof rating === "number" && Number.isFinite(rating) && rating >= 0 && rating <= 5
                ? rating
                : null,
          }));
        })
        .catch(() => {
          setLetterboxdRatings((current) => ({ ...current, [imdbId]: null }));
        });
    }
  }, [movies, screeningsByMovie]);

  useEffect(
    () => () => {
      if (pendingTimerRef.current !== null) clearTimeout(pendingTimerRef.current);
    },
    [],
  );

  const pinned = new Set(pinnedMovies);

  function clearPendingTimer(): void {
    if (pendingTimerRef.current === null) return;
    clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
  }

  function moveMovieToIndex(movie: string, destinationIndex: number): void {
    const currentIndex = priorityOrder.indexOf(movie);
    const boundedDestination = Math.max(0, Math.min(destinationIndex, priorityOrder.length - 1));
    if (currentIndex < 0 || currentIndex === boundedDestination) return;

    onMove(movie, boundedDestination);
  }

  function rowElements(): HTMLElement[] {
    return Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-movie-priority-row]") ?? [],
    );
  }

  function activateDrag(movie: string, pointerId: number): void {
    if (activePointerId.current !== pointerId || pendingMovieRef.current !== movie) return;
    const sourceIndex = priorityOrder.indexOf(movie);
    const rows = rowElements();
    if (sourceIndex < 0 || rows.length !== priorityOrder.length) return;

    const bounds = rows.map((row) => row.getBoundingClientRect());
    rowCentersRef.current = bounds.map((rect) => rect.top + rect.height / 2);
    if (bounds.length > 1) {
      const adjacentIndex = sourceIndex < bounds.length - 1 ? sourceIndex + 1 : sourceIndex - 1;
      const adjacent = bounds[adjacentIndex];
      const source = bounds[sourceIndex];
      rowShiftDistanceRef.current =
        adjacent && source ? Math.abs(adjacent.top - source.top) : (source?.height ?? 0);
    } else {
      rowShiftDistanceRef.current = bounds[0]?.height ?? 0;
    }

    clearPendingTimer();
    pendingMovieRef.current = null;
    draggedMovieRef.current = movie;
    dragDestinationRef.current = sourceIndex;
    setPressingMovie(null);
    setDraggingMovie(movie);
    setDragSourceIndex(sourceIndex);
    setDragDestinationIndex(sourceIndex);
    setDragOffsetY(lastPointerYRef.current - pointerStartYRef.current);
  }

  function destinationIndexAt(clientY: number): number | null {
    const centers = rowCentersRef.current;
    if (centers.length === 0) return null;

    let closestIndex = 0;
    let closestDistance = Math.abs(clientY - (centers[0] ?? clientY));
    for (let index = 1; index < centers.length; index += 1) {
      const center = centers[index];
      if (center === undefined) continue;
      const distance = Math.abs(clientY - center);
      if (distance < closestDistance) {
        closestIndex = index;
        closestDistance = distance;
      }
    }
    return closestIndex;
  }

  function beginDrag(event: PointerEvent<HTMLButtonElement>, movie: string): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const index = priorityOrder.indexOf(movie);
    if (index < 0) return;

    event.preventDefault();
    clearPendingTimer();
    activePointerId.current = event.pointerId;
    pendingMovieRef.current = movie;
    pointerStartYRef.current = event.clientY;
    lastPointerYRef.current = event.clientY;
    dragDestinationRef.current = index;
    setPressingMovie(movie);

    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    pendingTimerRef.current = setTimeout(() => activateDrag(movie, event.pointerId), LONG_PRESS_MS);
  }

  function continueDrag(event: PointerEvent<HTMLButtonElement>, movie: string): void {
    if (activePointerId.current !== event.pointerId) return;
    lastPointerYRef.current = event.clientY;

    if (draggedMovieRef.current === movie) {
      event.preventDefault();
      setDragOffsetY(event.clientY - pointerStartYRef.current);
      const destinationIndex = destinationIndexAt(event.clientY);
      if (destinationIndex === null || destinationIndex === dragDestinationRef.current) return;
      dragDestinationRef.current = destinationIndex;
      setDragDestinationIndex(destinationIndex);
      return;
    }

    if (pendingMovieRef.current !== movie) return;
    if (Math.abs(event.clientY - pointerStartYRef.current) <= HOLD_MOVE_TOLERANCE_PX) return;

    clearPendingTimer();
    pendingMovieRef.current = null;
    activePointerId.current = null;
    setPressingMovie(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function finishDrag(
    event: PointerEvent<HTMLButtonElement>,
    movie: string,
    commit: boolean,
  ): void {
    if (activePointerId.current !== event.pointerId) return;
    const destinationIndex = draggedMovieRef.current === movie ? dragDestinationRef.current : null;

    clearPendingTimer();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    activePointerId.current = null;
    pendingMovieRef.current = null;
    draggedMovieRef.current = null;
    dragDestinationRef.current = null;
    rowCentersRef.current = [];
    rowShiftDistanceRef.current = 0;
    setPressingMovie(null);
    setDraggingMovie(null);
    setDragSourceIndex(null);
    setDragDestinationIndex(null);
    setDragOffsetY(0);

    if (commit && destinationIndex !== null) moveMovieToIndex(movie, destinationIndex);
  }

  function handleDragKeyDown(event: KeyboardEvent<HTMLButtonElement>, movie: string): void {
    const index = priorityOrder.indexOf(movie);
    if (index < 0) return;
    if (event.key === "ArrowUp" && index > 0) {
      event.preventDefault();
      onMove(movie, index - 1);
    } else if (event.key === "ArrowDown" && index < priorityOrder.length - 1) {
      event.preventDefault();
      onMove(movie, index + 1);
    } else if (event.key === "Home" && index > 0) {
      event.preventDefault();
      moveMovieToIndex(movie, 0);
    }
  }

  function rowShift(index: number): number {
    if (dragSourceIndex === null || dragDestinationIndex === null || index === dragSourceIndex) {
      return 0;
    }
    if (dragSourceIndex < dragDestinationIndex) {
      return index > dragSourceIndex && index <= dragDestinationIndex
        ? -rowShiftDistanceRef.current
        : 0;
    }
    return index >= dragDestinationIndex && index < dragSourceIndex
      ? rowShiftDistanceRef.current
      : 0;
  }

  return (
    <section className="movie-priority-panel" aria-labelledby="movie-priority-heading">
      <header>
        <div>
          <p className="eyebrow">MOVIE PRIORITY</p>
          <h2 id="movie-priority-heading">Rank movies and errands</h2>
        </div>
        <div className="errand-actions">
          <span className="movie-priority-pinned-count">
            {pinnedMovies.length + errands.filter((errand) => errand.pinned).length} pinned
          </span>
          <button
            type="button"
            disabled={errands.length >= MAX_ERRANDS || editingErrand !== null}
            onClick={() => setEditingErrand("new")}
          >
            + Add errand
          </button>
        </div>
      </header>
      <p className="movie-priority-help" id="movie-priority-help">
        Higher-ranked items are worth more want points. Hold and drag the handle to reorder, or use
        Top to move an item to #1. Pin a movie or errand to require it in every itinerary. Errands
        don't count toward the number of movies. Use × to remove an item. Future showtimes are
        published listings, not predicted theater exit dates.
      </p>
      {errands.length >= MAX_ERRANDS ? (
        <p className="movie-priority-help">Up to {MAX_ERRANDS} errands per day.</p>
      ) : null}
      {editingErrand !== null ? (
        <ErrandEditor
          key={editingErrand === "new" ? "new" : editingErrand.id}
          date={planDate}
          homeConfigured={homeConfigured}
          {...(editingErrand === "new" ? {} : { errand: editingErrand })}
          onSave={(errand) => {
            onSaveErrand(errand);
            setEditingErrand(null);
          }}
          onCancel={() => setEditingErrand(null)}
        />
      ) : null}
      <ol className="movie-priority-list" ref={listRef} aria-describedby="movie-priority-help">
        {priorityOrder.map((movie, index) => {
          const errand = errandsByKey.get(movie);
          const itemName = errand?.name ?? movie;
          const isPinned = errand?.pinned ?? pinned.has(movie);
          const wantScore = priorityOrder.length - index;
          const runtimeOverride = runtimeOverrides[movie];
          const defaultRuntime = defaultRuntimeByMovie[movie] ?? null;
          const screening = screeningsByMovie.get(movie);
          const later = availabilityForMovie(availability, movie);
          // Missing dates are lower bounds, even when no provider error was reported.
          const expectedDays = availability
            ? (Date.parse(`${availability.window_end}T00:00:00Z`) -
                Date.parse(`${availability.after_date}T00:00:00Z`)) /
              86_400_000
            : 0;
          const limitedListings =
            !availabilityError &&
            availability !== null &&
            expectedDays > 0 &&
            availability.checked_dates.length === expectedDays &&
            availability.unavailable_dates.length === 0 &&
            later !== null &&
            (later.scheduled_days <= 2 || later.showtime_count <= 3);
          const letterboxdScore = screening?.imdb_id
            ? letterboxdRatings[screening.imdb_id]
            : undefined;
          const letterboxdUrl =
            screening?.letterboxd_url ||
            `https://letterboxd.com/search/${encodeURIComponent(movie)}/`;
          const isPressing = pressingMovie === movie;
          const isDragging = draggingMovie === movie;
          const isDropTarget =
            draggingMovie !== null && dragDestinationIndex === index && !isDragging;
          const shift = rowShift(index);
          const rowClasses = [
            errand ? "errand-rank-row" : "",
            isPressing ? "is-pressing" : "",
            isDragging ? "is-dragging" : "",
            isDropTarget ? "is-drop-target" : "",
            shift !== 0 ? "is-shifting" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const rowStyle: CSSProperties | undefined = isDragging
            ? { transform: `translateY(${dragOffsetY}px) scale(1.015)` }
            : shift !== 0
              ? { transform: `translateY(${shift}px)` }
              : undefined;

          return (
            <li
              key={movie}
              data-movie-priority-row
              className={rowClasses.length > 0 ? rowClasses : undefined}
              style={rowStyle}
            >
              <span className="movie-priority-rank">#{index + 1}</span>
              <div className="movie-priority-title">
                <strong>{itemName}</strong>
                <span>
                  {wantScore} want point{wantScore === 1 ? "" : "s"}
                </span>
                {errand ? (
                  <div className="errand-rank-details">
                    <span>{errand.address}</span>
                    <span>{errandTimingLabel(errand, planDate)}</span>
                  </div>
                ) : (
                  <>
                    <div className="movie-priority-ratings">
                      <RatingItem
                        label="Rotten Tomatoes"
                        value={
                          screening?.rotten_tomatoes_score === null ||
                          screening?.rotten_tomatoes_score === undefined
                            ? "—"
                            : `${screening.rotten_tomatoes_score}%`
                        }
                        href={screening?.rotten_tomatoes_url}
                      />
                      <RatingItem
                        label="Metacritic"
                        value={
                          screening?.metacritic_score === null ||
                          screening?.metacritic_score === undefined
                            ? "—"
                            : `${screening.metacritic_score}/100`
                        }
                        href={screening?.metacritic_url}
                      />
                      <RatingItem
                        label="Letterboxd"
                        value={
                          letterboxdScore === undefined || letterboxdScore === null
                            ? "—"
                            : `${letterboxdScore.toFixed(2)}/5`
                        }
                        href={letterboxdUrl}
                      />
                    </div>
                    <div
                      className={`movie-priority-availability${limitedListings ? " is-limited" : ""}`}
                      title={`Published listings after ${shortAvailabilityDate(selectedDate)}${
                        availability
                          ? ` through ${shortAvailabilityDate(availability.window_end)}`
                          : " (next 14 days)"
                      }. Not a predicted theater exit date.`}
                    >
                      {limitedListings ? (
                        <strong>
                          {later?.scheduled_days === 0
                            ? "No later showtimes listed"
                            : "Few chances listed"}
                        </strong>
                      ) : null}
                      {!limitedListings || later?.scheduled_days !== 0 ? (
                        <span>{movieAvailabilityText(later, availability, availabilityError)}</span>
                      ) : null}
                      {later?.last_scheduled_date ? (
                        <span>Last listed {shortAvailabilityDate(later.last_scheduled_date)}</span>
                      ) : null}
                    </div>
                  </>
                )}
              </div>
              {errand ? (
                <div className="movie-runtime-editor errand-duration">
                  <span>Errand · {errand.duration_minutes} min</span>
                  <button
                    type="button"
                    disabled={editingErrand !== null}
                    aria-label={`Edit ${itemName}`}
                    onClick={() => setEditingErrand(errand)}
                  >
                    Edit
                  </button>
                </div>
              ) : (
                <label className="movie-runtime-editor">
                  <span>Runtime</span>
                  <span className="movie-runtime-input">
                    <input
                      type="number"
                      min="1"
                      max="600"
                      step="1"
                      inputMode="numeric"
                      aria-label={`${movie} runtime minutes`}
                      value={runtimeOverride ?? ""}
                      placeholder={defaultRuntime === null ? "Set" : String(defaultRuntime)}
                      onChange={(event) => {
                        const raw = event.currentTarget.value;
                        if (raw === "") {
                          onRuntimeOverrideChange(movie, null);
                          return;
                        }
                        const minutes = Number(raw);
                        if (Number.isInteger(minutes)) onRuntimeOverrideChange(movie, minutes);
                      }}
                    />
                    <span>min</span>
                  </span>
                  <small>
                    {runtimeOverride !== undefined
                      ? "Manual override"
                      : defaultRuntime === null
                        ? "Unknown — set manually"
                        : `Fetched ${defaultRuntime} min`}
                  </small>
                </label>
              )}
              <button
                type="button"
                className={isPinned ? "movie-pin is-pinned" : "movie-pin"}
                aria-pressed={isPinned}
                aria-label={`${isPinned ? "Unpin" : "Pin"} ${itemName}`}
                onClick={() => (errand ? onToggleErrandPin(errand.id) : onTogglePinned(movie))}
              >
                {isPinned ? "Pinned" : "Pin"}
              </button>
              <div className="movie-priority-ordering">
                <button
                  type="button"
                  className="movie-priority-drag-handle"
                  aria-label={`Hold and drag ${itemName} to reorder`}
                  title="Hold, then drag to reorder"
                  onPointerDown={(event) => beginDrag(event, movie)}
                  onPointerMove={(event) => continueDrag(event, movie)}
                  onPointerUp={(event) => finishDrag(event, movie, true)}
                  onPointerCancel={(event) => finishDrag(event, movie, false)}
                  onKeyDown={(event) => handleDragKeyDown(event, movie)}
                >
                  <svg className="movie-priority-drag-icon" viewBox="0 0 18 18" aria-hidden="true">
                    <path d="M3 5h12M3 9h12M3 13h12" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="movie-priority-top"
                  aria-label={`Move ${itemName} up; send to top`}
                  title="Send to top"
                  disabled={index === 0}
                  onClick={() => moveMovieToIndex(movie, 0)}
                >
                  Top
                </button>
                <button
                  type="button"
                  className="movie-priority-remove"
                  aria-label={
                    errand ? `Remove errand ${itemName}` : `Remove ${movie} from wanted movies`
                  }
                  title={errand ? "Remove errand" : "Remove from wanted movies"}
                  onClick={() => {
                    if (errand) {
                      if (editingErrand !== "new" && editingErrand?.id === errand.id)
                        setEditingErrand(null);
                      onRemoveErrand(errand.id);
                    } else onRemoveMovie(movie);
                  }}
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function RatingItem({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string | undefined;
}) {
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {label} <strong>{value}</strong>
    </a>
  ) : (
    <span>
      {label} <strong>{value}</strong>
    </span>
  );
}
