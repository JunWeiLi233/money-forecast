"""Calendar cash-flow forecasts using the bundled LightGBM trees."""

import json
from collections import defaultdict
from functools import cache
from importlib.resources import files
from math import isfinite, sin
from statistics import median
from unicodedata import combining, normalize

from ._common import cents, days_in, day_at, month_at

MINIMUM_FORECAST_MONTHS = 4
MAXIMUM_FORECAST_MONTHS = 12
_INTERIOR_PATH_COUNT = 18


@cache
def _trees():
    with files(__package__).joinpath("trees.json").open(encoding="utf-8") as f:
        return json.load(f)


def evaluate_calendar_trees(trees, features) -> float:
    """Sum the leaf values selected by the feature vector."""
    value = 0.0
    for tree in trees:
        node = tree[0]
        while node[0] != -1:
            feature, threshold, left, right = node
            go_left = feature < len(features) and features[feature] <= threshold
            node = tree[left if go_left else right]
        value += node[1]
    return value


def _mean(values):
    # Keep the original left-to-right addition order near tree thresholds.
    total = 0.0
    for value in values:
        total += value
    return total / len(values)


def calendar_features(history, month: int, lead: int) -> dict:
    """Build features in training order from oldest-first monthly totals."""
    scale = _mean([row["income"] + row["spending"] for row in history[-6:]])
    denominator = scale or 1
    income = [row["income"] / denominator for row in history]
    spending = [row["spending"] / denominator for row in history]
    net = [i - s for i, s in zip(income, spending)]
    features = [lead, month]
    for window in (3, 6, 12):
        recent = net[-window:]
        features.extend([
            _mean(income[-window:]),
            _mean(spending[-window:]),
            median(recent),
            _mean([abs(value) for value in recent]),
            _mean([value > 0 for value in recent]),
        ])
    features.extend(reversed(net[-3:]))
    return {"features": features, "scale": scale}


def predict_calendar_cash_flow(history, month: int, lead: int) -> dict:
    """Predict net cash flow and its bounds for a single month."""
    inputs = calendar_features(history, month, lead)
    scale = inputs["scale"]
    if not scale:
        return {"value": 0, "low": 0, "high": 0}
    estimates = {
        key: evaluate_calendar_trees(trees, inputs["features"]) * scale
        for key, trees in _trees().items()
    }
    return {
        "value": estimates["median"],
        "low": min(estimates.values()),
        "high": max(estimates.values()),
    }


def _scenario_point(point, offset):
    value, low, high = point["value"], point["low"], point["high"]
    alternatives = [low]
    for index in range(1, _INTERIOR_PATH_COUNT + 1):
        rank = 2 * index / (_INTERIOR_PATH_COUNT + 1) - 1
        phase = index * 2.4
        wave = 0.38 * sin(phase + offset * 0.65) + 0.12 * sin(phase * 2 + offset * 1.15)
        position = rank + (1 - abs(rank)) * wave
        width = value - low if position < 0 else high - value
        alternatives.append(value + position * width)
    alternatives.append(high)
    return value, alternatives


def _series(points, key):
    central = tuple(cents(value) for _, value, _ in points)
    projections = [
        {key: label, "value": value} for (label, _, _), value in zip(points, central)
    ]
    paths = zip(*(alternatives for _, _, alternatives in points))
    unique = dict.fromkeys(tuple(map(cents, path)) for path in paths)
    return {
        "projections": projections,
        "alternatives": [list(path) for path in unique if path != central],
    }


def _category_order(name):
    folded = normalize("NFD", name.casefold())
    base = "".join(char for char in folded if not combining(char))
    return base, folded, name.swapcase()


def calendar_forecast_from_ledger(rows, as_of: str, currency: str) -> dict:
    """Forecast seven days, three months and a year from signed ledger rows."""
    current = as_of[:7]
    first = current
    category_start = month_at(current, -3)
    months = defaultdict(lambda: {"income": 0.0, "spending": 0.0})
    days = defaultdict(float)
    categories = defaultdict(float)
    for row in rows:
        date, amount, category = row["date"], row.get("amount"), row.get("category")
        if date > as_of or category == "Transfer":
            continue
        if type(amount) not in (int, float) or not amount or not isfinite(amount):
            continue
        month = date[:7]
        first = min(first, month)
        months[month]["income" if amount > 0 else "spending"] += abs(amount)
        days[date] += amount
        if amount < 0 and category_start <= month < current:
            categories[category] -= amount

    # The first posting month may be a partial import.
    past = [month_at(current, i) for i in range(-MAXIMUM_FORECAST_MONTHS, 0)]
    complete = [month for month in past if month > first]
    response = {
        "model": "calendar_lightgbm",
        "asOf": as_of,
        "currency": currency,
        "monthsUsed": len(complete),
    }
    if len(complete) < MINIMUM_FORECAST_MONTHS:
        return {
            **response,
            "projections": [],
            "alternatives": [],
            "history": [],
            "categories": [],
            "yearly": {"projections": [], "alternatives": []},
            "weekly": {"projections": [], "alternatives": [], "history": []},
        }

    history = [months[month] for month in complete]
    monthly = []
    for offset in range(MAXIMUM_FORECAST_MONTHS + 1):
        month = month_at(current, offset)
        point = predict_calendar_cash_flow(history, int(month[5:]), offset + 1)
        monthly.append((month, *_scenario_point(point, offset)))

    daily = []
    for offset in range(1, 8):
        date = day_at(as_of, offset)
        month, value, alternatives = monthly[0 if date[:7] == current else 1]
        length = days_in(month)
        daily.append((date, value / length, [v / length for v in alternatives]))

    recent_days = [day_at(as_of, i) for i in range(-6, 1)]
    return {
        **response,
        **_series(monthly[1:4], "month"),
        "history": [
            {
                "month": month,
                "value": cents(months[month]["income"] - months[month]["spending"]),
                "partial": month == current,
            }
            for month in [*complete[-3:], current]
        ],
        "categories": [
            {"category": name, "value": categories[name]}
            for name in sorted(categories, key=lambda k: (-categories[k], _category_order(str(k))))
        ],
        "weekly": {
            "history": [
                {"date": date, "value": cents(days[date]), "partial": date == as_of}
                for date in recent_days
            ],
            **_series(daily, "date"),
        },
        "yearly": _series(monthly[1:], "month"),
    }
