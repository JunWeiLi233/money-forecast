"""Spending forecasts from monthly opening and closing cash balances."""

from statistics import median

from ._common import cents, days_in, day_at, month_at, month_index


def project_declining_pool(history, first_month: str, month_count: int = 3):
    """Estimate spending from up to six complete months, ordered oldest first."""
    if len(history) < 4 or month_count <= 0:
        return {"projections": [], "alternatives": []}

    rates = [
        (row["closingCash"] / row["openingCash"], row["spending"] / row["openingCash"])
        for row in history[-6:]
    ]
    retained = median(rate for rate, _ in rates)
    spending = median(rate for _, rate in rates)
    closing = history[-1]["closingCash"]
    lead = month_index(first_month) - month_index(history[-1]["month"])
    projections = []
    for index in range(month_count):
        value = closing * retained ** max(0, lead + index - 1) * spending
        projections.append({"month": month_at(first_month, index), "value": cents(value)})

    # Keep the original 32-bit sequence so paths are reproducible across runtimes.
    seed = 42
    central = [point["value"] for point in projections]
    totals = {}
    for _ in range(256):
        cash = closing
        path = []
        total = 0.0
        for step in range(1, lead + month_count):
            seed = (seed * 1_664_525 + 1_013_904_223) % 2**32
            retention, spend_rate = rates[seed * len(rates) // 2**32]
            if step >= lead:
                amount = cents(cash * spend_rate)
                path.append(amount)
                total += amount
            cash *= retention
        if any(value != expected for value, expected in zip(path, central)):
            totals[tuple(path)] = total

    ranked = sorted(totals, key=totals.get)
    count = min(30, len(ranked))
    alternatives = [
        list(ranked[int((index + 0.5) * len(ranked) / count)]) for index in range(count)
    ]
    return {"projections": projections, "alternatives": alternatives}


def project_declining_pool_week(history, as_of: str):
    """Spread monthly estimates evenly over each month's calendar days."""
    dates = [day_at(as_of, offset) for offset in range(1, 8)]
    first = dates[0][:7]
    monthly = project_declining_pool(history, first, 1 if dates[-1][:7] == first else 2)
    if not monthly["projections"]:
        return monthly

    divisors = [days_in(day[:7]) for day in dates]

    def daily(path):
        return tuple(
            cents(path[0 if day[:7] == first else 1] / divisor)
            for day, divisor in zip(dates, divisors)
        )

    central = daily([point["value"] for point in monthly["projections"]])
    paths = dict.fromkeys(daily(path) for path in monthly["alternatives"])
    return {
        "projections": [{"date": day, "value": value} for day, value in zip(dates, central)],
        "alternatives": [list(path) for path in paths if path != central],
    }
