/** Warna resmi tim F1 (tema gelap - kontras tinggi) */
export const TEAM_COLORS = {
  "Red Bull Racing": "#3671C6",
  Ferrari: "#E80020",
  Mercedes: "#27F4D2",
  McLaren: "#FF8000",
  "Aston Martin": "#229971",
  Alpine: "#FF87BC",
  Williams: "#64C4FF",
  RB: "#6692FF",
  "Visa Cash App RB": "#6692FF",
  "Kick Sauber": "#52E252",
  "Haas F1 Team": "#B6BABD",
};

/** Mapping kode pembalap → nama tim */
export const DRIVER_TEAM_MAP = {
  // Red Bull
  VER: "Red Bull Racing",
  PER: "Red Bull Racing",
  // Ferrari
  LEC: "Ferrari",
  SAI: "Ferrari",
  HAM: "Ferrari",
  // Mercedes
  RUS: "Mercedes",
  ANT: "Mercedes",
  BOT: "Mercedes",
  // McLaren
  NOR: "McLaren",
  PIA: "McLaren",
  RIC: "McLaren",
  // Aston Martin
  ALO: "Aston Martin",
  STR: "Aston Martin",
  DRU: "Aston Martin",
  // Alpine
  GAS: "Alpine",
  DOO: "Alpine",
  OCO: "Alpine",
  // Williams
  ALB: "Williams",
  SAR: "Williams",
  COL: "Williams",
  // RB / VCARB
  TSU: "RB",
  LAW: "RB",
  HAD: "RB",
  // Kick Sauber
  ZHO: "Kick Sauber",
  BOR: "Kick Sauber",
  HUL: "Kick Sauber",
  // Haas
  MAG: "Haas F1 Team",
  BEA: "Haas F1 Team",
  OCO2: "Haas F1 Team",
};

/**
 * Mendapatkan warna berdasarkan kode pembalap.
 * Jika team diketahui dari data API, gunakan itu; jika tidak, cari di map.
 */
export function getDriverColor(driverCode, teamName) {
  if (teamName && TEAM_COLORS[teamName]) {
    return TEAM_COLORS[teamName];
  }
  const team = DRIVER_TEAM_MAP[driverCode];
  return TEAM_COLORS[team] || "#9CA3AF";
}

/** Warna indikator */
export const THROTTLE_COLOR = "#22C55E";
export const BRAKE_COLOR = "#EF4444";
