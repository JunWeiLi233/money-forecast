import assert from "node:assert/strict";
import { test } from "node:test";

import {
	projectDecliningPool,
	projectDecliningPoolWeek
} from "money-forecast";

const history = [
	{ month: "2026-08", openingCash: 1000, closingCash: 900, spending: 100 },
	{ month: "2026-09", openingCash: 900, closingCash: 990, spending: 180 },
	{ month: "2026-10", openingCash: 990, closingCash: 792, spending: 198 },
	{ month: "2026-11", openingCash: 792, closingCash: 712.8, spending: 79.2 }
];

test("the central forecast and distinct simulated paths use the same account history", () => {
	const forecast = projectDecliningPool(history, "2027-01");
	assert.deepEqual(forecast.projections, [
		{ month: "2027-01", value: 96.23 },
		{ month: "2027-02", value: 86.61 },
		{ month: "2027-03", value: 77.94 }
	]);
	assert.equal(forecast.alternatives.length, 30);
	assert.equal(
		new Set(forecast.alternatives.map((path) => path.join(","))).size,
		30
	);
	assert.ok(
		forecast.alternatives.every(
			(path) => path.length === 3 && path.every((value) => value >= 0)
		)
	);
	assert.deepEqual(projectDecliningPool(history, "2027-01"), forecast);
	assert.deepEqual(projectDecliningPool(history.slice(1), "2027-01"), {
		projections: [],
		alternatives: []
	});
});

test("the seven-day forecast uses both calendar months when a week crosses a year", () => {
	const week = projectDecliningPoolWeek(history, "2026-12-28");
	assert.deepEqual(
		week.projections.map(({ date }) => date),
		[
			"2026-12-29",
			"2026-12-30",
			"2026-12-31",
			"2027-01-01",
			"2027-01-02",
			"2027-01-03",
			"2027-01-04"
		]
	);
	assert.deepEqual(
		week.projections.map(({ value }) => value),
		[3.45, 3.45, 3.45, 3.1, 3.1, 3.1, 3.1]
	);
	assert.ok(week.alternatives.length > 1);
	assert.ok(week.alternatives.every((path) => path.length === 7));
});

test("a year of forecasts extends the same model across twelve months", () => {
	const fullYear = projectDecliningPool(history, "2027-01", 12);
	assert.equal(fullYear.projections.length, 12);
	assert.equal(fullYear.projections.at(-1)?.month, "2027-12");
	assert.deepEqual(
		fullYear.projections.slice(0, 3),
		projectDecliningPool(history, "2027-01").projections
	);
	assert.equal(fullYear.alternatives.length, 30);
	assert.ok(fullYear.alternatives.every((path) => path.length === 12));
});
