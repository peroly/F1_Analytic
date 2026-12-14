import json
import logging
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import kafka.errors as kafka_errors
from kafka import KafkaConsumer
from pymongo import MongoClient
from pymongo.errors import PyMongoError
from dotenv import load_dotenv

load_dotenv()

CURRENT_DIR = Path(__file__).resolve().parent
if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from cleaner import clean_lap_time_data, clean_telemetry_data

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("F1-ETL-Consumer")

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_TOPIC = os.getenv("KAFKA_TOPIC", "f1-telemetry-live")
KAFKA_GROUP_ID = os.getenv("KAFKA_GROUP_ID", "f1-etl-mongo-group")
AUTO_OFFSET_RESET = os.getenv("KAFKA_OFFSET_RESET", "latest")

MONGO_URI = os.getenv(
    "MONGO_URI",
    "mongodb://f1_app_user:f1banjutjaya@localhost:27017/f1_analytics?authSource=f1_analytics",
)
MONGO_DB_NAME = os.getenv("MONGO_DB", "f1_analytics")
MONGO_COLLECTION_NAME = os.getenv("MONGO_COLLECTION", "telemetry_live")


def create_kafka_consumer(servers: str, topic: str, retries: int = 10, delay: int = 3) -> KafkaConsumer:
    for attempt in range(1, retries + 1):
        try:
            consumer = KafkaConsumer(
                topic,
                bootstrap_servers=servers.split(","),
                group_id=KAFKA_GROUP_ID,
                auto_offset_reset=AUTO_OFFSET_RESET,
                enable_auto_commit=True,
                value_deserializer=lambda v: json.loads(v.decode("utf-8")),
            )
            logger.info(f"Terhubung ke Kafka Broker ({servers}) | Topic: '{topic}'")
            return consumer
        except (kafka_errors.KafkaError, Exception) as e:
            logger.warning(
                f"Kafka belum siap ({e}) - percobaan {attempt}/{retries}. Menunggu {delay} detik..."
            )
            time.sleep(delay)
    raise RuntimeError(f"Gagal terhubung ke Kafka di {servers} setelah {retries} percobaan.")


def connect_mongodb():
    client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
    client.admin.command("ping")
    db = client[MONGO_DB_NAME]
    collection = db[MONGO_COLLECTION_NAME]
    existing_indexes = db["stream_cache"].index_information()
    has_session_driver_index = any(
        idx.get("key") == [("session_id", 1), ("driver_code", 1)]
        for idx in existing_indexes.values()
    )
    if not has_session_driver_index:
        db["stream_cache"].create_index(
            [("session_id", 1), ("driver_code", 1)],
            unique=True,
            name="idx_stream_cache_session_driver",
        )
    logger.info(f"Terhubung ke MongoDB -> {MONGO_DB_NAME}.{MONGO_COLLECTION_NAME}")
    return client, collection


def save_session_completion(collection, payload: dict) -> None:
    race_info = payload["race_info"]
    grand_prix = str(race_info["grand_prix"]).strip()
    session_id = (
        f"{int(race_info['year'])}_"
        f"{grand_prix.lower().replace(' ', '_')}_"
        f"{str(race_info['session']).strip().lower()}"
    )
    collection.database["stream_cache"].update_one(
        {
            "session_id": session_id,
            "driver_code": str(payload["driver"]).strip().upper(),
        },
        {
            "$max": {"max_laps": int(payload["max_laps"])},
            "$set": {"completed_at": datetime.now(timezone.utc)},
        },
        upsert=True,
    )


def _flush_telemetry_batch(collection, docs_batch: list[dict]) -> int:
    if not docs_batch:
        return 0
    try:
        result = collection.insert_many(docs_batch, ordered=False)
        return len(result.inserted_ids)
    except PyMongoError as db_err:
        logger.error(f"Gagal menyimpan batch dokumen ke MongoDB: {db_err}")
        return 0


def process_message_batch(collection, raw_messages: list, processed_count: int) -> int:
    pending_docs: list[dict] = []
    pending_lap_docs: list[dict] = []
    last_doc: dict | None = None

    def flush_pending() -> None:
        nonlocal processed_count, pending_docs, pending_lap_docs
        if pending_docs:
            prev_bucket = processed_count // 25
            inserted = _flush_telemetry_batch(collection, pending_docs)
            processed_count += inserted
            if inserted > 0 and processed_count // 25 > prev_bucket and last_doc is not None:
                meta = last_doc["metadata"]
                logger.info(
                    f"[{processed_count} tersimpan] Session: {meta['session_id']} | "
                    f"Driver: {meta['driver_code']} | Lap: {last_doc['lap_number']} | "
                    f"Speed: {last_doc['speed']} km/h"
                )
            pending_docs = []

        if pending_lap_docs:
            lap_collection = collection.database["lap_times"]
            inserted_laps = _flush_telemetry_batch(lap_collection, pending_lap_docs)
            if inserted_laps > 0:
                logger.info(f"[{inserted_laps} lap_times tersimpan]")
            pending_lap_docs = []

    for raw_payload in raw_messages:
        if not isinstance(raw_payload, dict):
            logger.warning("Pesan dilewati karena payload bukan dict.")
            continue

        event_type = raw_payload.get("event_type")
        if event_type == "session_complete":
            flush_pending()
            try:
                save_session_completion(collection, raw_payload)
            except PyMongoError as db_err:
                logger.error(f"Gagal menyimpan status cache sesi: {db_err}")
            continue

        if event_type == "lap_time":
            cleaned_lap = clean_lap_time_data(raw_payload)
            if cleaned_lap is None:
                logger.warning("Pesan lap_time dilewati karena tidak valid.")
                continue
            pending_lap_docs.append(cleaned_lap)
            continue

        cleaned_doc = clean_telemetry_data(raw_payload)
        if cleaned_doc is None:
            logger.warning("Pesan dilewati karena format payload tidak valid.")
            continue

        pending_docs.append(cleaned_doc)
        last_doc = cleaned_doc

    flush_pending()
    return processed_count


def run_etl_consumer():
    mongo_client, collection = connect_mongodb()
    consumer = create_kafka_consumer(KAFKA_BOOTSTRAP_SERVERS, KAFKA_TOPIC)

    logger.info("Menunggu aliran data telemetri dari Kafka (Tekan Ctrl+C untuk berhenti)...")
    processed_count = 0

    try:
        while True:
            records = consumer.poll(timeout_ms=100, max_records=100)
            if not records:
                continue
            raw_messages = [
                message.value
                for messages in records.values()
                for message in messages
            ]
            processed_count = process_message_batch(collection, raw_messages, processed_count)

    except KeyboardInterrupt:
        logger.info("ETL Consumer dihentikan secara manual oleh pengguna (Ctrl+C).")
    finally:
        consumer.close()
        mongo_client.close()
        logger.info(f"ETL Consumer selesai. Total dokumen tersimpan ke MongoDB: {processed_count}")

if __name__ == "__main__":
    run_etl_consumer()