"""Forecast recurring income and daily spending from a transaction ledger."""

from datetime import date
from math import floor, sqrt
from statistics import median

from ._common import cents, days_in, month_at


# These settings come from the original model's walk-forward backtest.
_MIN_PAY_MONTHS = 2
_SILENCE_DAYS = 45
_DEPOSIT_DECAY = 0.5
_ODD_WINDOW = 6
_ALIKE = 0.5
_REGULAR_GAPS = 3
_AVERAGE_MONTH_DAYS = 365.25 / 12
_WARM_UP_MONTHS = 2
_MIN_REPLAY_MONTHS = 3
_RANGE_Z = 1.2816  # Central 80% of a normal distribution.


def prepare_cash_flow(ledger, commitments, as_of, categorized_income_only=False):
    """Remove payer names, transaction IDs, transfers and known bill payments."""
    paid = set()
    committed = 0
    for bill in commitments:
        if "rowIds" not in bill:
            raise TypeError("Each commitment must provide rowIds")
        paid.update(bill["rowIds"])
        committed += bill["amount"]

    start = as_of
    payers = {}
    deposits = []
    spending = {}
    for row in ledger:
        day = row["postedAt"]
        start = min(start, day)
        category = row.get("category")
        if day > as_of or category == "Transfer":
            continue
        amount = row["amount"]
        if amount > 0 and (not categorized_income_only or category == "Income"):
            payer = payers.setdefault(row["merchant"], len(payers))
            deposits.append({"merchant": payer, "postedAt": day, "amount": amount})
        elif amount < 0 and row.get("id") not in paid:
            spending[day] = spending.get(day, 0) + amount

    return {
        "asOf": as_of,
        "start": start,
        "committed": committed,
        "deposits": deposits,
        "dayToDay": [
            {"postedAt": day, "amount": amount} for day, amount in spending.items()
        ],
    }


def forecast_cash_flow(
    ledger, commitments, as_of, months=3, spending_half_life_days=45,
    categorized_income_only=False,
):
    """Prepare a ledger and project full calendar months after as_of."""
    history = prepare_cash_flow(ledger, commitments, as_of, categorized_income_only)
    return project_cash_flow(history, months, spending_half_life_days)


def project_cash_flow(history, months=3, spending_half_life_days=45):
    """Project monthly income, spending and likely net ranges from prepared data."""
    as_of = history["asOf"]
    income = _recurring_income(history["deposits"], as_of)
    daily = _daily_spending(history, as_of, spending_half_life_days)
    half = _range_half_width(history, spending_half_life_days)
    result = []
    for offset in range(1, months + 1):
        month = month_at(as_of[:7], offset)
        spending = history["committed"] + daily * days_in(month)
        net = income - spending
        result.append({
            "month": month,
            "income": cents(income),
            "spending": cents(spending),
            "netRange": None if half is None else [cents(net - half), cents(net + half)],
        })
    return result


def _recurring_income(deposits, cutoff):
    payers = {}
    for deposit in deposits:
        day = deposit["postedAt"]
        if day <= cutoff:
            by_day = payers.setdefault(deposit["merchant"], {})
            by_day[day] = by_day.get(day, 0) + deposit["amount"]

    income = 0
    for by_day in payers.values():
        if len({day[:7] for day in by_day}) < _MIN_PAY_MONTHS:
            continue
        checks = [(date.fromisoformat(day), by_day[day]) for day in sorted(by_day, reverse=True)]
        steady = _steady_checks(checks)
        if (date.fromisoformat(cutoff) - _last_payday(checks, steady)).days > _SILENCE_DAYS:
            continue
        total = weights = 0.0
        for age, (_, amount) in enumerate(steady):
            weight = _DEPOSIT_DECAY ** age
            total += weight * amount
            weights += weight
        income += total / weights * _checks_per_month(checks, steady)
    return income


def _steady_checks(checks):
    """Exclude a single unusual amount without forgetting its payment date."""
    recent = checks[:_ODD_WINDOW]
    if len(recent) < _ODD_WINDOW:
        return checks
    typical = median(amount for _, amount in recent)
    odd = [
        day for day, amount in recent
        if amount < typical * _ALIKE or amount * _ALIKE > typical
    ]
    if len(odd) != 1:
        return checks
    return [check for check in checks if check[0] != odd[0]]


def _recent_gaps(checks):
    recent = checks[:_REGULAR_GAPS + 1]
    return [(newer[0] - older[0]).days for newer, older in zip(recent, recent[1:])]


def _last_payday(checks, steady):
    newest = checks[0][0]
    regular = steady[0][0]
    if newest == regular:
        return newest
    # A bonus on a scheduled payday still counts toward the silence cutoff.
    periods = (newest - regular).days / median(_recent_gaps(steady))
    return newest if floor(periods + 0.5) == 1 else regular


def _regular_gap(checks):
    gaps = _recent_gaps(checks)
    if len(gaps) != _REGULAR_GAPS or min(gaps) < 5 or max(gaps) > 24:
        return None
    middle = median(gaps)
    span = sum(gaps)
    return max(middle, span / floor(span / middle + 0.5))


def _checks_per_month(checks, steady):
    amounts = [amount for _, amount in steady[:_REGULAR_GAPS + 1]]
    gap = _regular_gap(steady) or _regular_gap(checks)
    if gap is None or min(amounts) < max(amounts) * _ALIKE:
        return 1
    return _AVERAGE_MONTH_DAYS / gap


def _daily_spending(history, cutoff, half_life):
    end = date.fromisoformat(cutoff)
    spent = days = 0.0
    for row in history["dayToDay"]:
        if row["postedAt"] <= cutoff:
            age = (end - date.fromisoformat(row["postedAt"])).days
            spent -= row["amount"] * 0.5 ** (age / half_life)
    # Include every observed day, even those with no purchases.
    for age in range((end - date.fromisoformat(history["start"])).days, -1, -1):
        days += 0.5 ** (age / half_life)
    return spent / days


def _range_half_width(history, half_life):
    """Replay complete months, excluding commitments from both sides."""
    start = history["start"]
    first_full = month_at(start[:7], 0 if start.endswith("-01") else 1)
    month = month_at(first_full, _WARM_UP_MONTHS)
    squared_error = 0.0
    count = 0
    while f"{month}-{days_in(month)}" <= history["asOf"]:
        previous = month_at(month, -1)
        origin = f"{previous}-{days_in(previous)}"
        forecast = _recurring_income(history["deposits"], origin)
        forecast -= _daily_spending(history, origin, half_life) * days_in(month)
        actual = 0.0
        for entries in (history["deposits"], history["dayToDay"]):
            for row in entries:
                if row["postedAt"].startswith(month):
                    actual += row["amount"]
        squared_error += (forecast - actual) ** 2
        count += 1
        month = month_at(month, 1)
    if count < _MIN_REPLAY_MONTHS:
        return None
    return _RANGE_Z * sqrt(squared_error / count)
