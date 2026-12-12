import {
	maximumForecastMonths,
	minimumForecastMonths,
	predictCalendarCashFlow
} from "./calendarCashFlowModel.js";

const interiorPathCount = 18;

function scenarioPoint({ value, low, high }, offset) {
	// Illustrative paths stay within the model's pointwise estimates. Phase
	// shifts give each line a consistent shape across weeks and months.
	const interior = Array.from({ length: interiorPathCount }, (_, index) => {
		const rank = (2 * (index + 1)) / (interiorPathCount + 1) - 1;
		const phase = (index + 1) * 2.4;
		const wave =
			0.38 * Math.sin(phase + offset * 0.65) +
			0.12 * Math.sin(phase * 2 + offset * 1.15);
		const position = rank + (1 - Math.abs(rank)) * wave;
		const width = position < 0 ? value - low : high - value;
		return value + position * width;
	});
	return { value, alternatives: [low, ...interior, high] };
}

function monthAt(month, offset) {
	const date = new Date(`${month}-01T00:00:00Z`);
	date.setUTCMonth(date.getUTCMonth() + offset);
	return date.toISOString().slice(0, 7);
}

function dayAt(day, offset) {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offset);
	return date.toISOString().slice(0, 10);
}

const cents = (amount) => Math.round(amount * 100) / 100 || 0;

function series(
	ids,
	key,
	forecast
) {
	const points = ids.map(forecast);
	const projections = points.map(({ value }, index) => ({
		[key]: ids[index],
		value: cents(value)
	}));
	const central = projections.map(({ value }) => value).join(",");
	const alternatives = new Map();
	for (const index of (points[0]?.alternatives ?? []).keys()) {
		const path = points.map((point) => cents(point.alternatives[index]));
		const signature = path.join(",");
		if (signature !== central) alternatives.set(signature, path);
	}
	return { projections, alternatives: [...alternatives.values()] };
}

/**
 * @param {ReadonlyArray<{ date: string, amount: number, category: string }>} rows
 * @param {string} asOf
 * @param {string} currency
 */
export function calendarForecastFromLedger(rows, asOf, currency) {
	const currentMonth = asOf.slice(0, 7);
	const monthTotals = new Map();
	const dayTotals = new Map();
	const categoryTotals = new Map();
	const categoryStart = monthAt(currentMonth, -3);
	let firstMonth = currentMonth;
	for (const { date, amount, category } of rows) {
		if (
			date > asOf ||
			category === "Transfer" ||
			!Number.isFinite(amount) ||
			!amount
		)
			continue;
		const month = date.slice(0, 7);
		if (month < firstMonth) firstMonth = month;
		const total = monthTotals.get(month) ?? { income: 0, spending: 0 };
		total.income += Math.max(0, amount);
		total.spending += Math.max(0, -amount);
		monthTotals.set(month, total);
		dayTotals.set(date, (dayTotals.get(date) ?? 0) + amount);
		if (amount < 0 && month >= categoryStart && month < currentMonth) {
			categoryTotals.set(
				category,
				(categoryTotals.get(category) ?? 0) - amount
			);
		}
	}

	// The first posting month may be a partial import, so it never trains the forecast.
	const completeMonths = Array.from(
		{ length: maximumForecastMonths },
		(_, index) => monthAt(currentMonth, index - maximumForecastMonths)
	).filter((month) => month > firstMonth);
	const historyInputs = completeMonths.map(
		(month) => monthTotals.get(month) ?? { income: 0, spending: 0 }
	);
	const response = {
		model: "calendar_lightgbm",
		asOf,
		currency,
		monthsUsed: completeMonths.length
	};
	if (completeMonths.length < minimumForecastMonths) {
		const empty = { projections: [], alternatives: [] };
		return {
			...response,
			...empty,
			history: [],
			categories: [],
			yearly: empty,
			weekly: { ...empty, history: [] }
		};
	}

	const projections = Array.from(
		{ length: maximumForecastMonths + 1 },
		(_, index) => {
			const month = monthAt(currentMonth, index);
			const point = predictCalendarCashFlow(
				historyInputs,
				Number(month.slice(5)),
				index + 1
			);
			return { month, ...scenarioPoint(point, index) };
		}
	);
	const fullMonths = projections.slice(1).map(({ month }) => month);
	const monthly = (months) =>
		series(months, "month", (_month, index) => projections[index + 1]);
	const monthlyHistory = [...completeMonths.slice(-3), currentMonth].map(
		(month) => {
			const amounts = monthTotals.get(month);
			return {
				month,
				value: cents(amounts ? amounts.income - amounts.spending : 0),
				partial: month === currentMonth
			};
		}
	);
	const futureDays = Array.from({ length: 7 }, (_, index) =>
		dayAt(asOf, index + 1)
	);
	const historyDays = Array.from({ length: 7 }, (_, index) => {
		const date = dayAt(asOf, index - 6);
		return {
			date,
			value: cents(dayTotals.get(date) ?? 0),
			partial: date === asOf
		};
	});
	return {
		...response,
		...monthly(fullMonths.slice(0, 3)),
		history: monthlyHistory,
		categories: [...categoryTotals]
			.map(([category, value]) => ({ category, value }))
			.sort(
				(left, right) =>
					right.value - left.value ||
					left.category.localeCompare(right.category)
			),
		weekly: {
			history: historyDays,
			...series(futureDays, "date", (date) => {
				const month = date.slice(0, 7);
				const estimate = projections[month === currentMonth ? 0 : 1];
				const days = Number(dayAt(`${monthAt(month, 1)}-01`, -1).slice(8));
				return {
					value: estimate.value / days,
					alternatives: estimate.alternatives.map((value) => value / days)
				};
			})
		},
		yearly: monthly(fullMonths)
	};
}
