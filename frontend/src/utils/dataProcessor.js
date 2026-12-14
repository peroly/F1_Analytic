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
