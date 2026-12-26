import { useState } from "react";

import { searchErrandPlaces } from "../api";
import {
  addLocalMinutes,
  dateOffset,
  formatErrandDateTime,
  MAX_ERRAND_DURATION,
  MAX_ERRAND_WINDOWS,
  type RankedErrand,
} from "../errands";
import type { ErrandPlace, ErrandWindow } from "../types";

interface Props {
  date: string;
  homeConfigured: boolean;
  errand?: RankedErrand;
  onSave: (errand: RankedErrand) => void;
  onCancel: () => void;
}

type EditableWindow = ErrandWindow & { key: string };
type SelectedLocation =
  | (ErrandPlace & { location_kind?: "place" })
  | { location_kind: "home"; address: "Home"; name: string };

function uniqueId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function editableWindow(window: ErrandWindow = { start: "", end: "" }): EditableWindow {
  return { start: window.start.slice(0, 16), end: window.end.slice(0, 16), key: uniqueId() };
}

export function ErrandEditor({ date, homeConfigured, errand, onSave, onCancel }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ErrandPlace[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [place, setPlace] = useState<SelectedLocation | null>(
    errand
      ? errand.location_kind === "home"
        ? { location_kind: "home", address: "Home", name: errand.name }
        : {
            name: errand.name,
            address: errand.address,
            latitude: errand.latitude,
            longitude: errand.longitude,
            hours_status: "unknown",
            windows: null,
          }
      : null,
  );
  const [name, setName] = useState(errand?.name ?? "");
  const [duration, setDuration] = useState(String(errand?.duration_minutes ?? 20));
  const [scheduleMode, setScheduleMode] = useState<"window" | "fixed">(
    errand?.scheduleMode ?? "window",
  );
  const [windows, setWindows] = useState<EditableWindow[]>(() =>
    errand?.scheduleMode === "window" ? errand.windows.map(editableWindow) : [editableWindow()],
  );
  const [fixedTime, setFixedTime] = useState(
    errand?.scheduleMode === "fixed" ? (errand.windows[0]?.start ?? "") : "",
  );
  const [pinned, setPinned] = useState(errand?.pinned ?? false);
  const [formError, setFormError] = useState("");

  async function search(): Promise<void> {
    if (!query.trim()) return;
    setSearching(true);
    setSearchError("");
    setResults(null);
    try {
      const response = await searchErrandPlaces(query.trim(), date);
      setResults(response.places);
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : "Place search is unavailable.");
    } finally {
      setSearching(false);
    }
  }

  function choosePlace(selected: ErrandPlace): void {
    setPlace(selected);
    setName(selected.name);
    setWindows(
      selected.windows?.length ? selected.windows.map(editableWindow) : [editableWindow()],
    );
    setFixedTime("");
    setResults(null);
    setFormError("");
  }

  function chooseHome(): void {
    setPlace({ location_kind: "home", address: "Home", name: "Home" });
    setName("Home");
    setWindows([editableWindow({ start: `${date}T00:00`, end: `${dateOffset(date, 1)}T00:00` })]);
    setFixedTime("");
    setResults(null);
    setQuery("");
    setFormError("");
    setSearchError("");
  }

  function changeWindow(index: number, field: keyof ErrandWindow, value: string): void {
    setWindows((current) =>
      current.map((window, position) =>
        position === index ? { ...window, [field]: value } : window,
      ),
    );
  }

  function save(): void {
    setFormError("");
    if (!place || !name.trim()) {
      setFormError("Select a location and enter an errand name.");
      return;
    }
    if (place.location_kind === "home" && !homeConfigured) {
      setFormError("Set a home address in Settings or select another location.");
      return;
    }
    const minutes = Number(duration);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ERRAND_DURATION) {
      setFormError(`Enter a duration from 1 to ${MAX_ERRAND_DURATION} minutes.`);
      return;
    }
    if (scheduleMode === "fixed" && !fixedTime) {
      setFormError("Enter an exact start time.");
      return;
    }
    const timing =
      scheduleMode === "fixed"
        ? [{ start: fixedTime, end: addLocalMinutes(fixedTime, minutes) }]
        : windows.map(({ start, end }) => ({ start, end }));
    const earliest = `${date}T00:00`;
    const latest = `${dateOffset(date, 2)}T00:00`;
    for (const window of timing) {
      if (!window.start || !window.end) {
        setFormError("Enter the opening and closing time for each available window.");
        return;
      }
      if (
        window.start < earliest ||
        window.start >= latest ||
        window.end > latest ||
        window.end <= window.start
      ) {
        setFormError("Use a valid time on this day or the following day.");
        return;
      }
      if (window.end < addLocalMinutes(window.start, minutes)) {
        setFormError("Each time window must be long enough for the entire errand.");
        return;
      }
    }
    onSave({
      id: errand?.id ?? uniqueId(),
      name: name.trim(),
      ...(place.location_kind === "home"
        ? { location_kind: "home", address: "Home" }
        : { address: place.address, latitude: place.latitude, longitude: place.longitude }),
      duration_minutes: minutes,
      windows: timing,
      scheduleMode,
      pinned,
    });
  }

  return (
    <section className="errand-editor" aria-label={errand ? "Edit errand" : "Add errand"}>
      <header>
        <strong>{errand ? "Edit errand" : "Add errand"}</strong>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </header>
      <div className="errand-home-choice">
        <button type="button" disabled={!homeConfigured || searching} onClick={chooseHome}>
          Use Home
        </button>
        {!homeConfigured ? (
          <small>
            <a href="/settings">Set a home address</a> to use Home as a location.
          </small>
        ) : (
          <small>Uses your active route home; no business search needed.</small>
        )}
      </div>
      <form
        className="errand-search"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <label className="planner-control">
          Business name or address
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder="e.g. Micro Center, Phoenix"
          />
        </label>
        <button type="submit" disabled={searching || !query.trim()}>
          {searching ? "Searching…" : "Search"}
        </button>
      </form>
      {searchError ? (
        <p className="errand-error" role="alert">
          {searchError}
        </p>
      ) : null}
      {results ? (
        <>
          {results.length === 0 ? (
            <p role="status">No locations found. Try the full address or include the city.</p>
          ) : (
            <ul className="errand-place-results">
              {results.map((result) => (
                <li key={`${result.latitude}|${result.longitude}|${result.address}|${result.name}`}>
                  <button type="button" onClick={() => choosePlace(result)}>
                    <strong>{result.name}</strong>
                    <span>{result.address}</span>
                    <small>
                      {result.hours_status === "known"
                        ? result.windows
                            ?.map(
                              (window) =>
                                `${formatErrandDateTime(window.start, date)}–${formatErrandDateTime(window.end, date)}`,
                            )
                            .join(" / ")
                        : result.hours_status === "closed"
                          ? "Reported closed on this date"
                          : "Hours unavailable"}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <PlaceAttribution />
        </>
      ) : null}
      {place ? (
        <form
          className="errand-form"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="errand-location">
            <strong>Location</strong>
            <span>{place.address}</span>
          </div>
          {!results && place.location_kind !== "home" ? <PlaceAttribution /> : null}
          <div className="errand-form-fields">
            <label className="planner-control">
              Errand name
              <input
                type="text"
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </label>
            <label className="planner-control">
              Duration (minutes)
              <input
                type="number"
                min={1}
                max={MAX_ERRAND_DURATION}
                step={1}
                required
                value={duration}
                onChange={(event) => setDuration(event.currentTarget.value)}
              />
            </label>
          </div>
          <label className="planner-control">
            Timing
            <select
              value={scheduleMode}
              onChange={(event) =>
                setScheduleMode(event.currentTarget.value === "fixed" ? "fixed" : "window")
              }
            >
              <option value="window">Flexible time window</option>
              <option value="fixed">Fixed start time</option>
            </select>
          </label>
          {scheduleMode === "fixed" ? (
            <label className="planner-control">
              Exact start
              <input
                type="datetime-local"
                min={`${date}T00:00`}
                max={`${dateOffset(date, 1)}T23:59`}
                value={fixedTime}
                required
                onChange={(event) => setFixedTime(event.currentTarget.value)}
              />
            </label>
          ) : (
            <>
              {place.location_kind === "home" ? (
                <p>Available all day by default. Change the window if needed.</p>
              ) : place.hours_status === "known" ? (
                <p>Reported business hours are editable. Verify holiday hours before leaving.</p>
              ) : place.hours_status === "closed" ? (
                <p role="status">
                  Reported closed for this date. Enter an available window if you know it is open,
                  or switch to a fixed start.
                </p>
              ) : !errand || !windows[0]?.start ? (
                <p role="status">
                  Hours unavailable. Enter the opening and closing times, or switch to a fixed
                  start.
                </p>
              ) : null}
              {windows.map((window, index) => (
                <div className="errand-window" key={window.key}>
                  <label className="planner-control">
                    Open from{windows.length > 1 ? ` (${index + 1})` : ""}
                    <input
                      type="datetime-local"
                      min={`${date}T00:00`}
                      max={`${dateOffset(date, 1)}T23:59`}
                      required
                      value={window.start}
                      onChange={(event) => changeWindow(index, "start", event.currentTarget.value)}
                    />
                  </label>
                  <label className="planner-control">
                    Finish by{windows.length > 1 ? ` (${index + 1})` : ""}
                    <input
                      type="datetime-local"
                      min={`${date}T00:00`}
                      max={`${dateOffset(date, 2)}T00:00`}
                      required
                      value={window.end}
                      onChange={(event) => changeWindow(index, "end", event.currentTarget.value)}
                    />
                  </label>
                  {windows.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Remove time window ${index + 1}`}
                      onClick={() =>
                        setWindows((current) => current.filter((_, position) => position !== index))
                      }
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              ))}
              {windows.length < MAX_ERRAND_WINDOWS ? (
                <button
                  type="button"
                  className="errand-window-add"
                  onClick={() => setWindows((current) => [...current, editableWindow()])}
                >
                  Add another window
                </button>
              ) : null}
            </>
          )}
          <label className="errand-required">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(event) => setPinned(event.currentTarget.checked)}
            />
            Pin — must include in every itinerary
          </label>
          {formError ? (
            <p className="errand-error" role="alert">
              {formError}
            </p>
          ) : null}
          <button className="primary-action" type="submit">
            {errand ? "Save changes" : "Add to ranking"}
          </button>
        </form>
      ) : (
        <p>Choose Home or a search result to set the duration and timing.</p>
      )}
    </section>
  );
}

function PlaceAttribution() {
  return (
    <small>
      Place data ©{" "}
      <a
        className="errand-attribution"
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
      >
        OpenStreetMap contributors
      </a>
    </small>
  );
}
