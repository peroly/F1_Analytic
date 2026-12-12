import json
import logging
import os
import sys
from pathlib import Path
from typing import Literal, Optional
from dotenv import load_dotenv
import fastf1
from fastapi import APIRouter, HTTPException, Query
from kafka import KafkaProducer
from pydantic import BaseModel, Field

from ..database import get_database

ROOT_DIR = Path(__file__).resolve().parents[2]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

load_dotenv()

from streaming.f1_auth import enable_f1_auto_login

enable_f1_auto_login()

router = APIRouter(prefix="/api/v1", tags=["Dynamic Filters & Stream Control"])
logger = logging.getLogger(__name__)

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_CONTROL_TOPIC = os.getenv("KAFKA_CONTROL_TOPIC", "f1-stream-control")

CACHE_DIR = Path(__file__).resolve().parents[2] / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
fastf1.Cache.configure(cache_dir=str(CACHE_DIR))

_control_producer: Optional[KafkaProducer] = None


def get_control_producer() -> KafkaProducer:
    global _control_producer
    if _control_producer is None:
        _control_producer = KafkaProducer(
            bootstrap_servers=KAFKA_BOOTSTRAP_SERVERS.split(","),
            value_serializer=lambda v: json.dumps(v).encode("utf-8"),
        )
    return _control_producer


class StreamFilterRequest(BaseModel):
    filtered_year: int = Field(..., ge=2018, le=2030)
    grand_prix: str = Field(..., min_length=2)
    session: Literal["FP1", "FP2", "FP3", "Q", "SQ", "S", "R"]
    drivers: list[str] = Field(..., min_length=1, max_length=20)
    max_laps: int = Field(default=5, ge=1, le=78)


@router.get("/f1/schedule")
def get_schedule_by_year(year: int = Query(..., ge=2018, le=2030)):
    """Opsi dropdown Grand Prix dinamis sesuai tahun yang dipilih di frontend."""
    try:
        schedule = fastf1.get_event_schedule(year, include_testing=False)
        events = [
            {
                "round": int(row["RoundNumber"]),
                "event_name": row["EventName"],
                "location": row["Location"],
                "country": row["Country"],
            }
            for _, row in schedule.iterrows()
        ]
        return {"year": year, "events": events}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Gagal memuat jadwal {year}: {e}")


@router.get("/f1/drivers")
def get_drivers_by_session(
    year: int = Query(..., ge=2018, le=2030),
    grand_prix: str = Query(...),
    session: str = Query("R"),
):
    """Opsi dropdown pembalap aktual pada GP & sesi tertentu."""
    try:
        f1_session = fastf1.get_session(year, grand_prix, session)
        f1_session.load(telemetry=False, laps=False, weather=False, messages=False)
        drivers = [
            {
                "code": row["Abbreviation"],
                "full_name": row["FullName"],
                "team": row["TeamName"],
            }
            for _, row in f1_session.results.iterrows()
            if row["Abbreviation"]
        ]
        return {"year": year, "grand_prix": grand_prix, "session": session, "drivers": drivers}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Gagal memuat daftar pembalap: {e}")


@router.post("/stream/control")
def apply_stream_filter(payload: StreamFilterRequest):
    """Mengirim filter pilihan user di frontend ke producer.py via Kafka."""
    data = payload.model_dump()
    data["drivers"] = [driver.strip().upper() for driver in data["drivers"] if driver.strip()]
    if not data["drivers"]:
        raise HTTPException(status_code=422, detail="Pilih minimal satu pembalap.")

    session_id = (
        f"{data['filtered_year']}_"
        f"{data['grand_prix'].strip().lower().replace(' ', '_')}_"
        f"{data['session'].lower()}"
    )
    try:
        collection = get_database()["stream_cache"]
        missing_drivers = []
        start_laps = {}
        for driver in data["drivers"]:
            cached_session = collection.find_one(
                {"session_id": session_id, "driver_code": driver},
                {"_id": 0, "max_laps": 1},
            )
            if cached_session is None:
                missing_drivers.append(driver)
                start_laps[driver] = 1
            else:
                cached_max_laps = int(cached_session.get("max_laps") or 0)
                if cached_max_laps < data["max_laps"]:
                    missing_drivers.append(driver)
                    start_laps[driver] = cached_max_laps + 1
    except Exception as e:
        logger.exception("Gagal memeriksa cache sesi di MongoDB")
        raise HTTPException(
            status_code=500,
            detail=f"Gagal memeriksa cache sesi di MongoDB: {e}",
        )

    if not missing_drivers:
        return {
            "status": "cached",
            "filter": data,
            "message": "Data sesi dan pembalap yang dipilih sudah tersedia.",
        }

    data["drivers"] = missing_drivers
    data["start_laps"] = start_laps
    try:
        producer = get_control_producer()
        producer.send(KAFKA_CONTROL_TOPIC, value=data)
        producer.flush()
    except Exception as e:
        logger.exception("Gagal mengirim perintah ke Kafka")
        raise HTTPException(
            status_code=500,
            detail=f"Gagal mengirim perintah ke Kafka: {e}",
        )

    return {
        "status": "applied",
        "filter": data,
        "cached_drivers": [
            driver for driver in payload.drivers if driver.strip().upper() not in missing_drivers
        ],
    }