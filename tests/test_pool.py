import unittest

from money_forecast import project_declining_pool, project_declining_pool_week


HISTORY = [
    {"month": "2026-08", "openingCash": 1000, "closingCash": 900, "spending": 100},
    {"month": "2026-09", "openingCash": 900, "closingCash": 990, "spending": 180},
    {"month": "2026-10", "openingCash": 990, "closingCash": 792, "spending": 198},
    {"month": "2026-11", "openingCash": 792, "closingCash": 712.8, "spending": 79.2},
]


class PoolTests(unittest.TestCase):
    def test_distinct_reproducible_paths(self):
        result = project_declining_pool(HISTORY, "2027-01")
        self.assertEqual(result["projections"], [
            {"month": "2027-01", "value": 96.23},
            {"month": "2027-02", "value": 86.61},
            {"month": "2027-03", "value": 77.94},
        ])
        self.assertEqual(result, project_declining_pool(HISTORY, "2027-01"))
        self.assertEqual(len(set(map(tuple, result["alternatives"]))), 30)
        for path in result["alternatives"]:
            self.assertEqual(len(path), 3)
            self.assertGreaterEqual(min(path), 0)
        self.assertEqual(project_declining_pool(HISTORY[1:], "2027-01"),
                         {"projections": [], "alternatives": []})

    def test_week_in_latest_history_month(self):
        week = project_declining_pool_week(HISTORY, "2026-11-21")
        self.assertEqual(len(week["projections"]), 7)
        self.assertEqual(week["alternatives"], [])

    def test_week_crosses_year(self):
        week = project_declining_pool_week(HISTORY, "2026-12-28")
        self.assertEqual([p["date"] for p in week["projections"]], [
            "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01",
            "2027-01-02", "2027-01-03", "2027-01-04",
        ])
        self.assertEqual([p["value"] for p in week["projections"]], [3.45] * 3 + [3.1] * 4)
        self.assertGreater(len(week["alternatives"]), 1)
        for path in week["alternatives"]:
            self.assertEqual(len(path), 7)

    def test_year_extends_quarter(self):
        year = project_declining_pool(HISTORY, "2027-01", 12)
        self.assertEqual(len(year["projections"]), 12)
        self.assertEqual(year["projections"][-1]["month"], "2027-12")
        self.assertEqual(year["projections"][:3],
                         project_declining_pool(HISTORY, "2027-01")["projections"])
        self.assertEqual(len(year["alternatives"]), 30)
        for path in year["alternatives"]:
            self.assertEqual(len(path), 12)
