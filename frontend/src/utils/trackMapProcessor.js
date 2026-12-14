import { matchesLapSelection } from "./dataProcessor";

/**
 * Utilitas untuk memproses koordinat lokasi (x, y) dari telemetri FastF1
 * menjadi bentuk lintasan sirkuit (SVG space) dan posisi/interpolasi pembalap.
 */

export const SVG_WIDTH = 800;
export const SVG_HEIGHT = 460;
const SVG_PADDING = 44;

function isFiniteCoord(point) {
  return (
    point?.location != null &&
    typeof point.location.x === "number" &&
    typeof point.location.y === "number" &&
    Number.isFinite(point.location.x) &&
    Number.isFinite(point.location.y)
  );
}

/**
 * Menyaring titik dengan koordinat valid dan membuang sentinel (0, 0)
 * yang muncul jika data posisi FastF1 kosong pada titik tertentu.
 */
function filterValidLocations(points) {
  const finite = points.filter(isFiniteCoord);
  if (finite.length < 3) {
    return finite.filter((p) => p.location.x !== 0 || p.location.y !== 0);
  }

  return finite.filter((p, idx) => {
    if (p.location.x !== 0 || p.location.y !== 0) return true;
    const neighbor = finite[idx - 1] ?? finite[idx + 1];
    if (!neighbor) return false;
    return Math.hypot(neighbor.location.x, neighbor.location.y) < 500;
  });
}

function sortByLapProgress(points) {
  return [...points].sort((a, b) => {
    const distDiff = (a.distance ?? 0) - (b.distance ?? 0);
    if (distDiff !== 0) return distDiff;
    return (a.session_time_sec ?? 0) - (b.session_time_sec ?? 0);
  });
}

function sortBySessionTime(points) {
  return [...points].sort((a, b) => {
    const timeDiff = (a.session_time_sec ?? 0) - (b.session_time_sec ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return (a.distance ?? 0) - (b.distance ?? 0);
  });
}

/**
 * Memilih lap referensi terbaik dari rawData untuk membentuk garis sirkuit,
 * lalu menormalisasi koordinat ke ruang SVG dengan aspect ratio asli.
 */
export function buildCircuitLayout(rawData, selectedLap = null) {
  if (!rawData?.length) return null;

  const lapGroups = new Map();
  const allValidPoints = [];

  for (const pt of rawData) {
    if (!isFiniteCoord(pt)) continue;
    const drv = pt.metadata?.driver_code;
    const lap = pt.lap_number;
    if (!drv || !lap || lap <= 0) continue;

    const key = `${drv}|${lap}`;
    if (!lapGroups.has(key)) {
      lapGroups.set(key, { driver: drv, lap, points: [] });
    }
    lapGroups.get(key).points.push(pt);
  }

  let bestGroup = null;
  let bestScore = -1;
  let globalMaxDistSpan = 0;

  const cleanedGroups = [];
  for (const group of lapGroups.values()) {
    const sorted = sortByLapProgress(group.points);
    const cleaned = filterValidLocations(sorted);
    if (cleaned.length < 3) continue;

    const minDist = cleaned[0].distance ?? 0;
    const maxDist = cleaned[cleaned.length - 1].distance ?? 0;
    const distSpan = Math.max(0, maxDist - minDist);
    if (distSpan > globalMaxDistSpan) {
      globalMaxDistSpan = distSpan;
    }

    cleanedGroups.push({
      driver: group.driver,
      lap: group.lap,
      points: cleaned,
      distSpan,
    });
    allValidPoints.push(...cleaned);
  }

  for (const group of cleanedGroups) {
    // Beri sedikit prioritas pada lap terpilih jika panjangnya sudah mendekati penuh (>= 97%)
    const isSelectedLapComplete =
      selectedLap != null &&
      matchesLapSelection(group.driver, group.lap, selectedLap) &&
      group.distSpan >= globalMaxDistSpan * 0.97;
    const score =
      group.distSpan +
      group.points.length * 0.01 +
      (isSelectedLapComplete ? 500 : 0);

    if (score > bestScore) {
      bestScore = score;
      bestGroup = group;
    }
  }

  if (!bestGroup || allValidPoints.length < 3) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const pt of allValidPoints) {
    const { x, y } = pt.location;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const drawW = SVG_WIDTH - SVG_PADDING * 2;
  const drawH = SVG_HEIGHT - SVG_PADDING * 2;
  const scale = Math.min(drawW / spanX, drawH / spanY);
  const offsetX = (SVG_WIDTH - spanX * scale) / 2;
  const offsetY = (SVG_HEIGHT - spanY * scale) / 2;

  const project = (x, y) => ({
    x: offsetX + (x - minX) * scale,
    // Invert Y agar arah Utara FastF1 tetap menghadap ke atas di SVG
    y: offsetY + (maxY - y) * scale,
  });

  // Deduplikasi titik berdekatan agar path SVG ringkas
  const rawTrackPts = [];
  for (const pt of bestGroup.points) {
    const projected = project(pt.location.x, pt.location.y);
    const prev = rawTrackPts[rawTrackPts.length - 1];
    if (!prev || Math.hypot(projected.x - prev.x, projected.y - prev.y) >= 1.2) {
      rawTrackPts.push(projected);
    }
  }

  if (rawTrackPts.length < 2) return null;

  const firstRaw = bestGroup.points[0].location;
  const lastRaw = bestGroup.points[bestGroup.points.length - 1].location;
  const rawDiag = Math.hypot(spanX, spanY);
  const startEndGap = Math.hypot(lastRaw.x - firstRaw.x, lastRaw.y - firstRaw.y);
  const isClosedLoop =
    bestGroup.points.length >= 20 && startEndGap < rawDiag * 0.18;

  const pathD =
    rawTrackPts
      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ") + (isClosedLoop ? " Z" : "");

  // Hitung arah garis start/finish untuk penanda S/F tegak lurus lintasan
  const p0 = rawTrackPts[0];
  const p1 = rawTrackPts[Math.min(2, rawTrackPts.length - 1)];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;

  const startFinishLine = {
    x1: p0.x - nx * 10,
    y1: p0.y - ny * 10,
    x2: p0.x + nx * 10,
    y2: p0.y + ny * 10,
    cx: p0.x,
    cy: p0.y,
    labelX: p0.x + nx * 18,
    labelY: p0.y + ny * 18,
  };

  const trackLength = bestGroup.points[bestGroup.points.length - 1].distance ?? 0;

  return {
    pathD,
    isClosedLoop,
    trackLength,
    referenceLap: bestGroup.lap,
    referenceDriver: bestGroup.driver,
    startFinishLine,
    project,
  };
}

/**
 * Menyiapkan trace waktu per pembalap untuk mode Replay maupun posisi terbaru untuk mode Live.
 */
export function buildDriverTraces(rawData, driverCodes, selectedLap = null) {
  if (!rawData?.length || !driverCodes?.length) {
    return { traces: {}, latestPoints: {}, baseTimes: {}, totalDuration: 0 };
  }

  const perDriverRaw = {};
  for (const drv of driverCodes) {
    perDriverRaw[drv] = [];
  }

  for (const pt of rawData) {
    const drv = pt.metadata?.driver_code;
    if (!drv || !perDriverRaw[drv]) continue;
    if (!matchesLapSelection(drv, pt.lap_number, selectedLap)) continue;
    if (!isFiniteCoord(pt)) continue;
    perDriverRaw[drv].push(pt);
  }

  const sortedByDriver = {};
  let globalMinSessionSec = Infinity;

  for (const drv of driverCodes) {
    const sorted = sortBySessionTime(perDriverRaw[drv]);
    const cleaned = filterValidLocations(sorted);
    // Buang anomali timestamp 0.0 jika pembalap memiliki data waktu sesi aktual (> 10s)
    const hasPositiveSessionTimes = cleaned.some((p) => (p.session_time_sec ?? 0) > 10);
    const timeValid = hasPositiveSessionTimes
      ? cleaned.filter((p) => (p.session_time_sec ?? 0) > 0)
      : cleaned;

    sortedByDriver[drv] = timeValid;
    if (selectedLap == null && timeValid.length > 0) {
      const firstT = timeValid[0].session_time_sec ?? 0;
      if (firstT < globalMinSessionSec) {
        globalMinSessionSec = firstT;
      }
    }
  }

  if (!Number.isFinite(globalMinSessionSec)) {
    globalMinSessionSec = 0;
  }

  const traces = {};
  const latestPoints = {};
  const baseTimes = {};
  let totalDuration = 0;

  for (const drv of driverCodes) {
    const pts = sortedByDriver[drv];
    if (!pts.length) continue;

    latestPoints[drv] = pts[pts.length - 1];

    // Pada mode lap spesifik, nol-kan waktu di awal lap pembalap tersebut
    // agar pembalap dari Qualifying maupun Race bisa dibandingkan bersamaan.
    // Pada mode Semua Lap, pakai waktu sesi relatif global.
    const baseTime =
      selectedLap != null
        ? pts[0].session_time_sec ?? 0
        : globalMinSessionSec;

    const trace = pts.map((pt, idx) => {
      const relTime = Math.max(0, (pt.session_time_sec ?? idx * 0.75) - baseTime);
      return {
        t: relTime,
        x: pt.location.x,
        y: pt.location.y,
        speed: pt.speed ?? 0,
        gear: pt.gear ?? 0,
        throttle: pt.throttle ?? 0,
        brake: Boolean(pt.brake),
        rpm: pt.rpm ?? 0,
        drs: pt.drs ?? 0,
        distance: pt.distance ?? 0,
        lapNumber: pt.lap_number,
        compound: pt.compound ?? "UNKNOWN",
      };
    });

    traces[drv] = trace;
    baseTimes[drv] = baseTime;
    const drvMaxT = trace[trace.length - 1].t;
    if (drvMaxT > totalDuration) {
      totalDuration = drvMaxT;
    }
  }

  return { traces, latestPoints, baseTimes, totalDuration };
}

/**
 * Menginterpolasi posisi dan metrik telemetri pembalap pada waktu replay `t`.
 */
export function interpolateDriverAtTime(trace, replayTime, isSingleLap = true) {
  if (!trace?.length) return null;

  if (replayTime <= trace[0].t) {
    if (!isSingleLap && trace[0].t - replayTime > 5) {
      return null;
    }
    return { ...trace[0], finished: false };
  }

  const last = trace[trace.length - 1];
  if (replayTime >= last.t) {
    return { ...last, finished: isSingleLap && trace.length > 1 };
  }

  // Binary search untuk mencari segmen [lo, lo + 1]
  let lo = 0;
  let hi = trace.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (trace[mid].t <= replayTime) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const p0 = trace[lo];
  const p1 = trace[lo + 1];
  const dt = p1.t - p0.t;

  // Jika jeda waktu terlalu panjang (misal kembali ke pit di Qualifying), jangan interpolasi garis lurus
  if (dt <= 0 || dt > 10) {
    const nearest = Math.abs(replayTime - p0.t) <= Math.abs(p1.t - replayTime) ? p0 : p1;
    return { ...nearest, finished: false };
  }

  const alpha = (replayTime - p0.t) / dt;
  const nearest = alpha < 0.5 ? p0 : p1;

  return {
    t: replayTime,
    x: p0.x + (p1.x - p0.x) * alpha,
    y: p0.y + (p1.y - p0.y) * alpha,
    speed: p0.speed + (p1.speed - p0.speed) * alpha,
    throttle: p0.throttle + (p1.throttle - p0.throttle) * alpha,
    rpm: p0.rpm + (p1.rpm - p0.rpm) * alpha,
    distance: p0.distance + (p1.distance - p0.distance) * alpha,
    gear: nearest.gear,
    brake: nearest.brake,
    drs: nearest.drs,
    lapNumber: nearest.lapNumber,
    compound: nearest.compound,
    finished: false,
  };
}

/**
 * Menyaring titik telemetri mentah hingga waktu `targetTime` (relatif terhadap baseTimes)
 * dan menyisipkan titik interpolasi terdepan agar grafik Speed/Throttle/Brake/Gear/RPM
 * ikut tergambar mulus selaras dengan pergerakan mobil di TrackMap.
 */
export function sliceTelemetryForTime(
  rawData,
  driverCodes,
  selectedLap,
  traces,
  baseTimes,
  targetTime
) {
  if (!rawData?.length || !driverCodes?.length || targetTime == null) {
    return rawData;
  }

  const isSingleLap = selectedLap != null;
  const driverSet = new Set(driverCodes);
  const cutoffByDriver = {};
  const interpByDriver = {};

  for (const drv of driverCodes) {
    const base = baseTimes?.[drv];
    const trace = traces?.[drv];
    if (base == null || !trace?.length) continue;

    const interp = interpolateDriverAtTime(trace, targetTime, isSingleLap);
    if (interp) {
      interpByDriver[drv] = interp;
      cutoffByDriver[drv] = base + targetTime;
    }
  }

  if (Object.keys(interpByDriver).length === 0) {
    return rawData;
  }

  const sliced = [];
  for (const pt of rawData) {
    const drv = pt.metadata?.driver_code;
    if (!drv || !driverSet.has(drv)) continue;
    if (isSingleLap && !matchesLapSelection(drv, pt.lap_number, selectedLap)) continue;

    const cutoff = cutoffByDriver[drv];
    if (cutoff == null) continue;

    const sec = pt.session_time_sec;
    if (sec != null && sec > 0) {
      if (sec <= cutoff) {
        sliced.push(pt);
      }
    } else if ((pt.distance ?? 0) <= (interpByDriver[drv]?.distance ?? -1)) {
      sliced.push(pt);
    }
  }

  // Sisipkan titik interpolasi saat ini sebagai ujung terdepan grafik
  for (const drv of driverCodes) {
    const interp = interpByDriver[drv];
    if (!interp) continue;
    sliced.push({
      metadata: { driver_code: drv },
      lap_number: interp.lapNumber ?? selectedLap,
      distance: interp.distance,
      speed: interp.speed,
      throttle: interp.throttle,
      brake: interp.brake,
      gear: interp.gear,
      rpm: interp.rpm,
      drs: interp.drs,
    });
  }

  return sliced;
}

const TELEMETRY_BIN_FIELDS = ["speed", "throttle", "brake", "gear", "rpm", "drs"];

/**
 * Memotong hasil mergeByDistance (untuk satu lap) hingga jarak masing-masing pembalap
 * pada `targetTime`, sehingga grafik tergambar mulus tanpa re-binning ulang seluruh rawData.
 */
export function sliceChartBinsForTime(
  fullChartData,
  driverCodes,
  traces,
  targetTime,
  isSingleLap = true
) {
  if (!fullChartData?.length || !driverCodes?.length || targetTime == null) {
    return fullChartData;
  }

  const maxDistByDriver = {};
  let globalMaxDist = -1;

  for (const drv of driverCodes) {
    const interp = interpolateDriverAtTime(traces?.[drv], targetTime, isSingleLap);
    if (interp) {
      maxDistByDriver[drv] = interp.distance;
      if (interp.distance > globalMaxDist) {
        globalMaxDist = interp.distance;
      }
    }
  }

  if (globalMaxDist < 0) return fullChartData;

  const result = [];
  for (const row of fullChartData) {
    if (row.distance > globalMaxDist) break;

    let needsMask = false;
    for (const drv of driverCodes) {
      const drvDist = maxDistByDriver[drv];
      if (drvDist == null || row.distance > drvDist) {
        needsMask = true;
        break;
      }
    }

    if (!needsMask) {
      result.push(row);
    } else {
      const masked = { distance: row.distance };
      for (const drv of driverCodes) {
        const drvDist = maxDistByDriver[drv];
        if (drvDist == null || row.distance > drvDist) continue;
        for (const field of TELEMETRY_BIN_FIELDS) {
          const key = `${field}_${drv}`;
          if (row[key] !== undefined) {
            masked[key] = row[key];
          }
        }
      }
      result.push(masked);
    }
  }

  return result.length > 0 ? result : fullChartData.slice(0, 1);
}
