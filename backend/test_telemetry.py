import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import HTTPException

from backend.routers.telementry import get_latest_telemetry


class FakeCursor:
    def __init__(self, records):
        self.records = list(records)
        self.sort_args = None
        self.limit_arg = None

    def sort(self, field, direction):
        self.sort_args = (field, direction)
        self.records.sort(
            key=lambda item: item[field],
            reverse=(direction == -1),
        )
        return self

    def limit(self, count):
        self.limit_arg = count
        self.records = self.records[:count]
        return self

    def __iter__(self):
        return iter(self.records)


class FakeCollection:
    def __init__(self, records):
        self.records = records
        self.last_query = None
        self.last_cursor = None

    def find(self, query, projection):
        self.last_query = query
        self.last_cursor = FakeCursor(self.records)
        return self.last_cursor


class FakeDatabase:
    def __init__(self, collection):
        self.collection = collection

    def __getitem__(self, name):
        return self.collection


class TelemetryIncrementalTests(unittest.TestCase):
    def test_since_ts_queries_ascending_with_gte_filter(self):
        records = [
            {"timestamp": datetime(2026, 12, 12, 9, 0, 1, tzinfo=timezone.utc), "speed": 210},
            {"timestamp": datetime(2026, 12, 12, 9, 0, 2, tzinfo=timezone.utc), "speed": 220},
        ]
        collection = FakeCollection(records)

        with patch(
            "backend.routers.telementry.get_database",
            return_value=FakeDatabase(collection),
        ):
            result = get_latest_telemetry(
                year=2024,
                grand_prix="Monza",
                session="R",
                drivers="VER",
                lap_number=None,
                max_lap=5,
                since_ts="2026-12-12T09:00:01Z",
                limit=100,
            )

        self.assertEqual(result["count"], 2)
        self.assertEqual(
            collection.last_query["timestamp"],
            {"$gte": datetime(2026, 12, 12, 9, 0, 1, tzinfo=timezone.utc)},
        )
        self.assertEqual(collection.last_cursor.sort_args, ("timestamp", 1))

    def test_invalid_since_ts_raises_422(self):
        collection = FakeCollection([])
        with patch(
            "backend.routers.telementry.get_database",
            return_value=FakeDatabase(collection),
        ):
            with self.assertRaises(HTTPException) as ctx:
                get_latest_telemetry(
                    year=2024,
                    grand_prix="Monza",
                    session="R",
                    drivers="VER",
                    lap_number=None,
                    max_lap=5,
                    since_ts="not-a-timestamp",
                    limit=100,
                )

        self.assertEqual(ctx.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
