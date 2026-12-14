import { useEffect, useMemo, useRef, useState } from "react";
import { getDriverColor } from "../constants/teamColors";
import {
  SVG_HEIGHT,
  SVG_WIDTH,
  buildCircuitLayout,
  interpolateDriverAtTime,
} from "../utils/trackMapProcessor";

const COMPOUND_COLORS = {
  SOFT: "#EF4444",
  MEDIUM: "#F59E0B",
  HARD: "#E5E7EB",
  INTERMEDIATE: "#22C55E",
  WET: "#3B82F6",
};

const SPEED_OPTIONS = [1, 2, 4, 8];
const CHART_SYNC_INTERVAL_MS = 60;
const LIVE_BUFFER_RESERVE_SEC = 1.0;
const STREAM_IDLE_DRAIN_MS = 1500;

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1).padStart(4, "0");
  return `${mins}:${secs}`;
}

function getDriverMarkerStyles(driverCodes, driverTeams) {
  const seenColors = new Set();
  const styles = {};

  for (const drv of driverCodes) {
    const color = getDriverColor(drv, driverTeams?.[drv]);
    const isTeammateColor = seenColors.has(color);
    seenColors.add(color);
    styles[drv] = { color, isTeammateColor };
  }
  return styles;
}

export default function TrackMap({
  rawData,
  layout: externalLayout,
  tracesData,
  driverCodes,
  driverTeams,
  selectedLap,
  year,
  grandPrix,
  session,
  isStreaming,
  hasMoreLaps,
  onTimeSync,
  onLiveLapFinished,
}) {
  const [viewMode, setViewMode] = useState("live"); // "live" | "replay"
  const [isPlaying, setIsPlaying] = useState(false);
  const [cursorTime, setCursorTime] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(4);
  const [hoveredDriver, setHoveredDriver] = useState(null);

  const rafRef = useRef(null);
  const bufferWaitTimerRef = useRef(null);
  const lastFrameRef = useRef(null);
  const cursorTimeRef = useRef(0);
  const lastSyncWallRef = useRef(0);
  const lastSyncedValRef = useRef(null);
  const lastDurationGrowWallRef = useRef(0);
  const prevTotalDurationRef = useRef(0);
  const onTimeSyncRef = useRef(onTimeSync);
  const onLiveLapFinishedRef = useRef(onLiveLapFinished);

  onTimeSyncRef.current = onTimeSync;
  onLiveLapFinishedRef.current = onLiveLapFinished;

  const traces = tracesData?.traces || {};
  const totalDuration = tracesData?.totalDuration || 0;

  useEffect(() => {
    if (totalDuration > prevTotalDurationRef.current + 0.01) {
      lastDurationGrowWallRef.current = performance.now();
    }
    prevTotalDurationRef.current = totalDuration;
  }, [totalDuration]);

  const updateCursor = (nextTime, forceSync = false) => {
    const clamped = Math.max(0, Math.min(nextTime, totalDuration));
    cursorTimeRef.current = clamped;
    setCursorTime(clamped);

    const now = performance.now();
    const isAtEnd = totalDuration > 0 && clamped >= totalDuration - 0.02;
    const movedEnough =
      lastSyncedValRef.current == null ||
      Math.abs(clamped - lastSyncedValRef.current) >= 0.05;

    if (
      forceSync ||
      isAtEnd ||
      (movedEnough && now - lastSyncWallRef.current >= CHART_SYNC_INTERVAL_MS)
    ) {
      lastSyncWallRef.current = now;
      lastSyncedValRef.current = clamped;
      onTimeSyncRef.current?.(clamped);
    }
  };

  // Reset cursor saat sesi atau lap berubah
  useEffect(() => {
    setIsPlaying(false);
    setViewMode("live");
    lastSyncedValRef.current = null;
    lastSyncWallRef.current = 0;
    prevTotalDurationRef.current = totalDuration;
    lastDurationGrowWallRef.current = performance.now();

    // Saat stream aktif, mulai dari 0 agar lap diputar mulus;
    // jika stream tidak aktif (inspeksi lap historis), tampilkan penuh langsung.
    const initial = isStreaming ? 0 : totalDuration;
    cursorTimeRef.current = initial;
    setCursorTime(initial);
    onTimeSyncRef.current?.(isStreaming ? initial : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, grandPrix, session, selectedLap]);

  const fallbackLayout = useMemo(
    () => (externalLayout === undefined ? buildCircuitLayout(rawData, selectedLap) : null),
    [externalLayout, rawData, selectedLap]
  );
  const layout = externalLayout !== undefined ? externalLayout : fallbackLayout;

  const markerStyles = useMemo(
    () => getDriverMarkerStyles(driverCodes || [], driverTeams),
    [driverCodes, driverTeams]
  );

  // Loop animasi 60fps: pacing konstan dengan jitter buffer agar Live semulus Replay
  useEffect(() => {
    const shouldAnimateLive = viewMode === "live" && isStreaming;
    const shouldAnimateReplay = viewMode === "replay" && isPlaying && totalDuration > 0;

    if (!shouldAnimateLive && !shouldAnimateReplay) {
      return;
    }

    const clearTimers = () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (bufferWaitTimerRef.current != null) {
        clearTimeout(bufferWaitTimerRef.current);
        bufferWaitTimerRef.current = null;
      }
    };

    const startLoop = () => {
      lastFrameRef.current = null;

      const tick = (now) => {
        if (lastFrameRef.current == null) {
          lastFrameRef.current = now;
        }
        const deltaSec = Math.min(0.1, (now - lastFrameRef.current) / 1000);
        lastFrameRef.current = now;

        const prev = cursorTimeRef.current;

        if (viewMode === "live") {
          const streamGrowing =
            !hasMoreLaps &&
            now - lastDurationGrowWallRef.current < STREAM_IDLE_DRAIN_MS;
          const reserve = streamGrowing ? LIVE_BUFFER_RESERVE_SEC : 0;
          const targetCeiling = Math.max(0, totalDuration - reserve);
          const availableAhead = targetCeiling - prev;

          if (availableAhead <= 0.005) {
            if (hasMoreLaps && prev >= totalDuration - 0.05) {
              onLiveLapFinishedRef.current?.();
              return;
            }
            if (streamGrowing) {
              // Tunggu sebentar sampai buffer terisi lagi atau stream selesai
              bufferWaitTimerRef.current = setTimeout(() => {
                bufferWaitTimerRef.current = null;
                startLoop();
              }, 150);
              return;
            }
            if (totalDuration > 0 && lastSyncedValRef.current !== totalDuration) {
              updateCursor(totalDuration, true);
            }
            return;
          }

          const lag = totalDuration - prev;
          const rate = hasMoreLaps
            ? Math.min(16, playbackSpeed + Math.max(0, lag - 3) * 0.75)
            : playbackSpeed;

          const next = Math.min(targetCeiling, prev + deltaSec * rate);
          updateCursor(next, !streamGrowing && next >= totalDuration - 0.005);

          if (hasMoreLaps && next >= totalDuration - 0.05) {
            onLiveLapFinishedRef.current?.();
            return;
          }
        } else {
          // Replay mode: laju konstan sesuai pilihan user hingga totalDuration
          if (totalDuration - prev <= 0.005) {
            setIsPlaying(false);
            updateCursor(totalDuration, true);
            return;
          }
          const next = Math.min(totalDuration, prev + deltaSec * playbackSpeed);
          updateCursor(next, next >= totalDuration - 0.005);
          if (next >= totalDuration - 0.005) {
            setIsPlaying(false);
            return;
          }
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    };

    startLoop();
    return clearTimers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewMode,
    isPlaying,
    isStreaming,
    totalDuration,
    playbackSpeed,
    hasMoreLaps,
    year,
    grandPrix,
    session,
    selectedLap,
  ]);

  // Hitung posisi proyeksi semua pembalap pada cursorTime saat ini
  const driverPositions = useMemo(() => {
    if (!layout || !driverCodes?.length) return [];

    const items = [];
    for (const drv of driverCodes) {
      const state = interpolateDriverAtTime(
        traces[drv],
        cursorTime,
        selectedLap != null
      );

      if (!state) continue;
      const projected = layout.project(state.x, state.y);
      items.push({
        driver: drv,
        team: driverTeams?.[drv] || "",
        style: markerStyles[drv] || { color: "#9CA3AF", isTeammateColor: false },
        svgX: projected.x,
        svgY: projected.y,
        ...state,
      });
    }

    // Hindari label bertumpuk jika dua pembalap berdekatan di trek
    const placedLabels = [];
    return items.map((item) => {
      let labelOffsetY = -16;
      for (const prev of placedLabels) {
        const nearX = Math.abs(item.svgX - prev.x) < 48;
        const nearY = Math.abs(item.svgY + labelOffsetY - prev.y) < 18;
        if (nearX && nearY) {
          labelOffsetY = labelOffsetY < 0 ? 22 : -16;
        }
      }
      placedLabels.push({ x: item.svgX, y: item.svgY + labelOffsetY });
      return { ...item, labelOffsetY };
    });
  }, [
    layout,
    driverCodes,
    driverTeams,
    markerStyles,
    traces,
    cursorTime,
    selectedLap,
  ]);

  if (!layout) return null;

  const handleTogglePlay = () => {
    if (totalDuration <= 0) return;
    if (viewMode === "live") {
      setViewMode("replay");
      if (cursorTime >= totalDuration - 0.05) {
        updateCursor(0, true);
      }
      setIsPlaying(true);
      return;
    }
    if (!isPlaying && cursorTime >= totalDuration - 0.05) {
      updateCursor(0, true);
    }
    setIsPlaying((prev) => !prev);
  };

  const handleScrub = (e) => {
    const val = Number(e.target.value);
    setIsPlaying(false);
    setViewMode("replay");
    updateCursor(val, true);
  };

  const handleSwitchLive = () => {
    setIsPlaying(false);
    setViewMode("live");
    if (!isStreaming) {
      updateCursor(totalDuration, true);
    } else {
      updateCursor(cursorTimeRef.current, true);
    }
  };

  const handleJumpEnd = () => {
    setIsPlaying(false);
    setViewMode("replay");
    updateCursor(totalDuration, true);
  };

  const currentSliderValue = Math.min(cursorTime, totalDuration);
  const isAtEnd = totalDuration > 0 && currentSliderValue >= totalDuration - 0.05;

  return (
    <div className="chart-card track-map-card">
      <div className="track-map-header">
        <div className="track-map-title">
          <h3>
            Circuit Map & Driver Tracker
          </h3>
          <span className="track-meta-badge">
            {grandPrix ? `${year} ${grandPrix}` : "Circuit"} ·{" "}
            {selectedLap != null ? `Lap ${selectedLap}` : "Semua Lap"}
            {!layout.isClosedLoop ? " (Memuat trek...)" : ""}
          </span>
        </div>

        <div className="track-map-controls">
          <button
            type="button"
            className={`track-btn ${viewMode === "live" ? "active-live" : ""}`}
            onClick={handleSwitchLive}
            title="Ikuti data masuk dengan buffer halus berkecepatan konstan"
          >
            <span
              className={`track-live-dot ${viewMode === "live" && isStreaming ? "pulsing" : ""
                }`}
            />
            {isStreaming ? "Smooth Live" : "Terakhir"}
          </button>

          {totalDuration > 0 && (
            <>
              <button
                type="button"
                className={`track-btn ${viewMode === "replay" && isPlaying ? "active-play" : ""}`}
                onClick={handleTogglePlay}
              >
                {viewMode === "replay" && isPlaying ? "⏸ Pause" : "▶ Replay"}
              </button>

              {!isAtEnd && (
                <button
                  type="button"
                  className="track-btn"
                  onClick={handleJumpEnd}
                  title="Lompat ke akhir data yang sudah termuat"
                >
                  ⏭ Akhir
                </button>
              )}

              <select
                className="track-speed-select"
                value={playbackSpeed}
                onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                aria-label="Kecepatan Pemutaran"
              >
                {SPEED_OPTIONS.map((spd) => (
                  <option key={spd} value={spd}>
                    {spd}x
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>

      <div className="track-map-body">
        {/* ── SVG Circuit Canvas ── */}
        <div className="track-canvas-wrap">
          <svg
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="track-svg"
            role="img"
            aria-label={`Peta Sirkuit ${grandPrix || ""}`}
          >
            <defs>
              <filter id="driver-glow" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Lapisan luar aspal lintasan */}
            <path
              d={layout.pathD}
              fill="none"
              stroke="#24293d"
              strokeWidth="16"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Garis tengah lintasan */}
            <path
              d={layout.pathD}
              fill="none"
              stroke="#4b5563"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Garis Start / Finish */}
            {layout.startFinishLine && (
              <g>
                <line
                  x1={layout.startFinishLine.x1}
                  y1={layout.startFinishLine.y1}
                  x2={layout.startFinishLine.x2}
                  y2={layout.startFinishLine.y2}
                  stroke="#f8fafc"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <circle
                  cx={layout.startFinishLine.cx}
                  cy={layout.startFinishLine.cy}
                  r="3.5"
                  fill="#ef4444"
                />
                <text
                  x={layout.startFinishLine.labelX}
                  y={layout.startFinishLine.labelY}
                  fill="#9ca3af"
                  fontSize="10"
                  fontWeight="700"
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  S/F
                </text>
              </g>
            )}

            {/* Marker Pembalap */}
            {driverPositions.map((pos) => {
              const isHovered = hoveredDriver === pos.driver;
              const { color, isTeammateColor } = pos.style;

              return (
                <g
                  key={pos.driver}
                  transform={`translate(${pos.svgX.toFixed(1)}, ${pos.svgY.toFixed(1)})`}
                  onMouseEnter={() => setHoveredDriver(pos.driver)}
                  onMouseLeave={() => setHoveredDriver(null)}
                  style={{ cursor: "pointer" }}
                >
                  {/* Halo warna pembalap */}
                  <circle
                    r={isHovered ? 16 : 13}
                    fill={color}
                    fillOpacity={isHovered ? 0.35 : 0.2}
                  />

                  {/* Cincin luar pembeda jika rekan satu tim */}
                  {isTeammateColor && (
                    <circle
                      r={10.5}
                      fill="none"
                      stroke="#f8fafc"
                      strokeWidth="1.5"
                      strokeDasharray="3 2"
                    />
                  )}

                  {/* Titik utama pembalap */}
                  <circle
                    r={isHovered ? 9 : 7.5}
                    fill={color}
                    stroke="#0f1117"
                    strokeWidth="2"
                    filter="url(#driver-glow)"
                  />

                  {/* Titik dalam putih untuk rekan setim */}
                  {isTeammateColor && <circle r={2.5} fill="#0f1117" />}

                  {/* Label kode 3 huruf pembalap */}
                  <g transform={`translate(0, ${pos.labelOffsetY})`}>
                    <rect
                      x="-20"
                      y="-9"
                      width="40"
                      height="18"
                      rx="4"
                      fill="#0f1117"
                      fillOpacity="0.88"
                      stroke={color}
                      strokeWidth="1"
                    />
                    <text
                      x="0"
                      y="0.5"
                      fill="#f9fafb"
                      fontSize="10"
                      fontWeight="700"
                      textAnchor="middle"
                      dominantBaseline="central"
                    >
                      {pos.driver}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>

          {/* Timeline Scrubber */}
          {totalDuration > 0 && (
            <div className="track-scrubber">
              <span className="track-time-label">
                {formatDuration(currentSliderValue)}
              </span>
              <input
                type="range"
                min={0}
                max={totalDuration}
                step={0.1}
                value={currentSliderValue}
                onChange={handleScrub}
                aria-label="Timeline posisi pembalap"
              />
              <span className="track-time-label">
                {formatDuration(totalDuration)}
              </span>
            </div>
          )}
        </div>

        {/* ── Panel Status Pembalap di Sirkuit ── */}
        <div className="track-driver-panel">
          <div className="track-panel-heading">
            Posisi & Telemetri ({driverPositions.length})
          </div>
          {driverCodes?.map((drv) => {
            const pos = driverPositions.find((p) => p.driver === drv);
            const style = markerStyles[drv] || { color: "#9CA3AF" };
            const compoundColor =
              COMPOUND_COLORS[pos?.compound] || "#9CA3AF";
            const isHovered = hoveredDriver === drv;

            return (
              <div
                key={drv}
                className={`track-driver-row ${isHovered ? "hovered" : ""}`}
                onMouseEnter={() => setHoveredDriver(drv)}
                onMouseLeave={() => setHoveredDriver(null)}
              >
                <div className="track-driver-row-top">
                  <div className="track-driver-id">
                    <span
                      className="track-driver-dot"
                      style={{
                        background: style.color,
                        boxShadow: style.isTeammateColor
                          ? "0 0 0 2px #0f1117, 0 0 0 3.5px #f8fafc"
                          : "none",
                      }}
                    />
                    <span className="track-driver-code">{drv}</span>
                    {pos?.lapNumber != null && (
                      <span className="track-driver-lap">
                        L{pos.lapNumber}
                      </span>
                    )}
                  </div>

                  {pos?.compound && pos.compound !== "UNKNOWN" && (
                    <span
                      className="track-compound-badge"
                      style={{
                        color: compoundColor,
                        borderColor: compoundColor,
                      }}
                    >
                      {pos.compound.slice(0, 1)}
                    </span>
                  )}
                </div>

                {pos ? (
                  <div className="track-driver-metrics">
                    <span>
                      <strong>{Math.round(pos.speed)}</strong> km/h
                    </span>
                    <span>THR {Math.round(pos.throttle)}%</span>
                    <span>G{pos.gear}</span>
                    <span>{Math.round(pos.distance)}m</span>
                    {pos.brake && (
                      <span className="track-brake-tag">BRAKE</span>
                    )}
                  </div>
                ) : (
                  <div className="track-driver-empty">
                    Belum ada koordinat di lap ini
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
