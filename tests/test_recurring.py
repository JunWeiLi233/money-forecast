import unittest
from datetime import date, timedelta
from math import sqrt

from money_forecast import forecast_cash_flow, prepare_cash_flow, project_cash_flow


def days(start, end):
    first = date.fromisoformat(start)
    count = (date.fromisoformat(end) - first).days + 1
    return [(first + timedelta(days=i)).isoformat() for i in range(count)]


def rows(merchant, amount, dates):
    return [
        {"id": f"{merchant} {day} {amount}", "postedAt": day,
         "merchant": merchant, "amount": amount}
        for day in dates
    ]


def paid_to(ledger, merchant):
    return [row["id"] for row in ledger if row["merchant"] == merchant]


def steady_ledger(through):
    dates = days("2026-01-01", through)
    return rows("Market", -10, dates) + rows(
        "Payroll", 3000, [day for day in dates if day.endswith("-15")]
    )


def forecast(ledger, as_of, **options):
    return forecast_cash_flow(ledger, [], as_of, **options)


def income(ledger, as_of="2026-06-20"):
    return forecast(ledger, as_of)[0]["income"]


BIWEEKLY = days("2026-03-06", "2026-06-12")[::14]


class RecurringCashFlowTests(unittest.TestCase):
    def test_prepared_data_groups_payers_and_daily_totals_without_identifiers(self):
        ledger = [
            {"merchant": "Gift", "postedAt": "2026-02-01", "amount": 50},
            *[dict(row, category="Income") for row in
              rows("Payroll", 500, ["2026-02-02", "2026-03-02"])],
            *rows("Market", -7, ["2026-03-04"]),
            *rows("Cafe", -5, ["2026-03-04"]),
            *rows("Future", -7, ["2026-04-01"]),
        ]
        history = prepare_cash_flow(ledger, [], "2026-03-15", categorized_income_only=True)
        self.assertEqual(history, {
            "start": "2026-02-01", "asOf": "2026-03-15", "committed": 0,
            "deposits": [
                {"merchant": 0, "postedAt": "2026-02-02", "amount": 500},
                {"merchant": 0, "postedAt": "2026-03-02", "amount": 500},
            ],
            "dayToDay": [{"postedAt": "2026-03-04", "amount": -12}],
        })
        self.assertEqual(project_cash_flow(history), forecast(
            ledger, "2026-03-15", categorized_income_only=True
        ))

    def test_commitments_replace_past_payments(self):
        ledger = rows("Rent", -1200, ["2026-08-01", "2026-09-01", "2026-10-01"])
        ledger += rows("Old gym", -40, ["2026-08-05", "2026-09-05"])
        current = [
            {"amount": 1250.5, "rowIds": paid_to(ledger, "Rent")},
            {"amount": 59.99, "rowIds": []},
        ]
        old = {"amount": 0, "rowIds": paid_to(ledger, "Old gym")}

        def spending(bills):
            return [m["spending"] for m in forecast_cash_flow(ledger, bills, "2026-10-24")]

        self.assertEqual(spending(current + [old]), [1310.49] * 3)
        self.assertTrue(all(value > 1310.49 for value in spending(current)))

    def test_monthly_pay_to_the_cent(self):
        ledger = rows("Payroll", 2400.37, [
            "2026-03-25", "2026-04-24", "2026-05-25", "2026-06-25"
        ])
        self.assertEqual([m["income"] for m in forecast(ledger, "2026-06-28")], [2400.37] * 3)

    def test_one_offs_and_silence_cutoff(self):
        payroll = rows("Payroll", 2400, ["2026-04-25", "2026-05-25", "2026-06-25"])
        for name, amount, dates, expected in [
            ("Tax refund", 900, ["2026-06-20"], 2400),
            ("Marketplace", 300, ["2026-06-05", "2026-06-19"], 2400),
            ("Old client", 500, ["2026-04-13", "2026-05-13"], 2400),
            ("Client", 500, ["2026-04-14", "2026-05-14"], 2900),
        ]:
            with self.subTest(name=name):
                self.assertEqual(income(payroll + rows(name, amount, dates), "2026-06-28"), expected)

    def test_recent_deposits_weigh_more_regardless_of_ledger_order(self):
        def paid(*amounts):
            return [
                {"postedAt": f"2026-{month:02}-10", "merchant": "Freelance", "amount": amount}
                for month, amount in enumerate(amounts, 4)
            ]

        ledger = paid(1000, 1000, 2000)
        rising = income(ledger)
        self.assertTrue(4000 / 3 < rising < 2000)
        self.assertTrue(1000 < income(paid(2000, 1000, 1000)) < 4000 / 3)
        self.assertEqual(income(ledger[::-1]), rising)
        self.assertEqual(income(paid(1000, 2000)), 1666.67)

    def test_biweekly_income(self):
        self.assertEqual(income(rows("Northwind Payroll", 2185.4, BIWEEKLY)), 4751.29)

    def test_monthly_income(self):
        dates = ["2026-03-27", "2026-04-24", "2026-05-29", "2026-06-26"]
        self.assertEqual(income(rows("Payroll", 2400, dates), "2026-06-30"), 2400)

    def test_same_day_deposits_from_one_payer_combine(self):
        dates = ["2026-04-15", "2026-05-15", "2026-06-15"]
        self.assertEqual(income(rows("Acme", 2000, dates) + rows("Acme", 300, dates)), 2300)

    def test_few_or_uneven_deposits_default_to_monthly(self):
        gift = rows("Gift", 200, ["2026-06-30", "2026-07-01"])
        shop = rows("Shop", 35, ["2026-06-28"]) + rows("Shop", 52, ["2026-07-02"])
        acme = rows("Acme", 2400, ["2026-05-29", "2026-06-26"]) + rows("Acme", 800, ["2026-06-01"])
        self.assertEqual(income(gift, "2026-07-10"), 200)
        self.assertEqual(income(shop, "2026-07-10"), 46.33)
        self.assertEqual(income(acme, "2026-07-10"), 1942.86)

    def test_smallest_recent_deposit_must_reach_half_the_largest(self):
        salary = rows("Acme Corp", 4000, [f"2026-{m:02}-25" for m in range(2, 7)])
        refunds = rows("Acme Corp", 50, [
            f"2026-{m:02}-{d:02}" for m in range(3, 7) for d in (5, 15)
        ])
        self.assertEqual(income(salary + refunds, "2026-06-27"), 2307.35)
        payroll = rows("Payroll", 2000, ["2026-05-08", "2026-05-22", "2026-06-19"])
        self.assertEqual(income(payroll + rows("Payroll", 1000, ["2026-06-05"])), 3768.45)
        self.assertEqual(income(payroll + rows("Payroll", 999.99, ["2026-06-05"])), 1733.33)

    def test_semimonthly_pay_averages_two_deposits_per_month(self):
        dates = days("2025-09-01", "2027-02-28")
        ledger = rows("Payroll", 2000, [d for d in dates if d.endswith(("-01", "-15"))])
        year = days("2026-03-01", "2027-02-28")
        average = sum(income(ledger, d) for d in year) / len(year)
        self.assertLess(abs(average - 4000), 40)

    def test_spending_matches_target_month_length(self):
        ledger = rows("Market", -10, days("2026-10-01", "2026-12-31"))
        spending = {m["month"]: m["spending"] for m in forecast(ledger, "2026-12-31", months=14)}
        self.assertEqual(spending["2027-01"], 310)
        self.assertEqual(spending["2027-02"], 280)
        self.assertEqual(spending["2027-04"], 300)
        self.assertEqual(spending["2028-02"], 290)

    def test_partial_current_month(self):
        ledger = rows("Market", -10, days("2026-03-01", "2026-05-10"))
        june = forecast(ledger, "2026-05-10")[0]
        self.assertEqual(june["month"], "2026-06")
        self.assertEqual(june["spending"], 300)

    def test_days_without_spending_count(self):
        mondays = days("2026-03-02", "2026-05-31")[::7]
        june = forecast(rows("Market", -70, mondays), "2026-05-31")[0]
        self.assertTrue(270 < june["spending"] < 330)

    def test_recent_spending_weighs_more(self):
        ledger = rows("Market", -10, days("2026-01-01", "2026-04-30"))
        ledger += rows("Market", -20, days("2026-05-01", "2026-06-29"))
        july = forecast(ledger, "2026-06-29")[0]
        daily_average = (120 * 10 + 60 * 20) / 180
        self.assertTrue(daily_average * 31 < july["spending"] < 20 * 31)

    def test_spending_weight_halves_in_45_days(self):
        opening = rows("Opening deposit", 1, ["2026-03-01"])

        def spending(day):
            return forecast(opening + rows("Market", -900, [day]), "2026-06-14")[0]["spending"]

        today = spending("2026-06-14")
        self.assertGreater(today, 0)
        self.assertAlmostEqual(today, 2 * spending("2026-04-30"), delta=0.02)

    def test_custom_spending_half_life(self):
        ledger = rows("Market", -10, days("2026-01-01", "2026-04-30"))
        ledger += rows("Market", -30, days("2026-05-01", "2026-06-30"))
        default = forecast(ledger, "2026-06-30")
        self.assertEqual(forecast(ledger, "2026-06-30", spending_half_life_days=45), default)
        fast = forecast(ledger, "2026-06-30", spending_half_life_days=21)[0]
        slow = forecast(ledger, "2026-06-30", spending_half_life_days=90)[0]
        self.assertGreater(fast["spending"], default[0]["spending"])
        self.assertLess(slow["spending"], default[0]["spending"])

    def test_future_rows_do_not_change_forecast(self):
        ledger = steady_ledger("2026-08-31") + rows("Travel", -900, ["2026-05-20", "2026-07-20"])
        posted = [row for row in ledger if row["postedAt"] <= "2026-06-30"]
        self.assertEqual(forecast(ledger, "2026-06-30"), forecast(posted, "2026-06-30"))

    def test_transfers_add_neither_income_nor_spending(self):
        ledger = steady_ledger("2026-10-24")
        transfers = [
            {"postedAt": f"2026-{month:02}-02", "merchant": merchant,
             "category": "Transfer", "amount": amount}
            for month in range(1, 11)
            for merchant, amount in [("Transfer to savings", -500), ("Transfer from checking", 500)]
        ]
        self.assertEqual(forecast(ledger + transfers, "2026-10-24"), forecast(ledger, "2026-10-24"))

    def test_range_needs_three_complete_months_after_warmup(self):
        for day in ["2026-04-30", "2026-05-30"]:
            self.assertIsNone(forecast(steady_ledger(day), day)[0]["netRange"])
        ledger = steady_ledger("2026-05-31")
        partial = [row for row in ledger if row["postedAt"] > "2026-01-01"]
        self.assertIsNone(forecast(partial, "2026-05-31")[0]["netRange"])
        self.assertEqual(forecast(ledger, "2026-05-31")[0]["netRange"], [2700, 2700])

    def test_repeating_months_have_zero_range_width(self):
        result = forecast(steady_ledger("2026-06-30"), "2026-06-30")
        self.assertEqual([(m["month"], m["netRange"]) for m in result], [
            ("2026-07", [2690, 2690]), ("2026-08", [2690, 2690]), ("2026-09", [2700, 2700])
        ])

    def test_past_commitment_changes_do_not_widen_range(self):
        ledger = steady_ledger("2026-06-30")
        ledger += rows("Rent", -900, ["2026-01-01", "2026-02-01", "2026-03-01"])
        ledger += rows("Rent", -1000, ["2026-04-01", "2026-05-01", "2026-06-01"])
        bills = [{"amount": 1000, "rowIds": paid_to(ledger, "Rent")}]
        self.assertEqual(forecast_cash_flow(ledger, bills, "2026-06-30")[0], {
            "month": "2026-07", "income": 3000, "spending": 1310, "netRange": [1690, 1690]
        })

    def test_noise_widens_range_and_net_stays_inside(self):
        ledger = steady_ledger("2026-06-30")
        trips = ["2026-02-20", "2026-04-20", "2026-06-20"]
        steady = forecast(ledger, "2026-06-30")
        calm = forecast(ledger + rows("Travel", -200, trips), "2026-06-30")
        noisy = forecast(ledger + rows("Travel", -600, trips), "2026-06-30")

        def width(result):
            low, high = result[0]["netRange"]
            return high - low

        self.assertGreater(width(calm), 0)
        self.assertGreater(width(noisy), width(calm))
        for month in steady + calm + noisy:
            low, high = month["netRange"]
            self.assertTrue(low <= round(month["income"] - month["spending"], 2) <= high)

    def test_replay_uses_only_prior_postings(self):
        ledger = steady_ledger("2026-06-30")
        ledger += rows("New job", 1000, ["2026-04-20", "2026-05-20", "2026-06-20"])
        july = forecast(ledger, "2026-06-30")[0]
        missed = [0, 1000, 1000, 0]
        half = 1.2816 * sqrt(sum(x * x for x in missed) / len(missed))
        self.assertEqual(july["income"], 4000)
        self.assertEqual(july["spending"], 310)
        self.assertEqual(july["netRange"], [round(3690 - half, 2), round(3690 + half, 2)])

    def test_target_months_cross_year_boundary(self):
        def months(day, **options):
            return [m["month"] for m in forecast([], day, **options)]

        self.assertEqual(months("2026-10-24"), ["2026-11", "2026-12", "2027-01"])
        self.assertEqual(months("2026-12-31"), ["2027-01", "2027-02", "2027-03"])
        self.assertEqual(months("2026-12-01", months=1), ["2027-01"])

    def test_empty_ledger_forecasts_only_commitments(self):
        result = forecast_cash_flow([], [{"amount": 900, "rowIds": []}], "2026-10-24", months=2)
        self.assertEqual(result, [
            {"month": "2026-11", "income": 0, "spending": 900, "netRange": None},
            {"month": "2026-12", "income": 0, "spending": 900, "netRange": None},
        ])

    def test_missing_commitment_row_ids_raises(self):
        ledger = rows("Rent", -900, ["2026-09-01", "2026-10-01"])
        with self.assertRaises(TypeError):
            forecast_cash_flow(ledger, [{"name": "Rent", "amount": 900}], "2026-10-24")

    def test_one_bonus_or_short_check_preserves_biweekly_income(self):
        steady = income(rows("Payroll", 2000, BIWEEKLY))
        self.assertEqual(steady, 4348.21)
        for day, amount in [
            ("2026-05-15", 4200), ("2026-05-29", 950), ("2026-05-18", 5000),
            ("2026-05-22", 5000), ("2026-05-22", 45)
        ]:
            regular = rows("Payroll", 2000, [d for d in BIWEEKLY if d != day])
            self.assertEqual(income(regular + rows("Payroll", amount, [day])), steady)

    def test_weekly_bonus_preserves_pay_schedule(self):
        fridays = days("2026-04-03", "2026-06-19")[::7]
        steady = income(rows("Payroll", 1000, fridays))
        self.assertEqual(steady, 4348.21)
        regular = rows("Payroll", 1000, [d for d in fridays if d != "2026-06-05"])
        self.assertEqual(income(regular + rows("Payroll", 3200, ["2026-06-05"])), steady)

    def test_final_payout_does_not_extend_a_stopped_payroll(self):
        checks = rows("Payroll", 2000, days("2026-02-06", "2026-04-17")[::14])
        payout = rows("Payroll", 300, ["2026-05-20"])
        self.assertEqual(income(checks + payout, "2026-06-02"), 0)

    def test_unusual_monthly_payday_counts_until_next_payday(self):
        checks = rows("Payroll", 4000, [
            "2026-06-25", "2026-07-24", "2026-08-25", "2026-09-25", "2026-10-23", "2026-11-25"
        ])
        for december in [10000, 1800]:
            ledger = checks + rows("Payroll", december, ["2026-12-24"])
            for day in days("2026-12-24", "2027-01-24"):
                self.assertEqual(income(ledger, day), 4000, (december, day))

    def test_short_first_check_counts_as_a_month_of_pay(self):
        ledger = rows("Payroll", 400, ["2026-09-25"])
        ledger += rows("Payroll", 1000, days("2026-10-02", "2026-10-30")[::7])
        self.assertEqual(income(ledger, "2026-10-30"), 4348.21)

    def test_switch_to_biweekly_does_not_overstate_pay(self):
        ledger = rows("Payroll", 1000, days("2026-04-03", "2026-06-05")[::7])
        ledger += rows("Payroll", 2000, ["2026-06-12", "2026-06-26", "2026-07-10"])
        for day in days("2026-07-10", "2026-07-23"):
            self.assertLessEqual(income(ledger, day), 4348.21, day)
