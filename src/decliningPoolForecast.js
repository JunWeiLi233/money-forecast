/** @typedef {{ month, openingCash: number, closingCash: number, spending: number }} PoolMonth */

function median(values) {
	const sorted = values.toSorted((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
}

function monthAt(month, offset) {
	const date = new Date(`${month}-01T00:00:00Z`);
	date.setUTCMonth(date.getUTCMonth() + offset);
	return date.toISOString().slice(0, 7);
}

function monthIndex(month) {
	const [year, number] = month.split("-").map(Number);
	return year * 12 + number;
}

function dayAt(day, offset) {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offset);
	return date.toISOString().slice(0, 10);
}

const cents = (amount) => Math.round(amount * 100) / 100;

// Same selected declining-pool equation as the CarMax benchmark. The cash
// account balances and posted cash spending come entirely from this ledger.
/**
 * @param {readonly PoolMonth[]} history
 * @param {string} firstMonth
 */
export function projectDecliningPool(history, firstMonth, monthCount = 3) {
	if (history.length < 4) {
		return { projections: [], alternatives: [] };
	}
	const recent = history.slice(-6);
	const latest = recent[recent.length - 1];
	const rates = recent.map(({ openingCash, closingCash, spending }) => ({
		retained: closingCash / openingCash,
		spendingRate: spending / openingCash
	}));
	const retained = median(rates.map((rate) => rate.retained));
	const spendingRate = median(rates.map((rate) => rate.spendingRate));
	const lead = monthIndex(firstMonth) - monthIndex(latest.month);
	const projections = Array.from({ length: monthCount }, (_, index) => {
		const month = monthAt(firstMonth, index);
		const value =
			latest.closingCash *
			retained ** Math.max(0, lead + index - 1) *
			spendingRate;
		return { month, value: cents(value) };
	});
	// Resample a month's retention and spending rate together so each path
	// carries its own balance forward. A fixed seed makes reruns repeatable.
	let seed = 42;
	const simulations = Array.from({ length: 256 }, () => {
		let cash = latest.closingCash;
		const values = [];
		for (let step = 1; step <= lead + projections.length - 1; step++) {
			seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
			const rate = rates[Math.floor((seed / 2 ** 32) * rates.length)];
			if (step >= lead) {
				values.push(cents(cash * rate.spendingRate));
			}
			cash *= rate.retained;
		}
		return { values, total: values.reduce((sum, value) => sum + value, 0) };
	});
	const distinct = new Map();
	for (const simulation of simulations) {
		const { values } = simulation;
		if (values.some((value, index) => value !== projections[index].value)) {
			distinct.set(values.join(","), simulation);
		}
	}
	const ranked = [...distinct.values()].sort(
		(left, right) => left.total - right.total
	);
	const count = Math.min(30, ranked.length);
	// Select evenly across distinct outcomes so repeated paths do not crowd out the fan.
	const alternatives = Array.from(
		{ length: count },
		(_, index) =>
			ranked[Math.floor(((index + 0.5) * ranked.length) / count)].values
	);
	return { projections, alternatives };
}

/**
 * @param {readonly PoolMonth[]} history
 * @param {string} asOf
 */
export function projectDecliningPoolWeek(history, asOf) {
	const dates = Array.from({ length: 7 }, (_, index) => dayAt(asOf, index + 1));
	const firstMonth = dates[0].slice(0, 7);
	const lastMonth = dates[dates.length - 1].slice(0, 7);
	const monthly = projectDecliningPool(
		history,
		firstMonth,
		firstMonth === lastMonth ? 1 : 2
	);
	if (!monthly.projections.length) {
		return { projections: [], alternatives: [] };
	}
	const toDays = (path) =>
		dates.map((date) => {
			const month = date.slice(0, 7);
			const daysInMonth = Number(dayAt(`${monthAt(month, 1)}-01`, -1).slice(8));
			return cents(path[month === firstMonth ? 0 : 1] / daysInMonth);
		});
	const central = toDays(monthly.projections.map(({ value }) => value));
	const alternatives = new Map();
	for (const path of monthly.alternatives.map(toDays)) {
		if (path.some((value, index) => value !== central[index])) {
			alternatives.set(path.join(","), path);
		}
	}
	return {
		projections: dates.map((date, index) => ({ date, value: central[index] })),
		alternatives: [...alternatives.values()]
	};
}
