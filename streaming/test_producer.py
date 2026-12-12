import unittest
from unittest.mock import patch

import pandas as pd

from streaming.producer import (
    extract_all_drivers_telemetry,
    iter_telemetry_by_lap,
    stream_request,
)


class FakeLap:
    def __init__(self, driver, lap_number):
        self.values = {
            "Team": f"{driver} Team",
            "LapNumber": lap_number,
            "Compound": "SOFT",
            "TyreLife": lap_number,
        }

    def __getitem__(self, key):
        return self.values[key]

    def get(self, key, default=None):
        return self.values.get(key, default)

    def get_telemetry(self):
        return pd.DataFrame(
            {
                "SessionTime": pd.to_timedelta(["0s", "1s", "2s", "3s", "4s", "5s"]),
                "Speed": [100, 110, 120, 130, 140, 150],
                "RPM": [8000, 8100, 8200, 8300, 8400, 8500],
                "nGear": [3, 4, 4, 5, 5, 6],
                "Throttle": [50, 60, 70, 80, 90, 100],
                "Brake": [False, False, False, True, True, False],
                "DRS": [0, 0, 0, 1, 1, 1],
                "Distance": [0, 10, 20, 30, 40, 50],
                "X": [0, 1, 2, 3, 4, 5],
                "Y": [0, 1, 2, 3, 4, 5],
                "Z": [0, 1, 2, 3, 4, 5],
            }
        )


class FakeLapCollection:
    def __init__(self, laps):
        self.laps = laps

    @property
    def empty(self):
        return not self.laps

    def __getitem__(self, key):
        if isinstance(key, str) and key == "LapNumber":
            return pd.Series([lap["LapNumber"] for lap in self.laps])
        selected = [
            lap
            for lap, keep in zip(self.laps, key.tolist())
            if keep
        ]
        return FakeLapCollection(selected)

    def iterrows(self):
        return iter(enumerate(self.laps))


class FakeSessionLaps:
    def __init__(self):
        self.by_driver = {
            "VER": [FakeLap("VER", 1), FakeLap("VER", 2)],
            "LEC": [FakeLap("LEC", 1), FakeLap("LEC", 2)],
        }

    def pick_drivers(self, driver):
        return FakeLapCollection(self.by_driver[driver])


class FakeSession:
    drivers = [1, 2]

    def __init__(self):
        self.laps = FakeSessionLaps()

    def load(self, **kwargs):
        pass

    def get_driver(self, number):
        return {"Abbreviation": {1: "VER", 2: "LEC"}[number]}


class FakeProducer:
    def __init__(self):
        self.messages = []
        self.flush_count = 0

    def send(self, topic, key, value):
        self.messages.append((topic, key, value))

    def flush(self):
        self.flush_count += 1


class ExtractTelemetryTests(unittest.TestCase):
    def test_extracts_only_selected_driver_and_lap_limit(self):
        session = FakeSession()
        with patch("streaming.producer.fastf1.get_session", return_value=session):
            result = extract_all_drivers_telemetry(
                2024,
                "Monza",
                "R",
                max_laps=1,
                drivers=["ver"],
            )

        self.assertEqual(set(result["Driver"]), {"VER"})
        self.assertEqual(set(result["LapNumber"]), {1})
        self.assertEqual(len(result), 2)

    def test_rejects_driver_not_in_session(self):
        with patch(
            "streaming.producer.fastf1.get_session",
            return_value=FakeSession(),
        ):
            with self.assertRaisesRegex(ValueError, "NOT_A_DRIVER"):
                extract_all_drivers_telemetry(
                    2024,
                    "Monza",
                    "R",
                    drivers=["NOT_A_DRIVER"],
                )

    def test_extracts_only_laps_after_cached_range(self):
        session = FakeSession()
        with patch("streaming.producer.fastf1.get_session", return_value=session):
            result = extract_all_drivers_telemetry(
                2024,
                "Monza",
                "R",
                max_laps=2,
                drivers=["VER"],
                start_laps={"VER": 2},
            )

        self.assertEqual(set(result["LapNumber"]), {2})

    def test_iter_telemetry_by_lap_yields_laps_sequentially(self):
        session = FakeSession()
        with patch("streaming.producer.fastf1.get_session", return_value=session):
            batches = list(
                iter_telemetry_by_lap(
                    2024,
                    "Monza",
                    "R",
                    max_laps=2,
                    drivers=["VER", "LEC"],
                )
            )

        self.assertEqual([lap_num for lap_num, _ in batches], [1, 2])
        self.assertEqual(set(batches[0][1]["Driver"]), {"VER", "LEC"})
        self.assertEqual(set(batches[0][1]["LapNumber"]), {1})
        self.assertEqual(set(batches[1][1]["LapNumber"]), {2})

    def test_stream_request_emits_completion_markers(self):
        producer = FakeProducer()
        dataframe = pd.DataFrame(
            [
                {
                    "Driver": "VER",
                    "Team": "Red Bull",
                    "LapNumber": 1,
                    "Compound": "SOFT",
                    "TyreLife": 1,
                    "SessionTimeSec": 1.0,
                    "LapTimeSec": 0.0,
                    "Speed": 200,
                    "RPM": 10000,
                    "nGear": 6,
                    "Throttle": 80,
                    "Brake": False,
                    "DRS": 1,
                    "Distance": 10,
                    "X": 1,
                    "Y": 2,
                    "Z": 0,
                }
            ]
        )
        request = {
            "filtered_year": 2024,
            "grand_prix": "Monza",
            "session": "R",
            "drivers": ["VER"],
            "max_laps": 5,
        }

        with (
            patch(
                "streaming.producer.iter_telemetry_by_lap",
                return_value=iter([(1, dataframe)]),
            ),
            patch("streaming.producer.time.sleep"),
        ):
            sent_count = stream_request(producer, request)

        self.assertEqual(sent_count, 1)
        self.assertEqual(producer.messages[-1][2]["event_type"], "session_complete")
        self.assertEqual(producer.messages[-1][2]["max_laps"], 5)
        self.assertEqual(producer.flush_count, 2)

    def test_stream_request_batches_same_tick_across_drivers(self):
        producer = FakeProducer()
        dataframe = pd.DataFrame(
            [
                {
                    "Driver": "VER",
                    "Team": "Red Bull",
                    "LapNumber": 1,
                    "Compound": "SOFT",
                    "TyreLife": 1,
                    "SessionTimeSec": 1.0,
                    "LapTimeSec": 0.0,
                    "Speed": 200,
                    "RPM": 10000,
                    "nGear": 6,
                    "Throttle": 80,
                    "Brake": False,
                    "DRS": 1,
                    "Distance": 10,
                    "X": 1,
                    "Y": 2,
                    "Z": 0,
                },
                {
                    "Driver": "LEC",
                    "Team": "Ferrari",
                    "LapNumber": 1,
                    "Compound": "SOFT",
                    "TyreLife": 1,
                    "SessionTimeSec": 2.0,
                    "LapTimeSec": 0.2,
                    "Speed": 198,
                    "RPM": 9900,
                    "nGear": 6,
                    "Throttle": 78,
                    "Brake": False,
                    "DRS": 1,
                    "Distance": 12,
                    "X": 1,
                    "Y": 2,
                    "Z": 0,
                },
            ]
        )
        request = {
            "filtered_year": 2024,
            "grand_prix": "Monza",
            "session": "R",
            "drivers": ["VER", "LEC"],
            "max_laps": 1,
        }

        with (
            patch(
                "streaming.producer.iter_telemetry_by_lap",
                return_value=iter([(1, dataframe)]),
            ),
            patch("streaming.producer.STREAM_DELAY", 0.03),
            patch("streaming.producer.time.sleep") as mock_sleep,
        ):
            sent_count = stream_request(producer, request)

        self.assertEqual(sent_count, 2)
        self.assertEqual(mock_sleep.call_count, 1)
        self.assertEqual(producer.flush_count, 2)

    def test_stream_request_aborts_without_completion_marker(self):
        producer = FakeProducer()
        dataframe = pd.DataFrame(
            [
                {
                    "Driver": "VER",
                    "Team": "Red Bull",
                    "LapNumber": 1,
                    "Compound": "SOFT",
                    "TyreLife": 1,
                    "SessionTimeSec": 1.0,
                    "LapTimeSec": 0.0,
                    "Speed": 200,
                    "RPM": 10000,
                    "nGear": 6,
                    "Throttle": 80,
                    "Brake": False,
                    "DRS": 1,
                    "Distance": 10,
                    "X": 1,
                    "Y": 2,
                    "Z": 0,
                }
            ]
        )
        request = {
            "filtered_year": 2024,
            "grand_prix": "Monza",
            "session": "R",
            "drivers": ["VER"],
            "max_laps": 5,
        }

        with patch(
            "streaming.producer.iter_telemetry_by_lap",
            return_value=iter([(1, dataframe)]),
        ):
            sent_count = stream_request(producer, request, should_abort=lambda: True)

        self.assertEqual(sent_count, 0)
        self.assertEqual(producer.messages, [])


if __name__ == "__main__":
    unittest.main()
