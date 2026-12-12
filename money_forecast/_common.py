from calendar import monthrange
from datetime import date, timedelta
from math import floor


def cents(amount: float) -> float:
    """Round half cents toward positive infinity, as in the original forecasts."""
    scaled = amount * 100
    lower = floor(scaled)
    return (lower + (scaled - lower >= 0.5)) / 100


def month_index(month: str) -> int:
    year, number = map(int, month.split("-"))
    return year * 12 + number - 1


def month_at(month: str, offset: int) -> str:
    year, index = divmod(month_index(month) + offset, 12)
    return f"{year:04d}-{index + 1:02d}"


def day_at(day: str, offset: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=offset)).isoformat()


def days_in(month: str) -> int:
    return monthrange(int(month[:4]), int(month[5:]))[1]
