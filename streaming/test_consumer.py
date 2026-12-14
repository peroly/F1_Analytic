import json
import os
from kafka import KafkaConsumer

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_TOPIC = os.getenv("KAFKA_TOPIC", "f1-telemetry-live")

def run_consumer():
    """Listener manual untuk inspeksi isi topic tanpa side effect saat import."""
    consumer = KafkaConsumer(
        KAFKA_TOPIC,
        bootstrap_servers=KAFKA_BOOTSTRAP_SERVERS.split(","),
        auto_offset_reset="latest",
        value_deserializer=lambda m: json.loads(m.decode("utf-8")),
    )

    print(f"Mendengarkan pesan dari topik '{KAFKA_TOPIC}' di {KAFKA_BOOTSTRAP_SERVERS}...")
    for message in consumer:
        data = message.value
        key = message.key.decode("utf-8") if message.key else "-"

        if not isinstance(data, dict):
            print(f"[SKIP] Key={key} | Payload bukan JSON object: {data}")
            continue

        if data.get("event_type") == "session_complete":
            race_info = data.get("race_info") or {}
            print(
                f"[SELESAI] Key={key} | "
                f"{race_info.get('year')} {race_info.get('grand_prix')} ({race_info.get('session')}) | "
                f"Driver={data.get('driver')} | Max Laps={data.get('max_laps')}"
            )
            continue

        if data.get("event_type") == "lap_time":
            print(
                f"[LAP] Key={key} | Lap {data.get('lap_number')} | "
                f"LapTime={data.get('lap_time_sec')}s"
            )
            continue

        tel = data.get("telemetry")
        if "lap_number" not in data or not isinstance(tel, dict):
            print(f"[SKIP] Key={key} | Format pesan tidak dikenali: {data}")
            continue

        print(
            f"[TERIMA] Key={key} | "
            f"Lap {data['lap_number']} | "
            f"Speed={tel.get('speed')} km/h | "
            f"Throttle={tel.get('throttle')}% | "
            f"Brake={tel.get('brake')}"
        )


if __name__ == "__main__":
    run_consumer()
