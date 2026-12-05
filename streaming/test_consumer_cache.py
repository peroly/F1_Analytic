import unittest

from streaming.consumer_etl import save_session_completion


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


if __name__ == "__main__":
    unittest.main()
