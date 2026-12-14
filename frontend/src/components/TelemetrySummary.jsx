import { useEffect, useState } from "react";
import { getDriverColor } from "../constants/teamColors";

export default function TelemetrySummary({
  year,
  grandPrix,
  session,
  drivers,
  driverTeams,
  lapNumber,
  refreshTrigger,
}) {
  const [summary, setSummary] = useState([]);

  useEffect(() => {
    if (!year || !grandPrix || !session || !drivers?.length) {
      setSummary([]);
      return;
    }

    const controller = new AbortController();
    const fetchSummary = async () => {
      try {
        const params = new URLSearchParams({
          year: String(year),
          grand_prix: grandPrix,
          session,
          drivers: drivers.join(","),
        });
        if (lapNumber != null) {
          params.append("lap_number", String(lapNumber));
        }

        const res = await fetch(`/api/v1/telemetry/summary?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = await res.json();
        setSummary(json.summary || []);
      } catch (err) {
        if (err.name !== "AbortError") {
          console.error("Gagal memuat summary telemetri:", err);
        }
      }
    };

    fetchSummary();
    return () => controller.abort();
  }, [year, grandPrix, session, drivers, lapNumber, refreshTrigger]);

  if (!drivers?.length || summary.length === 0) {
    return null;
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
        gap: "16px",
        marginBottom: "20px",
      }}
    >
      {summary.map((item) => {
        const teamName = driverTeams?.[item.driver_code];
        const accentColor = getDriverColor(item.driver_code, teamName);

        return (
          <div
            key={item.driver_code}
            style={{
              background: "var(--bg-card, #161b22)",
              border: "1px solid var(--border-color, #30363d)",
              borderLeft: `4px solid ${accentColor}`,
              borderRadius: "12px",
              padding: "16px 20px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "12px",
              }}
            >
              <div>
                <span style={{ fontSize: "18px", fontWeight: 700, color: accentColor }}>
                  {item.driver_code}
                </span>
                {teamName && (
                  <span
                    style={{
                      marginLeft: "8px",
                      fontSize: "12px",
                      color: "var(--text-muted, #8b949e)",
                    }}
                  >
                    {teamName}
                  </span>
                )}
              </div>
              <span
                style={{
                  fontSize: "11px",
                  padding: "2px 8px",
                  borderRadius: "999px",
                  background: "rgba(255,255,255,0.06)",
                  color: "var(--text-muted, #8b949e)",
                }}
              >
                {lapNumber ? `Lap ${lapNumber}` : "Semua Lap"} • {item.sample_count} pts
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(5, 1fr)",
                gap: "10px",
              }}
            >
              <div>
                <div style={{ fontSize: "11px", color: "var(--text-muted, #8b949e)" }}>
                  Top Speed
                </div>
                <div style={{ fontSize: "15px", fontWeight: 600 }}>
                  {item.max_speed} <small style={{ fontWeight: 400 }}>km/h</small>
                </div>
              </div>
              <div>
                <div style={{ fontSize: "11px", color: "var(--text-muted, #8b949e)" }}>
                  Avg Speed
                </div>
                <div style={{ fontSize: "15px", fontWeight: 600 }}>
                  {item.avg_speed} <small style={{ fontWeight: 400 }}>km/h</small>
                </div>
              </div>
              <div>
                <div style={{ fontSize: "11px", color: "var(--text-muted, #8b949e)" }}>
                  Avg Throttle
                </div>
                <div style={{ fontSize: "15px", fontWeight: 600, color: "#22C55E" }}>
                  {item.avg_throttle}%
                </div>
              </div>
              <div>
                <div style={{ fontSize: "11px", color: "var(--text-muted, #8b949e)" }}>
                  Braking
                </div>
                <div style={{ fontSize: "15px", fontWeight: 600, color: "#EF4444" }}>
                  {item.braking_ratio}%
                </div>
              </div>
              <div>
                <div style={{ fontSize: "11px", color: "var(--text-muted, #8b949e)" }}>
                  Max RPM
                </div>
                <div style={{ fontSize: "15px", fontWeight: 600, color: "#F59E0B" }}>
                  {Number(item.max_rpm).toLocaleString("id-ID")}
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}