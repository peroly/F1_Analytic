const BASE = "/api/v1";

/**
 * GET /api/v1/f1/schedule?year=YYYY
 * Mengambil daftar Grand Prix pada tahun tertentu.
 */
export async function fetchSchedule(year) {
  const res = await fetch(`${BASE}/f1/schedule?year=${year}`);
  if (!res.ok) throw new Error(`Gagal memuat jadwal ${year}`);
  return res.json();
}

/**
 * GET /api/v1/f1/drivers?year=YYYY&grand_prix=GP&session=S
 * Mengambil daftar pembalap pada GP & sesi tertentu.
 */
export async function fetchDrivers(year, grandPrix, session) {
  const params = new URLSearchParams({
    year,
    grand_prix: grandPrix,
    session,
  });
  const res = await fetch(`${BASE}/f1/drivers?${params}`);
  if (!res.ok) throw new Error("Gagal memuat daftar pembalap");
  return res.json();
}

/**
 * GET /api/v1/telemetry/latest  (dengan query params filter)
 * Mengambil data telemetri terbaru dari MongoDB.
 */
export async function fetchTelemetry({
  year,
  grandPrix,
  session,
  drivers,
  lapNumber,
  maxLap,
  sinceTs,
  limit = 10000,
  signal,
}) {
  const params = new URLSearchParams();
  if (year) params.set("year", year);
  if (grandPrix) params.set("grand_prix", grandPrix);
  if (session) params.set("session", session);
  if (drivers?.length) params.set("drivers", drivers.join(","));
  if (lapNumber != null) params.set("lap_number", lapNumber);
  if (maxLap != null) params.set("max_lap", maxLap);
  if (sinceTs) params.set("since_ts", sinceTs);
  params.set("limit", limit);

  const res = await fetch(`${BASE}/telemetry/latest?${params}`, { signal });
  if (!res.ok) throw new Error("Gagal memuat data telemetri");
  return res.json();
}

/**
 * POST /api/v1/stream/control
 * Mengirim filter streaming ke producer via Kafka.
 */
export async function applyStreamFilter({
  year,
  grandPrix,
  session,
  drivers,
  maxLaps,
}) {
  const body = {
    filtered_year: Number(year),
    grand_prix: grandPrix,
    session,
    drivers: drivers?.length ? drivers : null,
    max_laps: maxLaps ? Number(maxLaps) : 5,
  };

  const res = await fetch(`${BASE}/stream/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(errBody?.detail || "Gagal mengirim perintah streaming");
  }
  return res.json();
}

function buildLapParams({ year, grandPrix, session, drivers, excludePit }) {
  const params = new URLSearchParams({
    year: String(year),
    grand_prix: grandPrix,
    session: session || "R",
  });
  if (drivers?.length) params.set("drivers", drivers.join(","));
  if (excludePit != null) params.set("exclude_pit", String(excludePit));
  return params;
}

export async function fetchLapPace({ year, grandPrix, session, drivers, excludePit = true, signal }) {
  const params = buildLapParams({ year, grandPrix, session, drivers, excludePit });
  const res = await fetch(`${BASE}/laps/pace?${params}`, { signal });
  if (!res.ok) throw new Error("Gagal memuat tren pace");
  return res.json();
}

export async function fetchLapSectors({ year, grandPrix, session, drivers, signal }) {
  const params = buildLapParams({ year, grandPrix, session, drivers });
  const res = await fetch(`${BASE}/laps/sectors?${params}`, { signal });
  if (!res.ok) throw new Error("Gagal memuat analisis sektor");
  return res.json();
}

export async function fetchFastestLaps({ year, grandPrix, session, drivers, signal }) {
  const params = buildLapParams({ year, grandPrix, session, drivers });
  const res = await fetch(`${BASE}/laps/fastest?${params}`, { signal });
  if (!res.ok) throw new Error("Gagal memuat fastest lap");
  return res.json();
}
