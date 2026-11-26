import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  AreaChart,
  Area,
} from "recharts";
import { getDriverColor, THROTTLE_COLOR, BRAKE_COLOR } from "../constants/teamColors";

/**
 * Custom tooltip untuk dark theme.
 */
function DarkTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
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
      <div style={{ color: "#9ca3af", marginBottom: 6 }}>
        Distance: {label}m
      </div>
      {payload.map((entry, i) => (
        <div
          key={i}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 2,
          }}
        >
          <div
            style={{
              width: 10,
              height: 3,
              borderRadius: 2,
              background: entry.color,
            }}
          />
          <span style={{ color: entry.color, fontWeight: 600 }}>
            {entry.name}:
          </span>
          <span>
            {typeof entry.value === "number" ? entry.value.toFixed(1) : "—"}
          </span>
        </div>
      ))}
    </div>
  );
}

const GRID_STYLE = { strokeDasharray: "3 3", stroke: "#2d3148" };
const AXIS_STYLE = { fill: "#9ca3af", fontSize: 12 };

/**
 * Grafik Speed vs Distance — chart utama head-to-head.
 */
export function SpeedChart({ data, driverCodes, driverTeams }) {
  if (!data?.length) return null;

  return (
    <div className="chart-card">
      <h3>
        <span className="chart-icon">🏎️</span> Speed vs Distance (km/h)
      </h3>
      <ChartLegend driverCodes={driverCodes} driverTeams={driverTeams} />
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
          <CartesianGrid {...GRID_STYLE} />
          <XAxis
            dataKey="distance"
            tick={AXIS_STYLE}
            tickFormatter={(v) => `${v}m`}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={AXIS_STYLE}
            domain={[0, "auto"]}
            tickFormatter={(v) => `${v}`}
          />
          <Tooltip content={<DarkTooltip />} />
          {driverCodes.map((drv) => (
            <Line
              key={drv}
              type="monotone"
              dataKey={`speed_${drv}`}
              name={drv}
              stroke={getDriverColor(drv, driverTeams?.[drv])}
              strokeWidth={2}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Grafik Throttle vs Distance.
 */
export function ThrottleChart({ data, driverCodes, driverTeams }) {
  if (!data?.length) return null;

  return (
    <div className="chart-card">
      <h3>
        <span className="chart-icon">⚡</span> Throttle vs Distance (%)
      </h3>
      <ChartLegend driverCodes={driverCodes} driverTeams={driverTeams} />
      <ResponsiveContainer width="100%" height={200}>
        <AreaChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
          <CartesianGrid {...GRID_STYLE} />
          <XAxis
            dataKey="distance"
            tick={AXIS_STYLE}
            tickFormatter={(v) => `${v}m`}
            interval="preserveStartEnd"
          />
          <YAxis tick={AXIS_STYLE} domain={[0, 100]} />
          <Tooltip content={<DarkTooltip />} />
          {driverCodes.map((drv) => (
            <Area
              key={drv}
              type="monotone"
              dataKey={`throttle_${drv}`}
              name={`${drv} Throttle`}
              stroke={getDriverColor(drv, driverTeams?.[drv])}
              fill={getDriverColor(drv, driverTeams?.[drv])}
              fillOpacity={0.15}
              strokeWidth={1.5}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Grafik Brake vs Distance — menampilkan zona pengereman.
 */
export function BrakeChart({ data, driverCodes, driverTeams }) {
  if (!data?.length) return null;

  return (
    <div className="chart-card">
      <h3>
        <span className="chart-icon">🛑</span> Brake Zone vs Distance
      </h3>
      <ChartLegend driverCodes={driverCodes} driverTeams={driverTeams} />
      <ResponsiveContainer width="100%" height={150}>
        <AreaChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
          <CartesianGrid {...GRID_STYLE} />
          <XAxis
            dataKey="distance"
            tick={AXIS_STYLE}
            tickFormatter={(v) => `${v}m`}
            interval="preserveStartEnd"
          />
          <YAxis tick={AXIS_STYLE} domain={[0, 100]} ticks={[0, 100]} />
          <Tooltip content={<DarkTooltip />} />
          {driverCodes.map((drv, idx) => (
            <Area
              key={drv}
              type="stepAfter"
              dataKey={`brake_${drv}`}
              name={`${drv} Brake`}
              stroke={idx === 0 ? BRAKE_COLOR : "#FF6B6B"}
              fill={idx === 0 ? BRAKE_COLOR : "#FF6B6B"}
              fillOpacity={0.2 + idx * 0.1}
              strokeWidth={1.5}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Grafik Gear vs Distance — step chart.
 */
export function GearChart({ data, driverCodes, driverTeams }) {
  if (!data?.length) return null;

  return (
    <div className="chart-card">
      <h3>
        <span className="chart-icon">⚙️</span> Gear vs Distance
      </h3>
      <ChartLegend driverCodes={driverCodes} driverTeams={driverTeams} />
      <ResponsiveContainer width="100%" height={180}>
        <LineChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
          <CartesianGrid {...GRID_STYLE} />
          <XAxis
            dataKey="distance"
            tick={AXIS_STYLE}
            tickFormatter={(v) => `${v}m`}
            interval="preserveStartEnd"
          />
          <YAxis tick={AXIS_STYLE} domain={[0, 8]} ticks={[1, 2, 3, 4, 5, 6, 7, 8]} />
          <Tooltip content={<DarkTooltip />} />
          {driverCodes.map((drv) => (
            <Line
              key={drv}
              type="stepAfter"
              dataKey={`gear_${drv}`}
              name={`${drv} Gear`}
              stroke={getDriverColor(drv, driverTeams?.[drv])}
              strokeWidth={2}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Grafik RPM vs Distance.
 */
export function RPMChart({ data, driverCodes, driverTeams }) {
  if (!data?.length) return null;

  return (
    <div className="chart-card">
      <h3>
        <span className="chart-icon">🔄</span> RPM vs Distance
      </h3>
      <ChartLegend driverCodes={driverCodes} driverTeams={driverTeams} />
      <ResponsiveContainer width="100%" height={200}>
        <LineChart data={data} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
          <CartesianGrid {...GRID_STYLE} />
          <XAxis
            dataKey="distance"
            tick={AXIS_STYLE}
            tickFormatter={(v) => `${v}m`}
            interval="preserveStartEnd"
          />
          <YAxis tick={AXIS_STYLE} domain={[0, "auto"]} />
          <Tooltip content={<DarkTooltip />} />
          {driverCodes.map((drv) => (
            <Line
              key={drv}
              type="monotone"
              dataKey={`rpm_${drv}`}
              name={`${drv} RPM`}
              stroke={getDriverColor(drv, driverTeams?.[drv])}
              strokeWidth={1.5}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Legend kustom menampilkan warna tim pembalap.
 */
function ChartLegend({ driverCodes, driverTeams }) {
  return (
    <div className="chart-legend">
      {driverCodes.map((drv) => (
        <div key={drv} className="legend-item">
          <div
            className="legend-color"
            style={{
              background: getDriverColor(drv, driverTeams?.[drv]),
            }}
          />
          {drv}
        </div>
      ))}
    </div>
  );
}
