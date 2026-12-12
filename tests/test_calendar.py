import json
import math
import unittest
from importlib.resources import files

from money_forecast import (
    calendar_features,
    calendar_forecast_from_ledger,
    evaluate_calendar_trees,
    predict_calendar_cash_flow,
)


class CalendarForecastTests(unittest.TestCase):
    def test_exported_trees_match_native_lightgbm(self):
        features = [
            1, 11, 0.530490898151316, 0.46528792043698314, 0.12563028679966498,
            0.13981100244210332, 0.6666666666666666, 0.5651498885126764,
            0.43485011148732355, 0.15254297275934076, 0.16760378938923826,
            0.8333333333333334, 0.5812996236565484, 0.5665113315951537,
            0.07398511142833544, 0.20944397909465218, 0.6666666666666666,
            0.18189068343498932, 0.12563028679966498, -0.11191203709165565,
        ]
        native = {
            "median": 0.036951216237313574,
            "low": -0.10857777395635695,
            "high": 0.19689172032163244,
        }
        with files("money_forecast").joinpath("trees.json").open(encoding="utf-8") as f:
            trees = json.load(f)
        for key, expected in native.items():
            with self.subTest(key=key):
                actual = evaluate_calendar_trees(trees[key], features)
                self.assertLess(abs(actual - expected), 1e-12)

    def test_missing_lags_in_direct_prediction(self):
        result = predict_calendar_cash_flow([{"income": 1000, "spending": 200}], 5, 1)
        self.assertAlmostEqual(result["value"], 44.59533210686783)
        self.assertAlmostEqual(result["low"], -323.5224798247747)
        self.assertAlmostEqual(result["high"], 339.17830679505335)

    def test_month_lead_and_zero_movement(self):
        history = [{"income": 60, "spending": 40} for _ in range(4)]
        result = calendar_features(history, 2, 1)
        self.assertEqual(result["scale"], 100)
        self.assertEqual(len(result["features"]), 20)
        self.assertEqual(result["features"][:4], [1, 2, 0.6, 0.4000000000000001])
        output = predict_calendar_cash_flow(history, 2, 1)
        self.assertLessEqual(output["low"], output["value"])
        self.assertLessEqual(output["value"], output["high"])
        zeros = [{"income": 0, "spending": 0} for _ in range(4)]
        self.assertEqual(
            predict_calendar_cash_flow(zeros, 2, 1), {"value": 0, "low": 0, "high": 0}
        )

    def test_ledger_ignores_transfers_and_future_posts_and_keeps_signed_history(self):
        rows = [
            {"date": "2026-07-15", "amount": -132, "category": "Shopping"},
            {"date": "2026-08-16", "amount": 500, "category": "Income"},
            {"date": "2026-09-16", "amount": -260, "category": "Shopping"},
            {"date": "2026-10-16", "amount": -220, "category": "Shopping"},
            {"date": "2026-11-16", "amount": -200, "category": "Shopping"},
            {"date": "2026-12-28", "amount": -80, "category": "Shopping"},
        ]
        as_of = "2026-12-28"
        base = calendar_forecast_from_ledger(rows, as_of, "USD")
        ignored = [
            {"date": "2026-07-17", "amount": 10000, "category": "Transfer"},
            {"date": "2026-12-29", "amount": 10000, "category": "Income"},
        ]
        result = calendar_forecast_from_ledger(rows + ignored, as_of, "USD")
        self.assertEqual(result, base)
        self.assertEqual(result["model"], "calendar_lightgbm")
        self.assertEqual(result["monthsUsed"], 4)
        self.assertEqual([p["value"] for p in result["history"]], [-260, -220, -200, -80])
        self.assertEqual(result["categories"], [{"category": "Shopping", "value": 680}])
        self.assertEqual(result["projections"], [
            {"month": "2027-01", "value": -43.65},
            {"month": "2027-02", "value": 35.02},
            {"month": "2027-03", "value": 11.14},
        ])
        weekly, yearly = result["weekly"], result["yearly"]
        self.assertEqual(len(weekly["projections"]), 7)
        self.assertEqual(weekly["projections"][3]["date"], "2027-01-01")
        self.assertEqual([p["value"] for p in weekly["projections"]], [0.04] * 3 + [-1.41] * 4)
        self.assertTrue(all(len(path) == 7 for path in weekly["alternatives"]))
        self.assertEqual(len(yearly["projections"]), 12)
        self.assertEqual(result["projections"], yearly["projections"][:3])
        self.assertTrue(all(math.isfinite(p["value"]) for p in result["projections"]))
        paths = yearly["alternatives"]
        self.assertEqual(len(paths), 20)
        self.assertEqual(len(set(map(tuple, paths))), 20)
        self.assertEqual(result["alternatives"], [path[:3] for path in paths])
        for index, point in enumerate(yearly["projections"]):
            lower, upper = paths[0][index], paths[-1][index]
            self.assertTrue(lower <= point["value"] <= upper)
            self.assertTrue(all(lower <= path[index] <= upper for path in paths))

        short = calendar_forecast_from_ledger(rows[1:], as_of, "USD")
        self.assertEqual(short["monthsUsed"], 3)
        self.assertEqual(short["projections"], [])
        self.assertEqual(short["weekly"]["history"], [])
