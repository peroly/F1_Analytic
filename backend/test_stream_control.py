import unittest
from unittest.mock import patch

from fastapi import HTTPException

from backend.routers.stream_control import StreamFilterRequest, apply_stream_filter


class FakeCollection:
    def __init__(self, cached_laps_by_driver):
        self.cached_laps_by_driver = cached_laps_by_driver

    def find_one(self, query, projection):
        driver = query["driver_code"]
        if driver not in self.cached_laps_by_driver:
            return None
        return {"max_laps": self.cached_laps_by_driver[driver]}


class FakeDatabase:
    def __init__(self, collection):
        self.collection = collection

    def __getitem__(self, name):
        return self.collection


class FakeKafkaProducer:
    def __init__(self):
        self.sent = []

    def send(self, topic, value):
        self.sent.append((topic, value))

    def flush(self):
        pass


class ApplyStreamFilterTests(unittest.TestCase):
    def setUp(self):
        self.payload = StreamFilterRequest(
            filtered_year=2024,
            grand_prix="Monza",
            session="R",
            drivers=["VER", "LEC"],
            max_laps=5,
        )

    def test_sends_only_drivers_missing_from_local_database(self):
        producer = FakeKafkaProducer()
        collection = FakeCollection({"VER": 5})
        with (
            patch(
                "backend.routers.stream_control.get_database",
                return_value=FakeDatabase(collection),
            ),
            patch(
                "backend.routers.stream_control.get_control_producer",
                return_value=producer,
            ),
        ):
            result = apply_stream_filter(self.payload)

        self.assertEqual(result["status"], "applied")
        self.assertEqual(result["filter"]["drivers"], ["LEC"])
        self.assertEqual(result["filter"]["start_laps"], {"LEC": 1})
        self.assertEqual(result["cached_drivers"], ["VER"])
        self.assertEqual(len(producer.sent), 1)

    def test_does_not_enqueue_a_fully_cached_selection(self):
        collection = FakeCollection({"VER": 5, "LEC": 5})
        with (
            patch(
                "backend.routers.stream_control.get_database",
                return_value=FakeDatabase(collection),
            ),
            patch(
                "backend.routers.stream_control.get_control_producer"
            ) as get_producer,
        ):
            result = apply_stream_filter(self.payload)

        self.assertEqual(result["status"], "cached")
        get_producer.assert_not_called()

    def test_resumes_after_the_last_cached_lap(self):
        producer = FakeKafkaProducer()
        collection = FakeCollection({"VER": 2})
        with (
            patch(
                "backend.routers.stream_control.get_database",
                return_value=FakeDatabase(collection),
            ),
            patch(
                "backend.routers.stream_control.get_control_producer",
                return_value=producer,
            ),
        ):
            result = apply_stream_filter(self.payload)

        self.assertEqual(result["filter"]["drivers"], ["VER", "LEC"])
        self.assertEqual(
            result["filter"]["start_laps"],
            {"VER": 3, "LEC": 1},
        )

    def test_reports_mongodb_error_distinctly_from_kafka_error(self):
        class FailingCollection:
            def find_one(self, query, projection):
                raise RuntimeError("Authentication failed.")

        with (
            patch(
                "backend.routers.stream_control.get_database",
                return_value=FakeDatabase(FailingCollection()),
            ),
            patch(
                "backend.routers.stream_control.get_control_producer"
            ) as get_producer,
        ):
            with self.assertRaises(HTTPException) as ctx:
                apply_stream_filter(self.payload)

        self.assertEqual(ctx.exception.status_code, 500)
        self.assertIn("MongoDB", ctx.exception.detail)
        get_producer.assert_not_called()

    def test_reports_kafka_error_when_producer_fails(self):
        collection = FakeCollection({})
        with (
            patch(
                "backend.routers.stream_control.get_database",
                return_value=FakeDatabase(collection),
            ),
            patch(
                "backend.routers.stream_control.get_control_producer",
                side_effect=RuntimeError("NoBrokersAvailable"),
            ),
        ):
            with self.assertRaises(HTTPException) as ctx:
                apply_stream_filter(self.payload)

        self.assertEqual(ctx.exception.status_code, 500)
        self.assertIn("Kafka", ctx.exception.detail)


if __name__ == "__main__":
    unittest.main()
