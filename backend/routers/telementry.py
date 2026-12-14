from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, HTTPException, Query
from ..database import get_database

router = APIRouter(prefix="/api/v1/telemetry", tags=["Telemetry"])

def _build_query_filter(
    year: Optional[int],
    grand_prix: Optional[str],
    session: Optional[str],
    drivers: Optional[str],
    lap_number: Optional[int],
    max_lap: Optional[int] = None,
) -> dict:
    query_filter: dict = {}

    # Rakit session_id dinamis yang cocok dengan format output cleaner.py
    if year and grand_prix and session:
        gp_slug = grand_prix.strip().lower().replace(" ", "_")
        query_filter["metadata.session_id"] = f"{year}_{gp_slug}_{session.strip().lower()}"
    else:
        if year:
            query_filter["metadata.year"] = year
        if grand_prix:
            query_filter["metadata.grand_prix"] = grand_prix.strip()
        if session:
            query_filter["metadata.session"] = session.strip().upper()

    if drivers:
        driver_list = [d.strip().upper() for d in drivers.split(",") if d.strip()]
        if driver_list:
            query_filter["metadata.driver_code"] = {"$in": driver_list}

    if lap_number is not None:
        query_filter["lap_number"] = lap_number
    elif max_lap is not None:
        query_filter["lap_number"] = {"$lte": max_lap}

    return query_filter


@router.get("/latest")
def get_latest_telemetry(
    year: Optional[int] = Query(None, description="Filter tahun balapan, misal 2024"),
    grand_prix: Optional[str] = Query(None, description="Filter nama GP, misal Monza"),
    session: Optional[str] = Query(None, description="Filter sesi, misal R atau Q"),
    drivers: Optional[str] = Query(None, description="Pisahkan dengan koma, misal VER,LEC"),
    lap_number: Optional[int] = Query(None, description="Filter nomor lap tertentu"),
    max_lap: Optional[int] = Query(None, ge=1, le=78),
    since_ts: Optional[str] = Query(None, description="Ambil data mulai timestamp ISO ini (inkremental)"),
    limit: int = Query(100, ge=1, le=50000),
):
    db = get_database()
    query_filter = _build_query_filter(year, grand_prix, session, drivers, lap_number, max_lap)

    if since_ts:
        try:
            since_dt = datetime.fromisoformat(since_ts.replace("Z", "+00:00"))
            if since_dt.tzinfo is None:
                since_dt = since_dt.replace(tzinfo=timezone.utc)
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Format since_ts tidak valid: {since_ts}")

        query_filter["timestamp"] = {"$gte": since_dt}
        records = list(
            db["telemetry_live"]
            .find(query_filter, {"_id": 0})
            .sort("timestamp", 1)
            .limit(limit)
        )
    else:
        cursor = (
            db["telemetry_live"]
            .find(query_filter, {"_id": 0})
            .sort("timestamp", -1)
            .limit(limit)
        )
        records = list(cursor)
        records.reverse()

    return {"count": len(records), "filter": query_filter, "data": records}


@router.get("/summary")
def get_telemetry_summary(
    year: int = Query(..., ge=2018, le=2030),
    grand_prix: str = Query(...),
    session: str = Query("R"),
    drivers: Optional[str] = Query(None, description="Pisahkan dengan koma, misal VER,LEC"),
    lap_number: Optional[int] = Query(None, ge=1),
):
    """Menghitung metrik statistik Head-to-Head langsung via MongoDB Aggregation Pipeline."""
    db = get_database()
    query_filter = _build_query_filter(year, grand_prix, session, drivers, lap_number)

    pipeline = [
        {"$match": query_filter},
        {
            "$group": {
                "_id": "$metadata.driver_code",
                "max_speed": {"$max": "$speed"},
                "avg_speed": {"$avg": "$speed"},
                "avg_throttle": {"$avg": "$throttle"},
                "brake_count": {
                    "$sum": {
                        "$cond": [
                            {
                                "$or": [
                                    {"$eq": ["$brake", True]},
                                    {
                                        "$and": [
                                            {"$isNumber": "$brake"},
                                            {"$gt": ["$brake", 0]},
                                        ]
                                    },
                                ]
                            },
                            1,
                            0,
                        ]
                    }
                },
                "max_rpm": {"$max": "$rpm"},
                "sample_count": {"$sum": 1},
            }
        },
        {
            "$project": {
                "_id": 0,
                "driver_code": "$_id",
                "max_speed": {"$round": [{"$ifNull": ["$max_speed", 0]}, 1]},
                "avg_speed": {"$round": [{"$ifNull": ["$avg_speed", 0]}, 1]},
                "avg_throttle": {"$round": [{"$ifNull": ["$avg_throttle", 0]}, 1]},
                "braking_ratio": {
                    "$round": [
                        {
                            "$cond": [
                                {"$gt": ["$sample_count", 0]},
                                {
                                    "$multiply": [
                                        {"$divide": ["$brake_count", "$sample_count"]},
                                        100,
                                    ]
                                },
                                0,
                            ]
                        },
                        1,
                    ]
                },
                "max_rpm": {"$ifNull": ["$max_rpm", 0]},
                "sample_count": 1,
            }
        },
        {"$sort": {"driver_code": 1}},
    ]

    summary = list(db["telemetry_live"].aggregate(pipeline))
    return {"filter": query_filter, "summary": summary}