import json
import logging
import os
import time
from datetime import datetime, timezone

import fastf1
import pandas as pd
import kafka.errors as kafka_errors
from kafka import KafkaProducer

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

# Jeda antar pesan (detik). Gunakan 0.02 - 0.05 saat mengisi data awal (seeding),
# atau 0.25 - 0.5 saat simulasi live demo di dashboard.
STREAM_DELAY = float(os.getenv("STREAM_DELAY", "0.05"))

# Batas lap opsional (kosongkan / None agar mengambil SEMUA lap)
_raw_max_laps = os.getenv("MAX_LAPS", "").strip()
MAX_LAPS = int(_raw_max_laps) if _raw_max_laps.isdigit() else None

# Daftar sesi balapan yang akan di-stream ke pipeline (bisa ditambah sesuai kebutuhan)
RACES_TO_STREAM = [
    {"year": 2024, "grand_prix": "Monza", "session": "R"},
    {"year": 2025, "grand_prix": "Monza", "session": "R"},
    {"year": 2026, "grand_prix": "Singapore", "session": "R"},
]

# Aktifkan cache lokal FastF1
os.makedirs("./cache", exist_ok=True)
fastf1.Cache.enable_cache("./cache")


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


def sanitize_value(val):
    """Mengonversi tipe data NumPy/Pandas ke tipe bawaan Python agar aman di-JSON-kan."""
    if pd.isna(val):
        return None
    return val.item() if hasattr(val, "item") else val


def extract_all_drivers_telemetry(year: int, grand_prix: str, session_type: str, max_laps: int | None = None) -> pd.DataFrame:
    """Mengekstrak telemetri seluruh pembalap pada sesi balapan tertentu."""
    logger.info(f"Memuat sesi FastF1: {year} {grand_prix} ({session_type})...")
    session = fastf1.get_session(year, grand_prix, session_type)
    session.load(telemetry=True, laps=True, weather=False, messages=False)

    # Ambil otomatis kode seluruh pembalap yang berpartisipasi di sesi ini
    all_drivers = [
        session.get_driver(drv_num)["Abbreviation"]
        for drv_num in session.drivers
        if session.get_driver(drv_num)["Abbreviation"]
    ]
    logger.info(f"Ditemukan {len(all_drivers)} pembalap: {', '.join(all_drivers)}")

    all_frames = []
    for drv in all_drivers:
        drv_laps = session.laps.pick_drivers(drv)
        if drv_laps.empty:
            continue

        if max_laps is not None:
            drv_laps = drv_laps[drv_laps["LapNumber"] <= max_laps]

        for _, lap in drv_laps.iterrows():
            try:
                tel = lap.get_telemetry()
                if tel.empty:
                    continue

                # Downsampling iloc[::3] (~0.75s) menjaga grafik halus sekaligus ringan untuk 20 pembalap
                tel_sampled = tel.iloc[::3].copy()
                tel_sampled["Driver"] = drv
                tel_sampled["Team"] = sanitize_value(lap["Team"])
                tel_sampled["LapNumber"] = sanitize_value(lap["LapNumber"])
                tel_sampled["Compound"] = sanitize_value(lap["Compound"])
                tel_sampled["TyreLife"] = sanitize_value(lap["TyreLife"])
                tel_sampled["SessionTimeSec"] = tel_sampled["SessionTime"].dt.total_seconds()
                all_frames.append(tel_sampled)
            except Exception:
                continue

    if not all_frames:
        return pd.DataFrame()

    combined = pd.concat(all_frames, ignore_index=True)
    # Urutkan berdasarkan waktu balapan agar semua mobil bergerak serentak seperti balapan asli
    return combined.sort_values("SessionTimeSec").reset_index(drop=True)


def run_producer():
    producer = create_kafka_producer(KAFKA_BOOTSTRAP_SERVERS)
    total_sent = 0

    try:
        for race in RACES_TO_STREAM:
            year = race["year"]
            gp = race["grand_prix"]
            sess = race["session"]

            df = extract_all_drivers_telemetry(year, gp, sess, max_laps=MAX_LAPS)
            if df.empty:
                logger.warning(f"Data kosong untuk {year} {gp} ({sess}), melewati...")
                continue

            logger.info(f"Mulai mengirim {len(df)} titik telemetri untuk {year} {gp} ({sess})...")
            for idx, row in df.iterrows():
                payload = {
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "race_info": {
                        "year": year,
                        "grand_prix": gp,
                        "session": sess,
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

                producer.send(KAFKA_TOPIC, key=payload["driver"], value=payload)
                total_sent += 1

                if total_sent % 100 == 0:
                    logger.info(
                        f"[{total_sent} terkirim] {year} {gp} ({sess}) | "
                        f"Driver: {payload['driver']} | Lap: {payload['lap_number']} | "
                        f"Speed: {payload['telemetry']['speed']} km/h"
                    )

                time.sleep(STREAM_DELAY)

            producer.flush()
            logger.info(f"Selesai mengirim seluruh data untuk {year} {gp} ({sess}).")

    except KeyboardInterrupt:
        logger.info("Producer dihentikan secara manual (Ctrl+C).")
    finally:
        producer.flush()
        producer.close()
        logger.info(f"Producer ditutup. Total seluruh pesan terkirim: {total_sent}")


if __name__ == "__main__":
    run_producer()