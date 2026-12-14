import { useState, useEffect, useRef, useCallback, useMemo } from "react";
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
import {
  buildCircuitLayout,
  buildDriverTraces,
  sliceChartBinsForTime,
  sliceTelemetryForTime,
} from "../utils/trackMapProcessor";
import TelemetrySummary from "./TelemetrySummary";
import TrackMap from "./TrackMap";
import LapAnalytics from "./LapAnalytics";

const POLL_INTERVAL = 250; // 0.25 detik agar batch masuk lebih kecil dan teratur

function makePointKey(point) {
  return `${point.metadata?.driver_code ?? ""}|${point.lap_number ?? ""}|${point.session_time_sec ?? ""}|${point.distance ?? ""}`;
}

export default function Dashboard() {
  // ── State ──
  const [rawData, setRawData] = useState([]);
  const [activeFilter, setActiveFilter] = useState(null);
  const [selectedDrivers, setSelectedDrivers] = useState([]);
  const [availableLaps, setAvailableLaps] = useState([]);
  const [selectedLap, setSelectedLap] = useState(null);
  const [lapSelection, setLapSelection] = useState(null);
  const [isManualLap, setIsManualLap] = useState(false);
  const [isFastestCompare, setIsFastestCompare] = useState(false);
  const [driverTeams, setDriverTeams] = useState({});
  const [chartTime, setChartTime] = useState(null);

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

    if (!isManualLap && !isFastestCompare && laps.length > 0) {
      const nextLap =
        selectedLap == null || !laps.includes(selectedLap)
          ? laps[laps.length - 1]
          : selectedLap;
      if (nextLap !== selectedLap) setSelectedLap(nextLap);
      setLapSelection(nextLap);
    }
  }, [rawData, isManualLap, isFastestCompare, selectedLap]);

  // ── Layout sirkuit, trace posisi, & pemotongan data grafik selaras dengan playhead ──
  const layout = useMemo(
    () => buildCircuitLayout(rawData, lapSelection),
    [rawData, lapSelection]
  );

  const tracesData = useMemo(
    () => buildDriverTraces(rawData, selectedDrivers, lapSelection),
    [rawData, selectedDrivers, lapSelection]
  );

  const fullChartData = useMemo(() => {
    if (rawData.length === 0 || selectedDrivers.length === 0) {
      return [];
    }
    return mergeByDistance(rawData, selectedDrivers, lapSelection);
  }, [rawData, selectedDrivers, lapSelection]);

  const maxTrackDistance = useMemo(() => {
    const rawMax = rawData.reduce(
      (mx, pt) => Math.max(mx, pt.distance ?? 0),
      0
    );
    const refMax = Math.max(rawMax, layout?.trackLength ?? 0);
    if (layout?.isClosedLoop && refMax > 0) {
      return Math.ceil(refMax / 50) * 50;
    }
    return Math.max(2000, Math.ceil(refMax / 1000) * 1000);
  }, [rawData, layout]);

  const chartData = useMemo(() => {
    if (fullChartData.length === 0) return [];
    if (chartTime == null || tracesData.totalDuration <= 0) {
      return fullChartData;
    }

    if (lapSelection != null) {
      return sliceChartBinsForTime(
        fullChartData,
        selectedDrivers,
        tracesData.traces,
        chartTime,
        true
      );
    }

    const sliced = sliceTelemetryForTime(
      rawData,
      selectedDrivers,
      lapSelection,
      tracesData.traces,
      tracesData.baseTimes,
      chartTime
    );
    return mergeByDistance(sliced, selectedDrivers, null);
  }, [fullChartData, rawData, selectedDrivers, lapSelection, chartTime, tracesData]);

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
    setLapSelection(null);
    setIsManualLap(false);
    setIsFastestCompare(false);
    setRawData([]);
    setAvailableLaps([]);
    setDriverTeams({});
    setChartTime(null);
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
    setIsFastestCompare(false);
    setIsManualLap(true);
    if (lap !== selectedLap) {
      setChartTime(null);
      setSelectedLap(lap);
    }
    setLapSelection(lap);
  };

  const handleFollowLiveLap = () => {
    setIsFastestCompare(false);
    setIsManualLap(false);
    if (availableLaps.length > 0) {
      const latestLap = availableLaps[availableLaps.length - 1];
      if (latestLap !== selectedLap) {
        setChartTime(null);
        setSelectedLap(latestLap);
      }
      setLapSelection(latestLap);
    }
  };

  const handleJumpToLap = useCallback((lap) => {
    if (lap == null) return;
    setIsFastestCompare(false);
    setIsManualLap(true);
    setChartTime(null);
    setSelectedLap(lap);
    setLapSelection(lap);
  }, []);

  const handleToggleFastestCompare = useCallback(
    (lapMap) => {
      if (!lapMap || Object.keys(lapMap).length < 2) return;

      setIsFastestCompare((currentlyComparing) => {
        const nextComparing = !currentlyComparing;
        setChartTime(null);
        setIsManualLap(nextComparing);

        if (nextComparing) {
          setSelectedLap(null);
          setLapSelection(lapMap);
        } else {
          const latestLap = availableLaps[availableLaps.length - 1] ?? null;
          setSelectedLap(latestLap);
          setLapSelection(latestLap);
          setIsManualLap(false);
        }

        return nextComparing;
      });
    },
    [availableLaps]
  );

  const handleTimeSync = useCallback((nextTime) => {
    setChartTime(nextTime);
  }, []);

  const handleLiveLapFinished = useCallback(() => {
    if (isManualLap || availableLaps.length === 0) return;
    setSelectedLap((prevLap) => {
      if (prevLap == null) return availableLaps[availableLaps.length - 1];
      const idx = availableLaps.indexOf(prevLap);
      if (idx >= 0 && idx + 1 < availableLaps.length) {
        return availableLaps[idx + 1];
      }
      return availableLaps[availableLaps.length - 1];
    });
    setLapSelection((prevLap) => {
      if (prevLap == null) return availableLaps[availableLaps.length - 1];
      const idx = availableLaps.indexOf(prevLap);
      if (idx >= 0 && idx + 1 < availableLaps.length) {
        return availableLaps[idx + 1];
      }
      return availableLaps[availableLaps.length - 1];
    });
  }, [isManualLap, availableLaps]);

  const latestAvailableLap =
    availableLaps.length > 0 ? availableLaps[availableLaps.length - 1] : null;
  const hasMoreLaps =
    !isManualLap &&
    !isFastestCompare &&
    selectedLap != null &&
    latestAvailableLap != null &&
    selectedLap < latestAvailableLap;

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
          {isFastestCompare && <span>Fastest Lap Compare</span>}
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
        isFastestCompare={isFastestCompare}
        isPaused={isPaused}
        onTogglePause={handleTogglePause}
        isStreaming={isStreaming}
        isLoading={isLoading}
      />

      {/* ── Main Chart Area ── */}
      <main className="main-content">
        {activeFilter && (
          <LapAnalytics
            year={activeFilter.year}
            grandPrix={activeFilter.grandPrix}
            session={activeFilter.session}
            drivers={selectedDrivers}
            driverTeams={driverTeams}
            refreshTrigger={dataCount}
            rawData={rawData}
            isFastestCompare={isFastestCompare}
            onJumpToLap={handleJumpToLap}
            onToggleFastestCompare={handleToggleFastestCompare}
          />
        )}
        {fullChartData.length > 0 ? (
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
              layout={layout}
              tracesData={tracesData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              selectedLap={lapSelection}
              year={activeFilter?.year}
              grandPrix={activeFilter?.grandPrix}
              session={activeFilter?.session}
              isStreaming={isStreaming && !isPaused}
              hasMoreLaps={hasMoreLaps}
              onTimeSync={handleTimeSync}
              onLiveLapFinished={handleLiveLapFinished}
            />
            <SpeedChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              maxDistance={maxTrackDistance}
            />
            <ThrottleChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              maxDistance={maxTrackDistance}
            />
            <BrakeChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              maxDistance={maxTrackDistance}
            />
            <GearChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              maxDistance={maxTrackDistance}
            />
            <RPMChart
              data={chartData}
              driverCodes={selectedDrivers}
              driverTeams={driverTeams}
              maxDistance={maxTrackDistance}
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
