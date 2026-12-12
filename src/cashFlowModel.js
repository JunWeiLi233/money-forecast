// These values are the model that a walk-forward backtest chose. Rerun one
// before changing any of them.
const PAYER_MINIMUM_MONTHS = 2;
const PAYER_SILENCE_DAYS = 45;
const DEPOSIT_DECAY = 0.5;
const SPENDING_HALF_LIFE_DAYS = 45;
const REPLAY_WARM_UP_MONTHS = 2;
const REPLAY_MINIMUM_MONTHS = 3;
// The 90th percentile of the standard normal. A range this many
// root-mean-square errors either side of the forecast covers 80% of normally
// distributed errors.
const LIKELY_RANGE_Z = 1.2816;
const SUB_MONTHLY_GAP_DAYS = { min: 5, max: 24 };
const REGULAR_GAPS = 3;
const ODD_DEPOSIT_WINDOW = 6;
const ALIKE_DEPOSITS = 1 / 2;
const AVERAGE_MONTH_DAYS = 365.25 / 12;

const DAY_MS = 86_400_000;

/**
 * @typedef {{ postedAt: string, amount: number }} PostedAmount
 * @typedef {{ asOf: string, start: string, committed: number,
 *   deposits: (PostedAmount & { merchant: number })[], dayToDay: PostedAmount[] }} CashFlowInput
 */

/**
 * @param {CashFlowInput} input
 * @param {{ months?: number, spendingHalfLifeDays?: number }} options
 */
export function projectCashFlow(
	{ asOf, committed, start, deposits, dayToDay },
	{ months = 3, spendingHalfLifeDays = SPENDING_HALF_LIFE_DAYS } = {}
) {
	const history = { start, deposits, dayToDay };
	const income = recurringIncome(history, asOf);
	const dailySpending = dailySpendingRate(history, asOf, spendingHalfLifeDays);
	const half = likelyRangeHalfWidth(
		replayResiduals(history, asOf, spendingHalfLifeDays)
	);

	return Array.from({ length: months }, (_, index) => {
		const month = monthAfter(asOf.slice(0, 7), index + 1);
		const spending = committed + dailySpending * daysIn(month);
		const net = income - spending;
		return {
			month,
			income: cents(income),
			spending: cents(spending),
			netRange: half === null ? null : [cents(net - half), cents(net + half)]
		};
	});
}

function recurringIncome({ deposits }, cutoff) {
	const payers = new Map();
	for (const { merchant, postedAt, amount } of deposits) {
		if (postedAt <= cutoff) {
			const byDay = payers.get(merchant) ?? new Map();
			payers.set(merchant, byDay);
			byDay.set(postedAt, (byDay.get(postedAt) ?? 0) + amount);
		}
	}
	let income = 0;
	for (const byDay of payers.values()) {
		const newestFirst = [...byDay]
			.map(([postedAt, amount]) => ({ postedAt, amount }))
			.sort((a, b) => time(b.postedAt) - time(a.postedAt));
		const odd = bonusOrShortCheck(newestFirst);
		const steady = newestFirst.filter((deposit) => deposit !== odd);
		const monthsPaid = new Set(
			newestFirst.map(({ postedAt }) => postedAt.slice(0, 7))
		);
		if (
			monthsPaid.size >= PAYER_MINIMUM_MONTHS &&
			daysBetween(lastPayday(newestFirst, steady).postedAt, cutoff) <=
				PAYER_SILENCE_DAYS
		) {
			income += recentWeighted(steady) * depositsPerMonth(newestFirst, steady);
		}
	}
	return income;
}

function recentWeighted(newestFirst) {
	let total = 0;
	let weights = 0;
	newestFirst.forEach(({ amount }, depositsAgo) => {
		const weight = DEPOSIT_DECAY ** depositsAgo;
		total += weight * amount;
		weights += weight;
	});
	return total / weights;
}

function bonusOrShortCheck(newestFirst) {
	const recent = newestFirst.slice(0, ODD_DEPOSIT_WINDOW);
	if (recent.length < ODD_DEPOSIT_WINDOW) {
		return null;
	}
	const typical = median(recent.map(({ amount }) => amount));
	const odd = recent.filter(
		({ amount }) =>
			amount < typical * ALIKE_DEPOSITS || amount * ALIKE_DEPOSITS > typical
	);
	return odd.length === 1 ? odd[0] : null;
}

function depositsPerMonth(newestFirst, steady) {
	const amounts = steady.slice(0, REGULAR_GAPS + 1).map(({ amount }) => amount);
	const gap = regularGap(steady) ?? regularGap(newestFirst);
	if (
		gap === null ||
		Math.min(...amounts) < Math.max(...amounts) * ALIKE_DEPOSITS
	) {
		return 1;
	}
	return AVERAGE_MONTH_DAYS / gap;
}

function lastPayday([newest], steady) {
	if (newest === steady[0]) {
		return newest;
	}
	const gap = daysBetween(steady[0].postedAt, newest.postedAt);
	return Math.round(gap / median(recentGaps(steady))) === 1
		? newest
		: steady[0];
}

function recentGaps(newestFirst) {
	const recent = newestFirst.slice(0, REGULAR_GAPS + 1);
	return recent
		.slice(1)
		.map(({ postedAt }, index) =>
			daysBetween(postedAt, recent.at(index).postedAt)
		);
}

function regularGap(newestFirst) {
	const gaps = recentGaps(newestFirst).sort((a, b) => a - b);
	const middle = gaps[REGULAR_GAPS >> 1];
	const span = gaps.reduce((sum, gap) => sum + gap, 0);
	return gaps.length === REGULAR_GAPS &&
		gaps[0] >= SUB_MONTHLY_GAP_DAYS.min &&
		gaps.at(-1) <= SUB_MONTHLY_GAP_DAYS.max
		? Math.max(middle, span / Math.round(span / middle))
		: null;
}

function median(values) {
	const sorted = values.toSorted((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2
		? sorted.at(middle)
		: (sorted.at(middle - 1) + sorted.at(middle)) / 2;
}

function dailySpendingRate({ dayToDay, start }, cutoff, halfLife) {
	const weightAt = (age) => 0.5 ** (age / halfLife);
	let spent = 0;
	for (const { postedAt, amount } of dayToDay) {
		if (postedAt <= cutoff) {
			spent -= amount * weightAt(daysBetween(postedAt, cutoff));
		}
	}
	let days = 0;
	for (let age = daysBetween(start, cutoff); age >= 0; age -= 1) {
		days += weightAt(age);
	}
	return spent / days;
}

// The replay leaves commitments out of the forecast and out of the actual. They
// are exact going forward, and what they cost in the past differs from what
// they cost now.
function replayResiduals(history, asOf, spendingHalfLifeDays) {
	const complete = [];
	for (
		let month = history.start.slice(0, 7);
		lastDayOf(month) <= asOf;
		month = monthAfter(month)
	) {
		if (`${month}-01` >= history.start) {
			complete.push(month);
		}
	}
	return complete.slice(REPLAY_WARM_UP_MONTHS).map((month) => {
		const origin = lastDayOf(monthAfter(month, -1));
		const forecast =
			recurringIncome(history, origin) -
			dailySpendingRate(history, origin, spendingHalfLifeDays) * daysIn(month);
		const actual = [...history.deposits, ...history.dayToDay]
			.filter(({ postedAt }) => postedAt.startsWith(month))
			.reduce((sum, { amount }) => sum + amount, 0);
		return forecast - actual;
	});
}

function likelyRangeHalfWidth(residuals) {
	if (residuals.length < REPLAY_MINIMUM_MONTHS) {
		return null;
	}
	const meanSquare =
		residuals.reduce((sum, residual) => sum + residual ** 2, 0) /
		residuals.length;
	return LIKELY_RANGE_Z * Math.sqrt(meanSquare);
}

function time(day) {
	return Date.parse(`${day}T00:00:00Z`);
}

function daysBetween(from, to) {
	return (time(to) - time(from)) / DAY_MS;
}

function monthAfter(month, count = 1) {
	const [year, number] = month.split("-").map(Number);
	return new Date(Date.UTC(year, number - 1 + count, 1))
		.toISOString()
		.slice(0, 7);
}

function daysIn(month) {
	return daysBetween(`${month}-01`, `${monthAfter(month)}-01`);
}

function lastDayOf(month) {
	return `${month}-${daysIn(month)}`;
}

function cents(value) {
	return Math.round(value * 100) / 100;
}
