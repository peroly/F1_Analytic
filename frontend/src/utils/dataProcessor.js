/**
 * Memproses data telemetri mentah dari API menjadi format yang siap
 * digunakan oleh Recharts — di-merge berdasarkan distance bin agar
 * dua pembalap bisa dibandingkan head-to-head secara presisi.
 */

const BIN_SIZE = 15; // meter per bin

export function matchesLapSelection(driverCode, lapNumber, lapSelection) {
  if (lapSelection == null) return true;
  if (typeof lapSelection === "object") {
    return lapNumber === lapSelection[driverCode];
  }
  return lapNumber === lapSelection;
}

/**
 * Menggabungkan data telemetri beberapa pembalap pada lap tertentu (atau map lap per pembalap),
 * di-bin berdasarkan distance agar posisi tikungan bertumpuk presisi.
 *
 * @param {Array} rawData          - Array dokumen telemetri dari API
 * @param {Array} driverCodes      - Kode pembalap yang dipilih, e.g. ["VER","LEC"]
 * @param {number|Object|null} lap - Nomor lap, map { VER: 12, LEC: 14 }, atau null
 * @returns {Array} Data yang sudah di-merge per distance bin
 */
export function mergeByDistance(rawData, driverCodes, lap = null) {
  // 1. Filter berdasarkan pembalap & lap
  const filtered = rawData.filter((d) => {
    const drv = d.metadata?.driver_code;
    const matchDriver = driverCodes.includes(drv);
    const matchLap = matchesLapSelection(drv, d.lap_number, lap);
    return matchDriver && matchLap;
  });

  if (filtered.length === 0) return [];

  // 2. Bin berdasarkan distance
  const bins = {};

  for (const point of filtered) {
    const driver = point.metadata.driver_code;
    const dist = point.distance ?? 0;
    const binKey = Math.round(dist / BIN_SIZE) * BIN_SIZE;

    if (!bins[binKey]) {
      bins[binKey] = { distance: binKey };
    }

    bins[binKey][`speed_${driver}`] = point.speed;
    bins[binKey][`throttle_${driver}`] = point.throttle;
    bins[binKey][`brake_${driver}`] = point.brake ? 100 : 0;
    bins[binKey][`gear_${driver}`] = point.gear;
    bins[binKey][`rpm_${driver}`] = point.rpm;
    bins[binKey][`drs_${driver}`] = point.drs;
  }

  // 3. Sort by distance
  return Object.values(bins).sort((a, b) => a.distance - b.distance);
}

/**
 * Mengekstrak daftar nomor lap unik dari data telemetri.
 */
export function extractAvailableLaps(rawData) {
  const laps = new Set();
  for (const d of rawData) {
    if (d.lap_number != null && d.lap_number > 0) {
      laps.add(d.lap_number);
    }
  }
  return [...laps].sort((a, b) => a - b);
}

/**
 * Mengekstrak mapping driver_code → team dari data telemetri.
 */
export function extractDriverTeams(rawData) {
  const map = {};
  for (const d of rawData) {
    if (d.metadata?.driver_code && d.metadata?.team) {
      map[d.metadata.driver_code] = d.metadata.team;
    }
  }
  return map;
}

/**
 * Fallback estimasi fastest lap per pembalap dari rawData telemetri
 * jika data di koleksi lap_times belum tersedia.
 */
export function computeFallbackFastestLaps(rawData, driverCodes) {
  if (!rawData?.length || !driverCodes?.length) {
    return { overall: null, byDriver: {} };
  }

  let globalMaxDist = 0;
  const groups = new Map();

  for (const pt of rawData) {
    const drv = pt.metadata?.driver_code;
    const lap = pt.lap_number;
    const sec = pt.session_time_sec;
    if (!drv || !driverCodes.includes(drv) || !lap || lap <= 0 || !sec || sec <= 0) {
      continue;
    }
    const dist = pt.distance ?? 0;
    if (dist > globalMaxDist) globalMaxDist = dist;

    const key = `${drv}|${lap}`;
    if (!groups.has(key)) {
      groups.set(key, {
        driver_code: drv,
        lap_number: lap,
        minSec: sec,
        maxSec: sec,
        minDist: dist,
        maxDist: dist,
        compound: pt.compound ?? "UNKNOWN",
        count: 1,
      });
    } else {
      const g = groups.get(key);
      if (sec < g.minSec) g.minSec = sec;
      if (sec > g.maxSec) g.maxSec = sec;
      if (dist < g.minDist) g.minDist = dist;
      if (dist > g.maxDist) g.maxDist = dist;
      g.count += 1;
    }
  }

  const minRequiredSpan = globalMaxDist * 0.85;
  const byDriver = {};
  let overall = null;

  for (const g of groups.values()) {
    const distSpan = g.maxDist - g.minDist;
    const duration = Number((g.maxSec - g.minSec).toFixed(3));
    if (g.count < 10 || duration <= 0 || distSpan < minRequiredSpan) continue;

    const cur = byDriver[g.driver_code];
    if (!cur || duration < cur.lap_time_sec) {
      byDriver[g.driver_code] = {
        driver_code: g.driver_code,
        lap_number: g.lap_number,
        lap_time_sec: duration,
        compound: g.compound,
      };
    }
    if (!overall || duration < overall.lap_time_sec) {
      overall = {
        driver_code: g.driver_code,
        lap_number: g.lap_number,
        lap_time_sec: duration,
        compound: g.compound,
      };
    }
  }

  return { overall, byDriver };
}
