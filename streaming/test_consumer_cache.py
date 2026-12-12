import unittest

import unittest
from unittest.mock import patch

from streaming.consumer_etl import (
    connect_mongodb,
    process_message_batch,
    save_session_completion,
)


class FakeCacheCollection:
    def __init__(self):
        self.args = None
        self.kwargs = None

    def update_one(self, query, update, **kwargs):
        self.args = (query, update)
        self.kwargs = kwargs


class FakeDatabase:
    def __init__(self, collection):
        self.collection = collection

    def __getitem__(self, name):
        return self.collection


class SaveCompletionMarkerTests(unittest.TestCase):
    def test_saves_a_completion_marker_by_session_and_driver(self):
        cache_collection = FakeCacheCollection()
        telemetry_collection = type(
            "TelemetryCollection",
            (),
            {"database": FakeDatabase(cache_collection)},
        )()
        payload = {
            "race_info": {
                "year": 2024,
                "grand_prix": "Monza",
                "session": "R",
            },
            "driver": "ver",
            "max_laps": 5,
        }

        save_session_completion(telemetry_collection, payload)

        query, update = cache_collection.args
        self.assertEqual(query, {"session_id": "2024_monza_r", "driver_code": "VER"})
        self.assertEqual(update["$max"], {"max_laps": 5})
        self.assertIn("completed_at", update["$set"])
        self.assertTrue(cache_collection.kwargs["upsert"])

    def test_batches_telemetry_inserts_before_session_completion(self):
        cache_collection = FakeCacheCollection()
        inserted_batches = []

        class FakeTelemetryCollection:
            def __init__(self):
                self.database = FakeDatabase(cache_collection)

            def insert_many(self, docs, ordered=False):
                inserted_batches.append((list(docs), ordered))
                return type("InsertManyResult", (), {"inserted_ids": list(range(len(docs)))})()

        telemetry_msg = {
            "timestamp": "2024-09-01T13:00:00+00:00",
            "race_info": {"year": 2024, "grand_prix": "Monza", "session": "R"},
            "driver": "VER",
            "team": "Red Bull",
            "lap_number": 1,
            "compound": "SOFT",
            "tyre_life": 1,
            "session_time_sec": 1.0,
            "telemetry": {"speed": 250, "throttle": 100, "brake": False, "gear": 6, "rpm": 11000},
        }
        complete_msg = {
            "event_type": "session_complete",
            "race_info": {"year": 2024, "grand_prix": "Monza", "session": "R"},
            "driver": "VER",
            "max_laps": 5,
        }

        total = process_message_batch(
            FakeTelemetryCollection(),
            [telemetry_msg, telemetry_msg, complete_msg],
            processed_count=0,
        )

        self.assertEqual(total, 2)
        self.assertEqual(len(inserted_batches), 1)
        self.assertEqual(len(inserted_batches[0][0]), 2)
        self.assertFalse(inserted_batches[0][1])
        self.assertEqual(cache_collection.args[0]["driver_code"], "VER")

    def test_connect_mongodb_skips_index_creation_when_key_already_indexed(self):
        class FakeStreamCache:
            def __init__(self):
                self.create_index_called = False

            def index_information(self):
                return {
                    "idx_stream_cache_session_driver": {
                        "key": [("session_id", 1), ("driver_code", 1)],
                        "unique": True,
                    }
                }

            def create_index(self, *args, **kwargs):
                self.create_index_called = True

        stream_cache = FakeStreamCache()
        fake_db = {"telemetry_live": object(), "stream_cache": stream_cache}

        class FakeClient:
            def __init__(self):
                self.admin = type("Admin", (), {"command": lambda *a, **kw: {"ok": 1}})()

            def __getitem__(self, name):
                return fake_db

        with patch("streaming.consumer_etl.MongoClient", return_value=FakeClient()):
            _, collection = connect_mongodb()

        self.assertIs(collection, fake_db["telemetry_live"])
        self.assertFalse(stream_cache.create_index_called)


if __name__ == "__main__":
    unittest.main()
