import assert from "node:assert/strict";
import test from "node:test";

import { calendarForecastFromLedger } from "money-forecast";

import {
	calendarFeatures,
	evaluateCalendarTrees,
	predictCalendarCashFlow
} from "money-forecast";
import { calendarCashFlowTrees } from "../src/calendarCashFlowTrees.js";

test("exported numeric tree predictions match native LightGBM", () => {
	const features = [
		1, 11, 0.530490898151316, 0.46528792043698314, 0.12563028679966498,
		0.13981100244210332, 0.6666666666666666, 0.5651498885126764,
		0.43485011148732355, 0.15254297275934076, 0.16760378938923826,
		0.8333333333333334, 0.5812996236565484, 0.5665113315951537,
		0.07398511142833544, 0.20944397909465218, 0.6666666666666666,
		0.18189068343498932, 0.12563028679966498, -0.11191203709165565
	];
	const native = {
		median: 0.036951216237313574,
		low: -0.10857777395635695,
		high: 0.19689172032163244
	};
	for (const key of ["median", "low", "high"]) {
		assert.ok(
			Math.abs(
				evaluateCalendarTrees(calendarCashFlowTrees[key], features) -
					native[key]
			) < 1e-12
		);
	}
});

test("the forecast uses month and lead features and handles history with zero movement", () => {
	const history = Array.from({ length: 4 }, () => ({
		income: 60,
		spending: 40
	}));
	const { features, scale } = calendarFeatures(history, 2, 1);
	assert.equal(scale, 100);
	assert.equal(features.length, 20);
	assert.deepEqual(features.slice(0, 4), [1, 2, 0.6, 0.4000000000000001]);
	const output = predictCalendarCashFlow(history, 2, 1);
	assert.ok(output.low <= output.value && output.value <= output.high);
	assert.deepEqual(
		predictCalendarCashFlow(
			Array.from({ length: 4 }, () => ({ income: 0, spending: 0 })),
			2,
			1
		),
		{ value: 0, low: 0, high: 0 }
	);
});

test("the Insight forecast ignores transfers and future posts and preserves signed history", () => {
	const rows = [
		{ date: "2026-07-15", amount: -132, category: "Shopping" },
		{ date: "2026-08-16", amount: 500, category: "Income" },
		{ date: "2026-09-16", amount: -260, category: "Shopping" },
		{ date: "2026-10-16", amount: -220, category: "Shopping" },
		{ date: "2026-11-16", amount: -200, category: "Shopping" },
		{ date: "2026-12-28", amount: -80, category: "Shopping" }
	];
	const base = calendarForecastFromLedger(rows, "2026-12-28", "USD");
	const result = calendarForecastFromLedger(
		[
			...rows,
			{ date: "2026-07-17", amount: 10000, category: "Transfer" },
			{ date: "2026-12-29", amount: 10000, category: "Income" }
		],
		"2026-12-28",
		"USD"
	);
	assert.deepEqual(result, base);
	assert.equal(result.model, "calendar_lightgbm");
	assert.equal(result.monthsUsed, 4);
	assert.deepEqual(
		result.history.map(({ value }) => value),
		[-260, -220, -200, -80]
	);
	assert.deepEqual(result.categories, [{ category: "Shopping", value: 680 }]);
	assert.deepEqual(
		result.projections.map((point) => point.month),
		["2027-01", "2027-02", "2027-03"]
	);
	assert.equal(result.yearly.projections.length, 12);
	assert.equal(result.weekly.projections.length, 7);
	assert.equal(result.weekly.projections[3].date, "2027-01-01");
	assert.ok(result.weekly.alternatives.every((path) => path.length === 7));
	assert.equal(result.yearly.alternatives.length, 20);
	assert.equal(result.projections.length, 3);
	assert.deepEqual(
		result.projections.map(({ value }) => value),
		result.yearly.projections.slice(0, 3).map(({ value }) => value)
	);
	for (const [index, { value }] of result.yearly.projections.entries()) {
		const lower = result.yearly.alternatives[0][index];
		const upper = result.yearly.alternatives.at(-1)[index];
		assert.ok(lower <= value && value <= upper);
		assert.ok(
			result.yearly.alternatives.every(
				(path) => lower <= path[index] && path[index] <= upper
			)
		);
	}
	assert.equal(
		new Set(result.yearly.alternatives.map((path) => path.join(","))).size,
		20
	);
	assert.deepEqual(
		result.alternatives,
		result.yearly.alternatives.map((path) => path.slice(0, 3))
	);
	assert.ok(result.projections.every(({ value }) => Number.isFinite(value)));

	const short = calendarForecastFromLedger(rows.slice(1), "2026-12-28", "USD");
	assert.equal(short.monthsUsed, 3);
	assert.deepEqual(short.projections, []);
	assert.deepEqual(short.weekly.history, []);
});
