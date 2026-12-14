import json
import logging
import os
import queue
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterator
from dotenv import load_dotenv
import fastf1
import pandas as pd
import kafka.errors as kafka_errors
from kafka import KafkaConsumer, KafkaProducer

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

load_dotenv()
from streaming.f1_auth import enable_f1_auto_login

enable_f1_auto_login()

# Konfigurasi Logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("F1-Producer")

# Konfigurasi Kafka & Streaming
KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_TOPIC = os.getenv("KAFKA_TOPIC", "f1-telemetry-live")
KAFKA_CONTROL_TOPIC = os.getenv("KAFKA_CONTROL_TOPIC", "f1-stream-control")
KAFKA_CONTROL_GROUP_ID = os.getenv("KAFKA_CONTROL_GROUP_ID", "f1-stream-control-group")

# Jeda antar tick sinkronisasi (detik). Gunakan ~0.15 - 0.20 untuk ~4x real-time yang mulus
# di dashboard, atau 0 saat ingin memuat data ke MongoDB secepat mungkin.
STREAM_DELAY = float(os.getenv("STREAM_DELAY", "0.18"))
TICK_WINDOW_SEC = 0.75

CACHE_DIR = Path(__file__).resolve().parents[1] / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
fastf1.Cache.configure(cache_dir=str(CACHE_DIR))


def create_kafka_producer(servers: str, retries: int = 10, delay: int = 3) -> KafkaProducer:
    """Membuat koneksi KafkaProducer dengan mekanisme retry."""
    for attempt in range(1, retries + 1):
        try:
            producer = KafkaProducer(
                bootstrap_servers=servers.split(","),
                key_serializer=lambda k: k.encode("utf-8") if k else None,
                value_serializer=lambda v: json.dumps(v).encode("utf-8"),
                acks="all",
            )
            logger.info(f"Terhubung ke Kafka Broker ({servers}) | Topic: '{KAFKA_TOPIC}'")
            return producer
        except (kafka_errors.KafkaError, Exception) as e:
            logger.warning(f"Kafka belum siap ({e}) - percobaan {attempt}/{retries}...")
            time.sleep(delay)
    raise RuntimeError(f"Gagal terhubung ke Kafka di {servers} setelah {retries} percobaan.")


def create_control_consumer(
    servers: str,
    topic: str,
    retries: int = 10,
    delay: int = 3,
) -> KafkaConsumer:
    for attempt in range(1, retries + 1):
        try:
            consumer = KafkaConsumer(
                topic,
                bootstrap_servers=servers.split(","),
                group_id=KAFKA_CONTROL_GROUP_ID,
                auto_offset_reset="latest",
                enable_auto_commit=True,
                value_deserializer=lambda value: json.loads(value.decode("utf-8")),
            )
            logger.info(f"Mendengarkan permintaan di Kafka topic '{topic}'")
            return consumer
        except Exception as error:
            logger.warning(
                f"Kafka control belum siap ({error}) - percobaan {attempt}/{retries}..."
            )
            time.sleep(delay)
    raise RuntimeError(
        f"Gagal terhubung ke Kafka control topic '{topic}' setelah {retries} percobaan."
    )


def sanitize_value(val):
    """Mengonversi tipe data NumPy/Pandas ke tipe bawaan Python agar aman di-JSON-kan."""
    if pd.isna(val):
        return None
    return val.item() if hasattr(val, "item") else val


def _timedelta_to_seconds(val) -> float | None:
    """Mengonversi Timedelta/angka ke detik float, atau None jika tidak valid."""
    if val is None or pd.isna(val):
        return None
    if hasattr(val, "total_seconds"):
        sec = float(val.total_seconds())
        return round(sec, 3) if sec > 0 else None
    try:
        sec = float(val)
        return round(sec, 3) if sec > 0 else None
    except (ValueError, TypeError):
        return None


def _load_session_and_drivers(
    year: int,
    grand_prix: str,
    session_type: str,
    drivers: list[str] | None = None,
):
    logger.info(f"Memuat sesi FastF1: {year} {grand_prix} ({session_type})...")
    session = fastf1.get_session(year, grand_prix, session_type)
    session.load(telemetry=True, laps=True, weather=False, messages=False)

    all_drivers = [
        session.get_driver(drv_num)["Abbreviation"]
        for drv_num in session.drivers
        if session.get_driver(drv_num)["Abbreviation"]
    ]
    requested_drivers = {driver.strip().upper() for driver in (drivers or []) if driver.strip()}
    if requested_drivers:
        missing_drivers = requested_drivers.difference(all_drivers)
        if missing_drivers:
            raise ValueError(
                f"Pembalap tidak ditemukan pada sesi ini: {', '.join(sorted(missing_drivers))}"
            )
        all_drivers = [driver for driver in all_drivers if driver in requested_drivers]
    logger.info(f"Memuat {len(all_drivers)} pembalap: {', '.join(all_drivers)}")
    return session, all_drivers


def _extract_lap_frames(
    session,
    all_drivers: list[str],
    min_lap: int = 1,
    max_lap: int | None = None,
    start_laps: dict[str, int] | None = None,
) -> pd.DataFrame:
    all_frames = []
    lap_summaries = []
    for drv in all_drivers:
        drv_laps = session.laps.pick_drivers(drv)
        if drv_laps.empty:
            continue

        driver_start = max(min_lap, (start_laps or {}).get(drv, 1))
        drv_laps = drv_laps[drv_laps["LapNumber"] >= driver_start]
        if max_lap is not None:
            drv_laps = drv_laps[drv_laps["LapNumber"] <= max_lap]

        for _, lap in drv_laps.iterrows():
            try:
                tel = lap.get_telemetry()
                if tel.empty:
                    continue

                # Downsampling iloc[::3] (~0.75s) menjaga grafik halus sekaligus ringan
                tel_sampled = tel.iloc[::3].copy()
                session_sec = tel_sampled["SessionTime"].dt.total_seconds()
                valid_times = session_sec.dropna()
                start_sec = float(valid_times.iloc[0]) if not valid_times.empty else 0.0

                tel_sampled["Driver"] = drv
                tel_sampled["Team"] = sanitize_value(lap["Team"])
                tel_sampled["LapNumber"] = sanitize_value(lap["LapNumber"])
                tel_sampled["Compound"] = sanitize_value(lap["Compound"])
                tel_sampled["TyreLife"] = sanitize_value(lap["TyreLife"])
                tel_sampled["SessionTimeSec"] = session_sec
                tel_sampled["LapTimeSec"] = session_sec - start_sec
                all_frames.append(tel_sampled)

                lap_time_sec = _timedelta_to_seconds(lap.get("LapTime"))
                s1_sec = _timedelta_to_seconds(lap.get("Sector1Time"))
                s2_sec = _timedelta_to_seconds(lap.get("Sector2Time"))
                s3_sec = _timedelta_to_seconds(lap.get("Sector3Time"))
                if any(v is not None for v in (lap_time_sec, s1_sec, s2_sec, s3_sec)):
                    lap_summaries.append(
                        {
                            "driver": drv,
                            "team": sanitize_value(lap.get("Team")),
                            "lap_number": sanitize_value(lap.get("LapNumber")),
                            "lap_time_sec": lap_time_sec,
                            "sector_1_sec": s1_sec,
                            "sector_2_sec": s2_sec,
                            "sector_3_sec": s3_sec,
                            "compound": sanitize_value(lap.get("Compound")),
                            "tyre_life": sanitize_value(lap.get("TyreLife")),
                            "is_pit_in": bool(pd.notna(lap.get("PitInTime"))),
                            "is_pit_out": bool(pd.notna(lap.get("PitOutTime"))),
                            "track_status": sanitize_value(lap.get("TrackStatus")),
                            "is_accurate": (
                                bool(lap.get("IsAccurate"))
                                if pd.notna(lap.get("IsAccurate"))
                                else True
                            ),
                        }
                    )
            except Exception as error:
                logger.warning(
                    f"Gagal mengambil telemetri {drv} lap {lap.get('LapNumber')}: {error}"
                )
                continue

    if not all_frames:
        return pd.DataFrame()
    combined = pd.concat(all_frames, ignore_index=True)
    combined.attrs["lap_summaries"] = lap_summaries
    return combined


def extract_all_drivers_telemetry(
    year: int,
    grand_prix: str,
    session_type: str,
    max_laps: int | None = None,
    drivers: list[str] | None = None,
    start_laps: dict[str, int] | None = None,
) -> pd.DataFrame:
    """Mengekstrak telemetri pembalap terpilih pada sesi balapan tertentu."""
    session, all_drivers = _load_session_and_drivers(year, grand_prix, session_type, drivers)
    combined = _extract_lap_frames(
        session,
        all_drivers,
        min_lap=1,
        max_lap=max_laps,
        start_laps=start_laps,
    )
    if combined.empty:
        return combined
    # Urutkan berdasarkan waktu balapan agar semua mobil bergerak serentak seperti balapan asli
    return combined.sort_values("SessionTimeSec").reset_index(drop=True)


def iter_telemetry_by_lap(
    year: int,
    grand_prix: str,
    session_type: str,
    max_laps: int | None = None,
    drivers: list[str] | None = None,
    start_laps: dict[str, int] | None = None,
    should_abort: Callable[[], bool] | None = None,
) -> Iterator[tuple[int, pd.DataFrame]]:
    """Menghasilkan DataFrame telemetri per lap agar streaming dapat langsung dimulai dari lap awal."""
    session, all_drivers = _load_session_and_drivers(year, grand_prix, session_type, drivers)
    if not all_drivers:
        return

    min_start_lap = min((start_laps or {}).get(driver, 1) for driver in all_drivers)
    if max_laps is None:
        lap_numbers = session.laps["LapNumber"].dropna()
        effective_max_laps = int(lap_numbers.max()) if not lap_numbers.empty else 0
    else:
        effective_max_laps = int(max_laps)

    for lap_num in range(min_start_lap, effective_max_laps + 1):
        if should_abort and should_abort():
            return
        lap_df = _extract_lap_frames(
            session,
            all_drivers,
            min_lap=lap_num,
            max_lap=lap_num,
            start_laps=start_laps,
        )
        if not lap_df.empty:
            summaries = lap_df.attrs.get("lap_summaries", [])
            sorted_df = lap_df.sort_values(["LapTimeSec", "SessionTimeSec"]).reset_index(drop=True)
            sorted_df.attrs["lap_summaries"] = summaries
            yield lap_num, sorted_df


def _build_telemetry_payload(row: pd.Series, year: int, grand_prix: str, session_type: str) -> dict:
    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "race_info": {
            "year": year,
            "grand_prix": grand_prix,
            "session": session_type,
        },
        "driver": sanitize_value(row["Driver"]),
        "team": sanitize_value(row["Team"]),
        "lap_number": sanitize_value(row["LapNumber"]),
        "compound": sanitize_value(row["Compound"]),
        "tyre_life": sanitize_value(row["TyreLife"]),
        "session_time_sec": sanitize_value(row["SessionTimeSec"]),
        "telemetry": {
            "speed": sanitize_value(row.get("Speed")),
            "rpm": sanitize_value(row.get("RPM")),
            "gear": sanitize_value(row.get("nGear")),
            "throttle": sanitize_value(row.get("Throttle")),
            "brake": sanitize_value(row.get("Brake")),
            "drs": sanitize_value(row.get("DRS")),
            "distance": sanitize_value(row.get("Distance")),
            "x": sanitize_value(row.get("X")),
            "y": sanitize_value(row.get("Y")),
            "z": sanitize_value(row.get("Z")),
        },
    }


def _build_lap_time_payload(summary: dict, year: int, grand_prix: str, session_type: str) -> dict:
    return {
        "event_type": "lap_time",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "race_info": {
            "year": year,
            "grand_prix": grand_prix,
            "session": session_type,
        },
        **summary,
    }


def stream_request(
    producer: KafkaProducer,
    request: dict,
    should_abort: Callable[[], bool] | None = None,
) -> int:
    year = int(request["filtered_year"])
    grand_prix = str(request["grand_prix"])
    session_type = str(request["session"]).upper()
    drivers = [str(driver).strip().upper() for driver in request["drivers"]]
    max_laps = int(request["max_laps"])
    start_laps = {
        str(driver).strip().upper(): int(lap)
        for driver, lap in request.get("start_laps", {}).items()
    }

    logger.info(
        f"Mempersiapkan stream per lap: {year} {grand_prix} "
        f"({session_type}), pembalap {', '.join(drivers)}, maksimal {max_laps} lap."
    )
    sent_count = 0
    aborted = False

    for lap_num, dataframe in iter_telemetry_by_lap(
        year,
        grand_prix,
        session_type,
        max_laps=max_laps,
        drivers=drivers,
        start_laps=start_laps,
        should_abort=should_abort,
    ):
        if should_abort and should_abort():
            aborted = True
            break

        logger.info(
            f"Streaming Lap {lap_num}/{max_laps} ({len(dataframe)} titik) "
            f"untuk {year} {grand_prix} ({session_type})..."
        )
        time_col = "LapTimeSec" if "LapTimeSec" in dataframe.columns else "SessionTimeSec"
        tick_ids = (dataframe[time_col].fillna(0.0) / TICK_WINDOW_SEC).astype(int)

        for _, tick_df in dataframe.groupby(tick_ids, sort=True):
            if should_abort and should_abort():
                aborted = True
                break

            for _, row in tick_df.iterrows():
                payload = _build_telemetry_payload(row, year, grand_prix, session_type)
                producer.send(KAFKA_TOPIC, key=payload["driver"], value=payload)
                sent_count += 1
                if sent_count % 100 == 0:
                    logger.info(
                        f"[{sent_count} terkirim] {year} {grand_prix} ({session_type}) | "
                        f"Driver: {payload['driver']} | Lap: {payload['lap_number']} | "
                        f"Speed: {payload['telemetry']['speed']} km/h"
                    )

            producer.flush()
            if STREAM_DELAY > 0:
                time.sleep(STREAM_DELAY)

        if aborted:
            break

        lap_summaries = dataframe.attrs.get("lap_summaries") or []
        if lap_summaries:
            for summary in lap_summaries:
                lap_payload = _build_lap_time_payload(summary, year, grand_prix, session_type)
                producer.send(KAFKA_TOPIC, key=lap_payload["driver"], value=lap_payload)
            producer.flush()

    if aborted:
        logger.info(
            f"Stream {year} {grand_prix} ({session_type}) dihentikan karena ada permintaan filter baru."
        )
        return sent_count

    if sent_count == 0:
        logger.warning(
            f"Tidak ada titik baru untuk {year} {grand_prix} ({session_type})."
        )

    session_info = {
        "year": year,
        "grand_prix": grand_prix,
        "session": session_type,
    }
    for driver in drivers:
        producer.send(
            KAFKA_TOPIC,
            key=driver,
            value={
                "event_type": "session_complete",
                "race_info": session_info,
                "driver": driver,
                "max_laps": max_laps,
            },
        )
    producer.flush()
    logger.info(
        f"Selesai mengirim {sent_count} titik untuk {year} {grand_prix} ({session_type})."
    )
    return sent_count


def listen_for_requests(
    consumer: KafkaConsumer,
    requests: queue.Queue,
    stop_event: threading.Event,
) -> None:
    try:
        while not stop_event.is_set():
            records = consumer.poll(timeout_ms=1000)
            for messages in records.values():
                for message in messages:
                    requests.put(message.value)
    except Exception as error:
        logger.exception("Kafka control listener berhenti.")
        requests.put(error)
    finally:
        consumer.close()


def run_producer():
    producer = create_kafka_producer(KAFKA_BOOTSTRAP_SERVERS)
    control_consumer = create_control_consumer(
        KAFKA_BOOTSTRAP_SERVERS,
        KAFKA_CONTROL_TOPIC,
    )
    requests = queue.Queue()
    while not control_consumer.assignment():
        records = control_consumer.poll(timeout_ms=1000)
        for messages in records.values():
            for message in messages:
                requests.put(message.value)

    stop_event = threading.Event()
    listener = threading.Thread(
        target=listen_for_requests,
        args=(control_consumer, requests, stop_event),
        daemon=True,
    )
    listener.start()
    total_sent = 0

    logger.info("Producer siap dan menunggu pilihan balapan dari dashboard.")
    try:
        while True:
            request = requests.get()
            while not requests.empty():
                request = requests.get_nowait()
            if isinstance(request, Exception):
                raise RuntimeError("Listener Kafka control gagal.") from request

            try:
                total_sent += stream_request(
                    producer,
                    request,
                    should_abort=lambda: not requests.empty(),
                )
            except Exception:
                logger.exception(
                    "Gagal memproses permintaan sesi balapan: %s", request
                )
    except KeyboardInterrupt:
        logger.info("Producer dihentikan secara manual (Ctrl+C).")
    finally:
        stop_event.set()
        listener.join(timeout=5)
        producer.flush()
        producer.close()
        logger.info(f"Producer ditutup. Total seluruh pesan terkirim: {total_sent}")


if __name__ == "__main__":
    run_producer()