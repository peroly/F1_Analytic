import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  fetchFastestLaps,
  fetchLapPace,
  fetchLapSectors,
} from "../api/f1Api";
import { getDriverColor } from "../constants/teamColors";
import { computeFallbackFastestLaps } from "../utils/dataProcessor";

function formatLapTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  const mins = Math.floor(seconds / 60);
  const rem = (seconds % 60).toFixed(3).padStart(6, "0");
  return mins > 0 ? `${mins}:${rem}` : `${rem}s`;
}

function formatSector(seconds) {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  return `${seconds.toFixed(3)}s`;
}

function PaceTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload || {};

  return (
    <div
      style={{
        background: "#1a1d27",
        border: "1px solid #2d3148",
        borderRadius: 8,
        padding: "10px 14px",
        fontSize: 13,
      }}
    >
      <div style={{ color: "#9ca3af", marginBottom: 6 }}>Lap {label}</div>
      {payload.map((entry) => {
        const drv = entry.dataKey;
        const meta = row[`meta_${drv}`];
        return (
          <div
            key={drv}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginBottom: 3,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: entry.color,
              }}
            />
            <span style={{ color: entry.color, fontWeight: 600 }}>{drv}:</span>
            <span>{formatLapTime(entry.value)}</span>
            {meta?.compound && meta.compound !== "UNKNOWN" && (
              <span style={{ fontSize: 11, color: "#9ca3af" }}>
                ({meta.compound} · L{meta.tyre_life})
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function LapAnalytics({
  year,
  grandPrix,
  session,
  drivers,
  driverTeams,
  refreshTrigger,
  rawData,
  isFastestCompare,
  onJumpToLap,
  onToggleFastestCompare,
}) {
  const [excludePit, setExcludePit] = useState(true);
  const [paceData, setPaceData] = useState({ laps: [], degradation: [] });
  const [sectorData, setSectorData] = useState({
    overall_best_sectors: {},
    drivers: [],
  });
  const [fastestData, setFastestData] = useState({
    overall_fastest: null,
    fastest_by_driver: {},
  });

  useEffect(() => {
    if (!year || !grandPrix || !session || !drivers?.length) {
      setPaceData({ laps: [], degradation: [] });
      setSectorData({ overall_best_sectors: {}, drivers: [] });
      setFastestData({ overall_fastest: null, fastest_by_driver: {} });
      return;
    }

    const controller = new AbortController();
    const loadAll = async () => {
      try {
        const [pace, sectors, fastest] = await Promise.all([
          fetchLapPace({
            year,
            grandPrix,
            session,
            drivers,
            excludePit,
            signal: controller.signal,
          }),
          fetchLapSectors({
            year,
            grandPrix,
            session,
            drivers,
            signal: controller.signal,
          }),
          fetchFastestLaps({
            year,
            grandPrix,
            session,
            drivers,
            signal: controller.signal,
          }),
        ]);
        setPaceData(pace);
        setSectorData(sectors);
        setFastestData(fastest);
      } catch (err) {
        if (err.name !== "AbortError") {
          console.error("Gagal memuat analitik lap:", err);
        }
      }
    };

    loadAll();
    return () => controller.abort();
  }, [year, grandPrix, session, drivers, excludePit, refreshTrigger]);

  // Fallback ke kalkulasi dari rawData jika koleksi lap_times masih kosong
  const fallbackFastest = useMemo(
    () => computeFallbackFastestLaps(rawData, drivers),
    [rawData, drivers]
  );

  const effectiveByDriver = useMemo(
    () => ({
      ...fallbackFastest.byDriver,
      ...(fastestData.fastest_by_driver || {}),
    }),
    [fallbackFastest.byDriver, fastestData.fastest_by_driver]
  );

  const effectiveOverallFastest = useMemo(() => {
    if (fastestData.overall_fastest) return fastestData.overall_fastest;
    if (fallbackFastest.overall) return fallbackFastest.overall;
    return Object.values(effectiveByDriver).reduce(
      (best, item) =>
        !best || item.lap_time_sec < best.lap_time_sec ? item : best,
      null
    );
  }, [fastestData.overall_fastest, fallbackFastest.overall, effectiveByDriver]);

  const fastestLapMap = useMemo(() => {
    const map = {};
    for (const [drv, info] of Object.entries(effectiveByDriver || {})) {
      if (info?.lap_number != null) {
        map[drv] = info.lap_number;
      }
    }
    return map;
  }, [effectiveByDriver]);

  const canCompareFastest =
    (drivers?.length || 0) > 1 && Object.keys(fastestLapMap).length >= 2;

  // Pivot data pace per lap_number untuk Recharts
  const paceChartData = useMemo(() => {
    if (!paceData.laps?.length) return [];
    const byLap = new Map();

    for (const lap of paceData.laps) {
      if (lap.lap_time_sec == null) continue;
      if (!byLap.has(lap.lap_number)) {
        byLap.set(lap.lap_number, { lap_number: lap.lap_number });
      }
      const row = byLap.get(lap.lap_number);
      row[lap.driver_code] = lap.lap_time_sec;
      row[`meta_${lap.driver_code}`] = {
        compound: lap.compound,
        tyre_life: lap.tyre_life,
      };
    }

    return [...byLap.values()].sort((a, b) => a.lap_number - b.lap_number);
  }, [paceData.laps]);

  const hasShortcut = effectiveOverallFastest != null || canCompareFastest;
  const hasPace = paceChartData.length > 0;
  const hasSectors = (sectorData.drivers?.length || 0) > 0;

  if (!hasShortcut && !hasPace && !hasSectors) {
    return null;
  }

  const overallSectors = sectorData.overall_best_sectors || {};

  return (
    <div className="lap-analytics-section">
      {/* ── Shortcut Fastest Lap & Compare Q/SQ ── */}
      {hasShortcut && (
        <div className="fastest-shortcut-bar">
          <div className="fastest-shortcut-info">
            <span className="fastest-badge">Fastest Lap</span>
            {effectiveOverallFastest ? (
              <span className="fastest-detail">
                <strong
                  style={{
                    color: getDriverColor(
                      effectiveOverallFastest.driver_code,
                      driverTeams?.[effectiveOverallFastest.driver_code]
                    ),
                  }}
                >
                  {effectiveOverallFastest.driver_code}
                </strong>{" "}
                · Lap {effectiveOverallFastest.lap_number} ·{" "}
                <strong>
                  {formatLapTime(effectiveOverallFastest.lap_time_sec)}
                </strong>
                {effectiveOverallFastest.compound &&
                  effectiveOverallFastest.compound !== "UNKNOWN" && (
                    <span className="fastest-compound">
                      {" "}
                      ({effectiveOverallFastest.compound})
                    </span>
                  )}
              </span>
            ) : (
              <span className="fastest-detail">
                Lap tercepat siap dibandingkan
              </span>
            )}
          </div>

          <div className="fastest-shortcut-actions">
            {effectiveOverallFastest && (
              <button
                type="button"
                className="track-btn"
                onClick={() => onJumpToLap(effectiveOverallFastest.lap_number)}
              >
                Lihat Lap {effectiveOverallFastest.lap_number}
              </button>
            )}

            {canCompareFastest && (
              <button
                type="button"
                className={`track-btn ${isFastestCompare ? "active-play" : ""}`}
                onClick={() => onToggleFastestCompare(fastestLapMap)}
                title="Sejajarkan lap tercepat masing-masing pembalap dari t=0 (cocok untuk Qualifying / Sprint Qualifying)"
              >
                {isFastestCompare
                  ? "Membandingkan Fastest Lap"
                  : "Bandingkan Fastest Lap (Q/SQ)"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Tren Pace & Degradasi Ban ── */}
      {hasPace && (
        <div className="chart-card">
          <div className="lap-card-header">
            <h3>Tren Pace & Degradasi Ban</h3>
            <label className="pit-toggle-label">
              <input
                type="checkbox"
                checked={!excludePit}
                onChange={(e) => setExcludePit(!e.target.checked)}
              />
              Sertakan Pit Lap
            </label>
          </div>

          <ResponsiveContainer width="100%" height={240}>
            <LineChart
              data={paceChartData}
              margin={{ top: 5, right: 20, bottom: 5, left: 10 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#2d3148" />
              <XAxis
                dataKey="lap_number"
                tick={{ fill: "#9ca3af", fontSize: 12 }}
                tickFormatter={(v) => `L${v}`}
              />
              <YAxis
                tick={{ fill: "#9ca3af", fontSize: 12 }}
                domain={["auto", "auto"]}
                tickFormatter={(v) => formatLapTime(v)}
                width={70}
              />
              <Tooltip content={<PaceTooltip />} />
              {drivers.map((drv) => (
                <Line
                  key={drv}
                  type="monotone"
                  dataKey={drv}
                  stroke={getDriverColor(drv, driverTeams?.[drv])}
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>

          {paceData.degradation?.length > 0 && (
            <div className="deg-chips-wrap">
              {paceData.degradation.map((stint) => {
                const color = getDriverColor(
                  stint.driver_code,
                  driverTeams?.[stint.driver_code]
                );
                const sign = stint.deg_per_lap_sec > 0 ? "+" : "";
                return (
                  <div
                    key={`${stint.driver_code}-${stint.stint}`}
                    className="deg-chip"
                    style={{ borderLeftColor: color }}
                  >
                    <span className="deg-driver" style={{ color }}>
                      {stint.driver_code}
                    </span>
                    <span className="deg-meta">
                      S{stint.stint} · {stint.compound} (L{stint.start_lap}–L
                      {stint.end_lap})
                    </span>
                    <span
                      className={`deg-slope ${
                        stint.deg_per_lap_sec > 0.05 ? "warn" : "good"
                      }`}
                    >
                      {sign}
                      {stint.deg_per_lap_sec.toFixed(3)} s/lap
                    </span>
                    <span className="deg-avg">
                      Avg {formatLapTime(stint.avg_lap_time_sec)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Analisis Sektor & Theoretical Best Lap ── */}
      {hasSectors && (
        <div className="chart-card">
          <h3>Analisis Sektor & Theoretical Best Lap</h3>
          <div className="sector-table-wrap">
            <table className="sector-table">
              <thead>
                <tr>
                  <th>Driver</th>
                  <th>Best Lap</th>
                  <th>Sector 1</th>
                  <th>Sector 2</th>
                  <th>Sector 3</th>
                  <th>Theoretical Best</th>
                  <th>Actual Best</th>
                  <th>Gap</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sectorData.drivers.map((row) => {
                  const color = getDriverColor(
                    row.driver_code,
                    driverTeams?.[row.driver_code]
                  );
                  const isS1Purple =
                    row.best_sector_1 != null &&
                    row.best_sector_1 === overallSectors.sector_1;
                  const isS2Purple =
                    row.best_sector_2 != null &&
                    row.best_sector_2 === overallSectors.sector_2;
                  const isS3Purple =
                    row.best_sector_3 != null &&
                    row.best_sector_3 === overallSectors.sector_3;

                  return (
                    <tr key={row.driver_code}>
                      <td>
                        <span style={{ color, fontWeight: 700 }}>
                          {row.driver_code}
                        </span>
                      </td>
                      <td>
                        {row.best_lap_number != null
                          ? `L${row.best_lap_number}`
                          : "—"}
                      </td>
                      <td className={isS1Purple ? "sector-purple" : ""}>
                        {formatSector(row.best_sector_1)}
                      </td>
                      <td className={isS2Purple ? "sector-purple" : ""}>
                        {formatSector(row.best_sector_2)}
                      </td>
                      <td className={isS3Purple ? "sector-purple" : ""}>
                        {formatSector(row.best_sector_3)}
                      </td>
                      <td className="sector-theoretical">
                        {formatLapTime(row.theoretical_best_lap)}
                      </td>
                      <td>
                        <strong>{formatLapTime(row.actual_best_lap)}</strong>
                      </td>
                      <td className="sector-gap">
                        {row.potential_gain != null
                          ? `+${row.potential_gain.toFixed(3)}s`
                          : "—"}
                      </td>
                      <td>
                        {row.best_lap_number != null && (
                          <button
                            type="button"
                            className="track-btn"
                            onClick={() => onJumpToLap(row.best_lap_number)}
                          >
                            Lihat
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
