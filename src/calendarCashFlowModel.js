import { calendarCashFlowTrees } from "./calendarCashFlowTrees.js";

export const minimumForecastMonths = 4;
export const maximumForecastMonths = 12;

/** @typedef {{ income: number, spending: number }} MonthlyHistory */
/** @typedef {ReadonlyArray<ReadonlyArray<number>>} Tree */

const mean = (values) =>
	values.reduce((sum, value) => sum + value, 0) / values.length;

function median(values) {
	const sorted = values.toSorted((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * @param {readonly Tree[]} trees
 * @param {readonly number[]} features
 */
export function evaluateCalendarTrees(trees, features) {
	let value = 0;
	for (const tree of trees) {
		let node = tree[0];
		while (node[0] !== -1) {
			const [feature, threshold, left, right] = node;
			node = tree[features[feature] <= threshold ? left : right];
		}
		value += node[1];
	}
	return value;
}

// Order and normalization also define the training inputs in train_calendar_cash_flow.py.
/**
 * @param {readonly MonthlyHistory[]} history
 * @param {number} month
 * @param {number} lead
 */
export function calendarFeatures(history, month, lead) {
	const scale = mean(
		history.slice(-6).map(({ income, spending }) => income + spending)
	);
	const normalized = history.map(({ income, spending }) => {
		const denominator = scale || 1;
		return { income: income / denominator, spending: spending / denominator };
	});
	const features = [lead, month];
	for (const window of [3, 6, 12]) {
		const recent = normalized.slice(-window);
		const net = recent.map(({ income, spending }) => income - spending);
		features.push(
			mean(recent.map(({ income }) => income)),
			mean(recent.map(({ spending }) => spending)),
			median(net),
			mean(net.map(Math.abs)),
			mean(net.map((value) => Number(value > 0)))
		);
	}
	for (const { income, spending } of normalized.slice(-3).reverse()) {
		features.push(income - spending);
	}
	return { features, scale };
}

/**
 * @param {readonly MonthlyHistory[]} history
 * @param {number} month
 * @param {number} lead
 */
export function predictCalendarCashFlow(history, month, lead) {
	const { features, scale } = calendarFeatures(history, month, lead);
	if (scale === 0) return { value: 0, low: 0, high: 0 };
	const projected =
		evaluateCalendarTrees(calendarCashFlowTrees.median, features) * scale;
	const low =
		evaluateCalendarTrees(calendarCashFlowTrees.low, features) * scale;
	const high =
		evaluateCalendarTrees(calendarCashFlowTrees.high, features) * scale;
	return {
		value: projected,
		low: Math.min(projected, low, high),
		high: Math.max(projected, low, high)
	};
}
