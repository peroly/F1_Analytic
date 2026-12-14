from typing import Optional
from fastapi import APIRouter, Query
from ..database import get_database

router = APIRouter(prefix="/api/v1/laps", tags=["Lap Times & Pace Analytics"])


def _build_session_match(
    year: int,
    grand_prix: str,
    session: str,
    drivers: Optional[str] = None,
) -> dict:
    gp_slug = grand_prix.strip().lower().replace(" ", "_")
    match_filter: dict = {
        "metadata.session_id": f"{year}_{gp_slug}_{session.strip().lower()}"
    }
    if drivers:
        driver_list = [d.strip().upper() for d in drivers.split(",") if d.strip()]
        if driver_list:
            match_filter["metadata.driver_code"] = {"$in": driver_list}
    return match_filter


def _fetch_deduped_laps(
    year: int,
    grand_prix: str,
    session: str,
    drivers: Optional[str] = None,
) -> list[dict]:
    """Mengambil dokumen lap_times terdeduplikasi per (driver_code, lap_number)."""
    db = get_database()
    match_filter = _build_session_match(year, grand_prix, session, drivers)

    pipeline = [
        {"$match": match_filter},
        {"$sort": {"timestamp": -1}},
        {
            "$group": {
                "_id": {
                    "driver_code": "$metadata.driver_code",
                    "lap_number": "$lap_number",
                },
                "doc": {"$first": "$$ROOT"},
            }
        },
        {"$replaceRoot": {"newRoot": "$doc"}},
        {"$sort": {"lap_number": 1, "metadata.driver_code": 1}},
    ]
    raw_docs = list(db["lap_times"].aggregate(pipeline))

    laps = []
    for doc in raw_docs:
        meta = doc.get("metadata") or {}
        lap_time_sec = doc.get("lap_time_sec")
        is_pit_in = bool(doc.get("is_pit_in", False))
        is_pit_out = bool(doc.get("is_pit_out", False))
        is_accurate = bool(doc.get("is_accurate", True))
        is_valid_pace = (
            lap_time_sec is not None
            and lap_time_sec > 0
            and not is_pit_in
            and not is_pit_out
            and is_accurate
        )

        laps.append(
            {
                "driver_code": meta.get("driver_code", "UNK"),
                "team": meta.get("team", "Unknown"),
                "lap_number": int(doc.get("lap_number", 0)),
                "lap_time_sec": round(float(lap_time_sec), 3) if lap_time_sec else None,
                "sector_1_sec": doc.get("sector_1_sec"),
                "sector_2_sec": doc.get("sector_2_sec"),
                "sector_3_sec": doc.get("sector_3_sec"),
                "compound": doc.get("compound", "UNKNOWN"),
                "tyre_life": int(doc.get("tyre_life", 0)),
                "is_pit_in": is_pit_in,
                "is_pit_out": is_pit_out,
                "track_status": doc.get("track_status", ""),
                "is_accurate": is_accurate,
                "is_valid_pace": is_valid_pace,
            }
        )
    return laps


def _linear_slope(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 2:
        return 0.0
    mean_x = sum(xs) / n
    mean_y = sum(ys) / n
    denom = sum((x - mean_x) ** 2 for x in xs)
    if denom == 0:
        return 0.0
    numer = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    return round(numer / denom, 3)


def _compute_stint_degradation(laps: list[dict]) -> list[dict]:
    """Menghitung tren degradasi ban (detik/lap) per stint dan compound."""
    by_driver: dict[str, list[dict]] = {}
    for lap in laps:
        by_driver.setdefault(lap["driver_code"], []).append(lap)

    summaries = []
    for driver_code, drv_laps in sorted(by_driver.items()):
        drv_laps.sort(key=lambda item: item["lap_number"])
        stints: list[list[dict]] = []
        current_stint: list[dict] = []
        prev_compound = None
        prev_tyre_life = -1

        for lap in drv_laps:
            compound = lap["compound"]
            tyre_life = lap["tyre_life"]
            new_stint = (
                not current_stint
                or compound != prev_compound
                or lap["is_pit_out"]
                or (tyre_life > 0 and prev_tyre_life > 0 and tyre_life <= prev_tyre_life)
            )
            if new_stint and current_stint:
                stints.append(current_stint)
                current_stint = []
            current_stint.append(lap)
            prev_compound = compound
            prev_tyre_life = tyre_life

        if current_stint:
            stints.append(current_stint)

        for idx, stint in enumerate(stints, start=1):
            valid = [item for item in stint if item["is_valid_pace"]]
            if not valid:
                continue
            xs = [float(item["lap_number"]) for item in valid]
            ys = [float(item["lap_time_sec"]) for item in valid]
            summaries.append(
                {
                    "driver_code": driver_code,
                    "stint": idx,
                    "compound": stint[0]["compound"],
                    "start_lap": stint[0]["lap_number"],
                    "end_lap": stint[-1]["lap_number"],
                    "valid_laps": len(valid),
                    "deg_per_lap_sec": _linear_slope(xs, ys),
                    "avg_lap_time_sec": round(sum(ys) / len(ys), 3),
                    "best_lap_time_sec": round(min(ys), 3),
                }
            )
    return summaries


@router.get("/pace")
def get_lap_pace_and_degradation(
    year: int = Query(..., ge=2018, le=2030),
    grand_prix: str = Query(...),
    session: str = Query("R"),
    drivers: Optional[str] = Query(None, description="Pisahkan dengan koma, misal VER,LEC"),
    exclude_pit: bool = Query(True, description="Saring lap pit in/out dari daftar pace"),
):
    """Mengembalikan tren waktu lap dan ringkasan degradasi ban per stint."""
    laps = _fetch_deduped_laps(year, grand_prix, session, drivers)
    degradation = _compute_stint_degradation(laps)
    filtered_laps = (
        [lap for lap in laps if not lap["is_pit_in"] and not lap["is_pit_out"]]
        if exclude_pit
        else laps
    )
    return {
        "count": len(filtered_laps),
        "laps": filtered_laps,
        "degradation": degradation,
    }


@router.get("/sectors")
def get_sector_analysis(
    year: int = Query(..., ge=2018, le=2030),
    grand_prix: str = Query(...),
    session: str = Query("R"),
    drivers: Optional[str] = Query(None, description="Pisahkan dengan koma, misal VER,LEC"),
):
    """Analisis sektor terbaik dan Theoretical Best Lap per pembalap."""
    laps = _fetch_deduped_laps(year, grand_prix, session, drivers)
    by_driver: dict[str, list[dict]] = {}
    for lap in laps:
        by_driver.setdefault(lap["driver_code"], []).append(lap)

    driver_rows = []
    overall_s1: Optional[float] = None
    overall_s2: Optional[float] = None
    overall_s3: Optional[float] = None

    for driver_code, drv_laps in sorted(by_driver.items()):
        s1_vals = [l["sector_1_sec"] for l in drv_laps if l["sector_1_sec"] and l["sector_1_sec"] > 0]
        s2_vals = [l["sector_2_sec"] for l in drv_laps if l["sector_2_sec"] and l["sector_2_sec"] > 0]
        s3_vals = [l["sector_3_sec"] for l in drv_laps if l["sector_3_sec"] and l["sector_3_sec"] > 0]
        valid_laps = [l for l in drv_laps if l["lap_time_sec"] and l["lap_time_sec"] > 0 and not l["is_pit_in"] and not l["is_pit_out"]]
        if not valid_laps:
            valid_laps = [l for l in drv_laps if l["lap_time_sec"] and l["lap_time_sec"] > 0]

        best_s1 = round(min(s1_vals), 3) if s1_vals else None
        best_s2 = round(min(s2_vals), 3) if s2_vals else None
        best_s3 = round(min(s3_vals), 3) if s3_vals else None

        if best_s1 is not None and (overall_s1 is None or best_s1 < overall_s1):
            overall_s1 = best_s1
        if best_s2 is not None and (overall_s2 is None or best_s2 < overall_s2):
            overall_s2 = best_s2
        if best_s3 is not None and (overall_s3 is None or best_s3 < overall_s3):
            overall_s3 = best_s3

        theoretical_best = (
            round(best_s1 + best_s2 + best_s3, 3)
            if best_s1 is not None and best_s2 is not None and best_s3 is not None
            else None
        )

        best_lap_doc = min(valid_laps, key=lambda l: l["lap_time_sec"]) if valid_laps else None
        actual_best = best_lap_doc["lap_time_sec"] if best_lap_doc else None
        best_lap_number = best_lap_doc["lap_number"] if best_lap_doc else None
        potential_gain = (
            round(max(0.0, actual_best - theoretical_best), 3)
            if actual_best is not None and theoretical_best is not None
            else None
        )

        driver_rows.append(
            {
                "driver_code": driver_code,
                "team": drv_laps[0]["team"],
                "best_sector_1": best_s1,
                "best_sector_2": best_s2,
                "best_sector_3": best_s3,
                "theoretical_best_lap": theoretical_best,
                "actual_best_lap": actual_best,
                "best_lap_number": best_lap_number,
                "potential_gain": potential_gain,
            }
        )

    driver_rows.sort(
        key=lambda row: (
            row["actual_best_lap"] if row["actual_best_lap"] is not None else float("inf")
        )
    )

    return {
        "overall_best_sectors": {
            "sector_1": overall_s1,
            "sector_2": overall_s2,
            "sector_3": overall_s3,
        },
        "drivers": driver_rows,
    }


@router.get("/fastest")
def get_fastest_laps(
    year: int = Query(..., ge=2018, le=2030),
    grand_prix: str = Query(...),
    session: str = Query("R"),
    drivers: Optional[str] = Query(None, description="Pisahkan dengan koma, misal VER,LEC"),
):
    """Mengembalikan lap tercepat keseluruhan dan lap tercepat per pembalap."""
    laps = _fetch_deduped_laps(year, grand_prix, session, drivers)
    valid_laps = [
        lap
        for lap in laps
        if lap["lap_time_sec"] is not None
        and lap["lap_time_sec"] > 0
        and not lap["is_pit_in"]
        and not lap["is_pit_out"]
    ]
    if not valid_laps:
        valid_laps = [
            lap
            for lap in laps
            if lap["lap_time_sec"] is not None and lap["lap_time_sec"] > 0
        ]

    fastest_by_driver: dict[str, dict] = {}
    overall_fastest: Optional[dict] = None

    for lap in valid_laps:
        drv = lap["driver_code"]
        current = fastest_by_driver.get(drv)
        if current is None or lap["lap_time_sec"] < current["lap_time_sec"]:
            fastest_by_driver[drv] = {
                "driver_code": drv,
                "team": lap["team"],
                "lap_number": lap["lap_number"],
                "lap_time_sec": lap["lap_time_sec"],
                "compound": lap["compound"],
            }
        if overall_fastest is None or lap["lap_time_sec"] < overall_fastest["lap_time_sec"]:
            overall_fastest = {
                "driver_code": drv,
                "team": lap["team"],
                "lap_number": lap["lap_number"],
                "lap_time_sec": lap["lap_time_sec"],
                "compound": lap["compound"],
            }

    return {
        "overall_fastest": overall_fastest,
        "fastest_by_driver": fastest_by_driver,
    }
