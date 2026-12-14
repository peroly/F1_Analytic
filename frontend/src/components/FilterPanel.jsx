import { useState, useEffect } from "react";
import { fetchSchedule, fetchDrivers } from "../api/f1Api";
import { getDriverColor } from "../constants/teamColors";

const SESSIONS = [
  { value: "R", label: "Race" },
  { value: "Q", label: "Qualifying" },
  { value: "SQ", label: "Sprint Qualifying" },
  { value: "S", label: "Sprint" },
  { value: "FP1", label: "Practice 1" },
  { value: "FP2", label: "Practice 2" },
  { value: "FP3", label: "Practice 3" },
];

const YEARS = Array.from({ length: 9 }, (_, i) => 2018 + i); // 2018-2026
const MAX_SELECTED_DRIVERS = 25;

export default function FilterPanel({
  onApply,
  availableLaps,
  selectedLap,
  isManualLap,
  onLapChange,
  onFollowLiveLap,
  isFastestCompare,
  isPaused,
  onTogglePause,
  isStreaming,
  isLoading,
}) {
  const [year, setYear] = useState("");
  const [events, setEvents] = useState([]);
  const [grandPrix, setGrandPrix] = useState("");
  const [session, setSession] = useState("R");
  const [drivers, setDrivers] = useState([]);
  const [selectedDrivers, setSelectedDrivers] = useState([]);
  const [maxLaps, setMaxLaps] = useState(5);

  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [loadingDrivers, setLoadingDrivers] = useState(false);
  const [error, setError] = useState(null);

  // ── Cascading: Year → Schedule ──
  useEffect(() => {
    if (!year) {
      setEvents([]);
      setGrandPrix("");
      return;
    }

    setLoadingSchedule(true);
    setError(null);
    fetchSchedule(year)
      .then((data) => {
        setEvents(data.events || []);
        setGrandPrix("");
        setDrivers([]);
        setSelectedDrivers([]);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoadingSchedule(false));
  }, [year]);

  // ── Cascading: GP + Session → Drivers ──
  useEffect(() => {
    if (!year || !grandPrix || !session) {
      setDrivers([]);
      setSelectedDrivers([]);
      return;
    }

    setLoadingDrivers(true);
    setError(null);
    fetchDrivers(year, grandPrix, session)
      .then((data) => {
        setDrivers(data.drivers || []);
        setSelectedDrivers([]);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoadingDrivers(false));
  }, [year, grandPrix, session]);

  const toggleDriver = (code) => {
    setSelectedDrivers((prev) =>
      prev.includes(code)
        ? prev.filter((c) => c !== code)
        : prev.length < MAX_SELECTED_DRIVERS
          ? [...prev, code]
          : prev
    );
  };

  const handleApply = () => {
    if (!year || !grandPrix || !session) return;
    onApply({
      year: Number(year),
      grandPrix,
      session,
      drivers: selectedDrivers,
      maxLaps: Math.min(78, Math.max(1, Number(maxLaps) || 5)),
    });
  };

  const canApply = year && grandPrix && session;
  const canStartStream = canApply && selectedDrivers.length > 0;

  return (
    <aside className="sidebar">
      <h2>Filter Telemetri</h2>

      {error && (
        <div
          style={{
            color: "var(--danger)",
            fontSize: 13,
            padding: "8px 12px",
            background: "rgba(239,68,68,0.1)",
            borderRadius: "var(--radius)",
          }}
        >
          {error}
        </div>
      )}

      {/* Year */}
      <div className="filter-group">
        <label>Tahun</label>
        <select value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">— Pilih Tahun —</option>
          {YEARS.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      {/* Grand Prix */}
      <div className="filter-group">
        <label>
          Grand Prix{" "}
          {loadingSchedule && <span className="loading-spinner" />}
        </label>
        <select
          value={grandPrix}
          onChange={(e) => setGrandPrix(e.target.value)}
          disabled={!events.length}
        >
          <option value="">— Pilih Sirkuit —</option>
          {events.map((ev) => (
            <option key={ev.round} value={ev.location}>
              R{ev.round} · {ev.event_name} — {ev.location} ({ev.country})
            </option>
          ))}
        </select>
      </div>

      {/* Session */}
      <div className="filter-group">
        <label>Sesi</label>
        <select value={session} onChange={(e) => setSession(e.target.value)}>
          {SESSIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      {/* Drivers */}
      <div className="filter-group">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <label style={{ margin: 0 }}>
            Pembalap (Multi-Driver){" "}
            {loadingDrivers && <span className="loading-spinner" />}
          </label>
          {selectedDrivers.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedDrivers([])}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--text-muted)",
                fontSize: 12,
                cursor: "pointer",
                textDecoration: "underline",
              }}
            >
              Reset
            </button>
          )}
        </div>
        {drivers.length > 0 ? (
          <>
            <div className="driver-list">
              {drivers.map((drv) => {
                const isSelected = selectedDrivers.includes(drv.code);
                const color = getDriverColor(drv.code, drv.team);
                return (
                  <div
                    key={drv.code}
                    className={`driver-item ${isSelected ? "selected" : ""}`}
                    onClick={() => toggleDriver(drv.code)}
                  >
                    <div
                      className="color-dot"
                      style={{ background: color }}
                    />
                    <span className="driver-code">{drv.code}</span>
                    <span style={{ flex: 1 }}>
                      {drv.full_name}
                    </span>
                    <span className="driver-team">{drv.team}</span>
                  </div>
                );
              })}
            </div>
            <div className="max-drivers-hint">
              Pilih 1–{MAX_SELECTED_DRIVERS} pembalap untuk dianalisis ·{" "}
              {selectedDrivers.length} dipilih
            </div>
          </>
        ) : (
          <div
            style={{ fontSize: 13, color: "var(--text-muted)", padding: "8px 0" }}
          >
            {year && grandPrix
              ? "Memuat daftar pembalap..."
              : "Pilih tahun & GP terlebih dahulu"}
          </div>
        )}
      </div>
      
      {/* Lap */}
      <div className="filter-group">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <label style={{ margin: 0 }}>Lap</label>
          {isFastestCompare ? (
            <button
              type="button"
              onClick={onFollowLiveLap}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--accent, #38bdf8)",
                fontSize: 12,
                cursor: "pointer",
                textDecoration: "underline",
              }}
            >
              Keluar Compare
            </button>
          ) : isStreaming && isManualLap && availableLaps?.length > 0 ? (
            <button
              type="button"
              onClick={onFollowLiveLap}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--accent, #38bdf8)",
                fontSize: 12,
                cursor: "pointer",
                textDecoration: "underline",
              }}
            >
              Ikuti Live
            </button>
          ) : null}
        </div>
        <select
          value={isFastestCompare ? "" : selectedLap ?? ""}
          onChange={(e) =>
            onLapChange(e.target.value ? Number(e.target.value) : null)
          }
          disabled={!availableLaps?.length || isFastestCompare}
        >
          <option value="">
            {isFastestCompare ? "Fastest Lap per Pembalap" : "Semua Lap"}
          </option>
          {(availableLaps || []).map((l) => (
            <option key={l} value={l}>
              Lap {l}
            </option>
          ))}
        </select>
      </div>

      {/* Max Laps (stream control) */}
      <div className="filter-group">
        <label>Maks Lap (Stream)</label>
        <input
          type="number"
          min={1}
          max={78}
          value={maxLaps}
          onChange={(e) => setMaxLaps(e.target.value)}
          placeholder="5"
        />
      </div>

      {/* Action Buttons */}
      <button
        className="btn btn-primary btn-block"
        onClick={handleApply}
        disabled={!canStartStream || isLoading}
      >
        {isLoading ? "Memuat..." : "Apply Filter"}
      </button>
      {!selectedDrivers.length && canApply && (
        <div className="max-drivers-hint">
          Pilih minimal satu pembalap sebelum memuat telemetri.
        </div>
      )}

      {isStreaming && (
        <button
          className={`btn btn-block ${isPaused ? "btn-resume" : "btn-pause"}`}
          onClick={onTogglePause}
        >
          {isPaused ? "▶ Resume Stream" : "⏸ Pause Stream"}
        </button>
      )}
    </aside>
  );
}
