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

const POLL_INTERVAL = 2000; // 2 detik

export default function Dashboard() {
  // ── State ──
  const [rawData, setRawData] = useState([]);
  const [chartData, setChartData] = useState([]);
  const [activeFilter, setActiveFilter] = useState(null);
  const [selectedDrivers, setSelectedDrivers] = useState([]);
  const [availableLaps, setAvailableLaps] = useState([]);
  const [selectedLap, setSelectedLap] = useState(null);
  const [driverTeams, setDriverTeams] = useState({});

  const [isPaused, setIsPaused] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [dataCount, setDataCount] = useState(0);
  const [lastUpdate, setLastUpdate] = useState(null);
  const [toast, setToast] = useState(null);

  const pollRef = useRef(null);

  // ── Toast Helper ──
  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // ── Fetch Telemetry ──
  const pollTelemetry = useCallback(async () => {
    if (!activeFilter) return;

    try {
      const result = await fetchTelemetry({
        year: activeFilter.year,
        grandPrix: activeFilter.grandPrix,
        session: activeFilter.session,
        drivers: selectedDrivers,
        lapNumber: null, // Ambil semua lap, filter di frontend
        maxLap: activeFilter.maxLaps,
        limit: 10000,
      });

      const data = result.data || [];
      setRawData(data);
      setDataCount(result.count || data.length);
      setLastUpdate(new Date());

      // Extract available laps & driver teams
      const laps = extractAvailableLaps(data);
      setAvailableLaps(laps);
      setDriverTeams(extractDriverTeams(data));

      // Auto-select lap terakhir jika belum dipilih
      if (selectedLap == null && laps.length > 0) {
        setSelectedLap(laps[laps.length - 1]);
      }
    } catch (err) {
      console.error("Poll error:", err);
    }
  }, [activeFilter, selectedDrivers, selectedLap]);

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
    };
  }, [isStreaming, isPaused, pollTelemetry, activeFilter]);

  // ── Handlers ──
  const handleApply = async (filter) => {
    setIsLoading(true);
    setActiveFilter(filter);
    setSelectedDrivers(filter.drivers);
    setSelectedLap(null);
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
          : "Permintaan diterima. FastF1 sedang memuat sesi yang dipilih..."
      );

      setIsStreaming(true);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleTogglePause = () => setIsPaused((p) => !p);

  const handleLapChange = (lap) => setSelectedLap(lap);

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
        <h1>🏎️ F1 Telemetry Dashboard</h1>
        <div className="status-bar">
          <span>
            <span className={`status-dot ${statusClass}`} />
            {statusText}
          </span>
          {dataCount > 0 && <span>{dataCount} data points</span>}
          {selectedLap && <span>Lap {selectedLap}</span>}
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
        onLapChange={handleLapChange}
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
            <div className="icon">📊</div>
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
