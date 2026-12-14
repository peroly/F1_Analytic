import { useState, useEffect, useRef, useCallback } from "react";
import FilterPanel from "./FilterPanel";
import {
  SpeedChart,
  ThrottleChart,
  BrakeChart,
  GearChart,
  RPMChart,
} from "./TelemetryChart";
import { fetchTelemetry, applyStreamFilter } from "../api/f1Api";
import {
  mergeByDistance,
  extractAvailableLaps,
  extractDriverTeams,
} from "../utils/dataProcessor";
import TelemetrySummary from "./TelemetrySummary";
import TrackMap from "./TrackMap";

const POLL_INTERVAL = 500; // 0.5 detik untuk update live yang responsif

function makePointKey(point) {
  return `${point.metadata?.driver_code ?? ""}|${point.lap_number ?? ""}|${point.session_time_sec ?? ""}|${point.distance ?? ""}`;
}

export default function Dashboard() {
  // ── State ──
  const [rawData, setRawData] = useState([]);
  const [chartData, setChartData] = useState([]);
  const [activeFilter, setActiveFilter] = useState(null);
  const [selectedDrivers, setSelectedDrivers] = useState([]);
  const [availableLaps, setAvailableLaps] = useState([]);
  const [selectedLap, setSelectedLap] = useState(null);
  const [isManualLap, setIsManualLap] = useState(false);
  const [driverTeams, setDriverTeams] = useState({});

  const [isPaused, setIsPaused] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [dataCount, setDataCount] = useState(0);
  const [lastUpdate, setLastUpdate] = useState(null);
  const [toast, setToast] = useState(null);

  const pollRef = useRef(null);
  const sessionEpochRef = useRef(0);
  const lastTimestampRef = useRef(null);
  const seenKeysRef = useRef(new Set());
  const isPollingRef = useRef(false);
  const abortControllerRef = useRef(null);

  // ── Toast Helper ──
  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // ── Fetch Telemetry (Inkremental) ──
  const pollTelemetry = useCallback(async () => {
    if (!activeFilter || isPollingRef.current) return;

    const epoch = sessionEpochRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    isPollingRef.current = true;

    try {
      const isInitialFetch = lastTimestampRef.current == null;
      const result = await fetchTelemetry({
        year: activeFilter.year,
        grandPrix: activeFilter.grandPrix,
        session: activeFilter.session,
        drivers: selectedDrivers,
        lapNumber: null, // Ambil semua lap, filter di frontend
        maxLap: activeFilter.maxLaps,
        sinceTs: lastTimestampRef.current,
        limit: 50000,
        signal: controller.signal,
      });

      if (epoch !== sessionEpochRef.current) return;

      const incoming = result.data || [];
      if (incoming.length > 0) {
        const lastIncoming = incoming[incoming.length - 1];
        if (lastIncoming?.timestamp) {
          lastTimestampRef.current = lastIncoming.timestamp;
        }
      }

      if (isInitialFetch) {
        const nextSeen = new Set();
        const deduped = [];
        for (const pt of incoming) {
          const key = makePointKey(pt);
          if (!nextSeen.has(key)) {
            nextSeen.add(key);
            deduped.push(pt);
          }
        }
        seenKeysRef.current = nextSeen;
        setRawData(deduped);
      } else if (incoming.length > 0) {
        const freshPoints = [];
        for (const pt of incoming) {
          const key = makePointKey(pt);
          if (!seenKeysRef.current.has(key)) {
            seenKeysRef.current.add(key);
            freshPoints.push(pt);
          }
        }
        if (freshPoints.length > 0) {
          setRawData((prev) => [...prev, ...freshPoints]);
        }
      }

      setLastUpdate(new Date());
    } catch (err) {
      if (err.name !== "AbortError") {
        console.error("Poll error:", err);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      isPollingRef.current = false;
    }
  }, [activeFilter, selectedDrivers]);

  // ── Sinkronkan metadata lap, tim, dan auto-follow lap terbaru saat rawData berubah ──
  useEffect(() => {
    setDataCount(rawData.length);
    if (rawData.length === 0) {
      setAvailableLaps([]);
      setDriverTeams({});
      return;
    }

    const laps = extractAvailableLaps(rawData);
    setAvailableLaps(laps);
    setDriverTeams(extractDriverTeams(rawData));

    if (!isManualLap && laps.length > 0) {
      setSelectedLap(laps[laps.length - 1]);
    }
  }, [rawData, isManualLap]);

  // ── Re-process chart data saat rawData / selectedLap berubah ──
  useEffect(() => {
    if (rawData.length === 0 || selectedDrivers.length === 0) {
      setChartData([]);
      return;
    }
    const merged = mergeByDistance(rawData, selectedDrivers, selectedLap);
    setChartData(merged);
  }, [rawData, selectedDrivers, selectedLap]);

  // ── Polling interval ──
  useEffect(() => {
    if (isStreaming && !isPaused && activeFilter) {
      pollTelemetry(); // immediate first poll
      pollRef.current = setInterval(pollTelemetry, POLL_INTERVAL);
    }

    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      abortControllerRef.current?.abort();
    };
  }, [isStreaming, isPaused, pollTelemetry, activeFilter]);

  // ── Handlers ──
  const handleApply = async (filter) => {
    sessionEpochRef.current += 1;
    abortControllerRef.current?.abort();
    isPollingRef.current = false;
    lastTimestampRef.current = null;
    seenKeysRef.current = new Set();

    setIsLoading(true);
    setActiveFilter(filter);
    setSelectedDrivers(filter.drivers);
    setSelectedLap(null);
    setIsManualLap(false);
    setRawData([]);
    setChartData([]);
    setAvailableLaps([]);
    setDriverTeams({});
    setDataCount(0);
    setLastUpdate(null);
    setIsStreaming(false);
    setIsPaused(false);

    try {
      const result = await applyStreamFilter(filter);
      showToast(
        result.status === "cached"
          ? "Data sesi sudah tersimpan. Memuat dari MongoDB..."
          : "Permintaan diterima. Memulai streaming per lap..."
      );

      setIsStreaming(true);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleTogglePause = () => setIsPaused((p) => !p);

  const handleLapChange = (lap) => {
    setIsManualLap(true);
    setSelectedLap(lap);
  };

  const handleFollowLiveLap = () => {
    setIsManualLap(false);
    if (availableLaps.length > 0) {
      setSelectedLap(availableLaps[availableLaps.length - 1]);
    }
  };

  // ── Status indicator ──
  const statusClass = !isStreaming ? "idle" : isPaused ? "paused" : "live";
  const statusText = !isStreaming
    ? "Idle"
    : isPaused
      ? "Paused"
      : "Live";

  return (
    <div className="dashboard">
      {/* ── Header ── */}
      <header className="dashboard-header">
        <h1>F1 Telemetry Dashboard</h1>
        <div className="status-bar">
          <span>
            <span className={`status-dot ${statusClass}`} />
            {statusText}
          </span>
          {dataCount > 0 && <span>{dataCount} data points</span>}
          {selectedLap != null && (
            <span>
              Lap {selectedLap}
              {activeFilter?.maxLaps ? ` / ${activeFilter.maxLaps}` : ""}
            </span>
          )}
          {lastUpdate && (
            <span>
              Update: {lastUpdate.toLocaleTimeString("id-ID")}
            </span>
          )}
          {isLoading && <span className="loading-spinner" />}
        </div>
      </header>

      {/* ── Sidebar Filters ── */}
      <FilterPanel
        onApply={handleApply}
        availableLaps={availableLaps}
        selectedLap={selectedLap}
        isManualLap={isManualLap}
        onLapChange={handleLapChange}
        onFollowLiveLap={handleFollowLiveLap}
        isPaused={isPaused}
        onTogglePause={handleTogglePause}
        isStreaming={isStreaming}
        isLoading={isLoading}
      />

      {/* ── Main Chart Area ── */}
      <main className="main-content">
        {chartData.length > 0 ? (
          <>
            <TelemetrySummary
              year={activeFilter?.year}
              grandPrix={activeFilter?.grandPrix}
              session={activeFilter?.session}
              drivers={selectedDrivers}
              driverTeams={driverTeams}
              lapNumber={selectedLap}
              refreshTrigger={dataCount}
            />
            <TrackMap
              rawData={rawData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              selectedLap={selectedLap}
              year={activeFilter?.year}
              grandPrix={activeFilter?.grandPrix}
              session={activeFilter?.session}
              isStreaming={isStreaming && !isPaused}
            />
            <SpeedChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
            />
            <ThrottleChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
            />
            <BrakeChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
            />
            <GearChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
            />
            <RPMChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
            />
          </>
        ) : (
          <div className="empty-state">
            <h3>
              {isStreaming
                ? "Memuat Telemetri Sesi"
                : "Belum Ada Data Telemetri"}
            </h3>
            <p>
              {isStreaming
                ? "Pengambilan pertama dapat memerlukan beberapa menit. Pastikan producer dan consumer ETL berjalan."
                : (
                    <>
                      Pilih <strong>Tahun</strong>, <strong>Grand Prix</strong>,{" "}
                      <strong>Sesi</strong>, dan <strong>Pembalap</strong> di panel
                      filter sebelah kiri, lalu klik{" "}
                      <strong>Apply Filter</strong> untuk memulai streaming data.
                    </>
                  )}
            </p>
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Pastikan Docker (Kafka & MongoDB) dan Backend sudah berjalan.
            </p>
          </div>
        )}
      </main>

      {/* ── Toast Notification ── */}
      {toast && <div className={`toast ${toast.type}`}>{toast.message}</div>}
    </div>
  );
}
