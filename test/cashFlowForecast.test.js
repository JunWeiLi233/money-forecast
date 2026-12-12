import assert from "node:assert/strict";
import test from "node:test";

import { forecastCashFlow } from "money-forecast";

const cents = (value) => Math.round(value * 100) / 100;

function eachDay(from, to) {
	const days = [];
	for (
		let time = Date.parse(`${from}T00:00:00Z`);
		time <= Date.parse(`${to}T00:00:00Z`);
		time += 86_400_000
	) {
		days.push(new Date(time).toISOString().slice(0, 10));
	}
	return days;
}

function rows(merchant, amount, days) {
	return days.map((postedAt) => ({
		id: `${merchant} ${postedAt} ${amount}`,
		postedAt,
		merchant,
		amount
	}));
}

const paidTo = (ledger, merchant) =>
	ledger.filter((row) => row.merchant === merchant).map(({ id }) => id);

function steadyLedger(through) {
	const days = eachDay("2026-01-01", through);
	return [
		...rows("Market", -10, days),
		...rows(
			"Payroll",
			3000,
			days.filter((day) => day.endsWith("-15"))
		)
	];
}

function forecast(ledger, asOf, options = {}) {
	return forecastCashFlow({ ledger, commitments: [], asOf, ...options });
}

function width([low, high]) {
	return high - low;
}

test("known commitments are counted exactly and their past payments stay out of day-to-day spending", () => {
	const ledger = [
		...rows("Rent", -1200, ["2026-08-01", "2026-09-01", "2026-10-01"]),
		...rows("Old gym", -40, ["2026-08-05", "2026-09-05"])
	];
	const current = [
		{ amount: 1250.5, rowIds: paidTo(ledger, "Rent") },
		{ amount: 59.99, rowIds: [] }
	];
	const spending = (commitments) =>
		forecastCashFlow({ ledger, commitments, asOf: "2026-10-24" }).map(
			(month) => month.spending
		);

	assert.deepEqual(
		spending([...current, { amount: 0, rowIds: paidTo(ledger, "Old gym") }]),
		[1310.49, 1310.49, 1310.49]
	);
	assert.ok(
		spending(current).every((amount) => amount > 1310.49),
		"payments to a merchant that is not a commitment count as day-to-day spending"
	);
});

test("a payer who pays the same amount every month is projected to the cent", () => {
	const ledger = rows("Payroll", 2400.37, [
		"2026-03-25",
		"2026-04-24",
		"2026-05-25",
		"2026-06-25"
	]);

	assert.deepEqual(
		forecast(ledger, "2026-06-28").map(({ income }) => income),
		[2400.37, 2400.37, 2400.37]
	);
});

test("a one-off deposit and a payer silent for more than 45 days are not projected", () => {
	const payroll = rows("Payroll", 2400, [
		"2026-04-25",
		"2026-05-25",
		"2026-06-25"
	]);
	const incomeWith = (merchant, amount, days) =>
		forecast([...payroll, ...rows(merchant, amount, days)], "2026-06-28")[0]
			.income;

	assert.equal(incomeWith("Tax refund", 900, ["2026-06-20"]), 2400);
	assert.equal(
		incomeWith("Marketplace", 300, ["2026-06-05", "2026-06-19"]),
		2400,
		"two deposits in one calendar month are not a monthly payer"
	);
	assert.equal(
		incomeWith("Old client", 500, ["2026-04-13", "2026-05-13"]),
		2400,
		"last paid 46 days ago"
	);
	assert.equal(
		incomeWith("Client", 500, ["2026-04-14", "2026-05-14"]),
		2900,
		"last paid 45 days ago"
	);
});

test("a payer whose deposits vary is projected nearer its recent deposits", () => {
	const paid = (amounts) =>
		amounts.map((amount, index) => ({
			postedAt: `2026-0${index + 4}-10`,
			merchant: "Freelance",
			amount
		}));
	const income = (ledger) => forecast(ledger, "2026-06-20")[0].income;
	const mean = 4000 / 3;

	const rising = income(paid([1000, 1000, 2000]));
	assert.ok(rising > mean && rising < 2000, `${rising}`);
	const falling = income(paid([2000, 1000, 1000]));
	assert.ok(falling < mean && falling > 1000, `${falling}`);
	assert.equal(
		income(paid([1000, 1000, 2000]).toReversed()),
		rising,
		"the order of the ledger rows does not matter"
	);
	assert.equal(
		income(paid([1000, 2000])),
		1666.67,
		"the latest deposit counts twice as much as the one before it"
	);
});

test("a payer paid every two weeks is projected at about 2.17 deposits a month", () => {
	const income = (ledger, asOf) => forecast(ledger, asOf)[0].income;

	assert.equal(
		income(
			rows("Northwind Payroll", 2185.4, [
				"2026-03-06",
				"2026-03-20",
				"2026-04-03",
				"2026-04-17",
				"2026-05-01",
				"2026-05-15",
				"2026-05-29",
				"2026-06-12"
			]),
			"2026-06-20"
		),
		4751.29
	);
});

test("a payer paid once a month is projected exactly as before", () => {
	const income = (ledger, asOf) => forecast(ledger, asOf)[0].income;

	assert.equal(
		income(
			rows("Payroll", 2400, [
				"2026-03-27",
				"2026-04-24",
				"2026-05-29",
				"2026-06-26"
			]),
			"2026-06-30"
		),
		2400
	);
});

test("deposits from one payer on one day count as one deposit", () => {
	const income = (ledger, asOf) => forecast(ledger, asOf)[0].income;

	assert.equal(
		income(
			[
				...rows("Acme", 2000, ["2026-04-15", "2026-05-15", "2026-06-15"]),
				...rows("Acme", 300, ["2026-04-15", "2026-05-15", "2026-06-15"])
			],
			"2026-06-20"
		),
		2300
	);
});

test("a payer with few or uneven deposits is paid once a month, as before", () => {
	const income = (ledger, asOf) => forecast(ledger, asOf)[0].income;

	assert.equal(
		income(rows("Gift", 200, ["2026-06-30", "2026-07-01"]), "2026-07-10"),
		200
	);
	assert.equal(
		income(
			[
				...rows("Shop", 35, ["2026-06-28"]),
				...rows("Shop", 52, ["2026-07-02"])
			],
			"2026-07-10"
		),
		46.33
	);
	assert.equal(
		income(
			[
				...rows("Acme", 2400, ["2026-05-29"]),
				...rows("Acme", 800, ["2026-06-01"]),
				...rows("Acme", 2400, ["2026-06-26"])
			],
			"2026-07-10"
		),
		1942.86
	);
});

test("a payer whose smallest recent deposit is under half the largest is paid once a month, as before", () => {
	const income = (ledger, asOf) => forecast(ledger, asOf)[0].income;

	assert.equal(
		income(
			[
				...rows("Acme Corp", 4000, [
					"2026-02-25",
					"2026-03-25",
					"2026-04-25",
					"2026-05-25",
					"2026-06-25"
				]),
				...rows("Acme Corp", 50, [
					"2026-03-05",
					"2026-03-15",
					"2026-04-05",
					"2026-04-15",
					"2026-05-05",
					"2026-05-15",
					"2026-06-05",
					"2026-06-15"
				])
			],
			"2026-06-27"
		),
		2307.35,
		"a salary and two reimbursements a month from one payer"
	);
	const everyTwoWeeks = (smallest) => [
		...rows("Payroll", 2000, ["2026-05-08", "2026-05-22", "2026-06-19"]),
		...rows("Payroll", smallest, ["2026-06-05"])
	];
	assert.equal(income(everyTwoWeeks(1000), "2026-06-20"), 3768.45);
	assert.equal(income(everyTwoWeeks(999.99), "2026-06-20"), 1733.33);
});

test("a payer paid twice a month averages 2 deposits a month over a year", () => {
	const ledger = rows(
		"Payroll",
		2000,
		eachDay("2025-09-01", "2027-02-28").filter(
			(day) => day.endsWith("-01") || day.endsWith("-15")
		)
	);
	const year = eachDay("2026-03-01", "2027-02-28");
	const average =
		year.reduce((sum, asOf) => sum + forecast(ledger, asOf)[0].income, 0) /
		year.length;

	assert.ok(Math.abs(average - 4000) < 40, `${average} a month`);
});

test("day-to-day spending scales with the length of the target month", () => {
	const ledger = rows("Market", -10, eachDay("2026-10-01", "2026-12-31"));
	const spending = new Map(
		forecast(ledger, "2026-12-31", { months: 14 }).map((month) => [
			month.month,
			month.spending
		])
	);

	assert.equal(spending.get("2027-01"), 310);
	assert.equal(spending.get("2027-02"), 280);
	assert.equal(spending.get("2027-04"), 300);
	assert.equal(spending.get("2028-02"), 290);
});

test("a partial current month does not pull the forecast down", () => {
	const ledger = rows("Market", -10, eachDay("2026-03-01", "2026-05-10"));
	const [june] = forecast(ledger, "2026-05-10");

	assert.equal(june.month, "2026-06");
	assert.equal(june.spending, 300);
});

test("days without spending count as zero in the daily rate", () => {
	const mondays = eachDay("2026-03-02", "2026-05-31").filter(
		(_, index) => index % 7 === 0
	);
	const [june] = forecast(rows("Market", -70, mondays), "2026-05-31");

	assert.ok(june.spending > 270 && june.spending < 330, `${june.spending}`);
});

test("recent spending weighs more than older spending", () => {
	const ledger = [
		...rows("Market", -10, eachDay("2026-01-01", "2026-04-30")),
		...rows("Market", -20, eachDay("2026-05-01", "2026-06-29"))
	];
	const [july] = forecast(ledger, "2026-06-29");
	const allHistoryDailyAverage = (120 * 10 + 60 * 20) / 180;

	assert.ok(july.spending > allHistoryDailyAverage * 31, `${july.spending}`);
	assert.ok(july.spending < 20 * 31, `${july.spending}`);
});

test("spending from 45 days ago counts half as much as today's", () => {
	const historyStart = {
		postedAt: "2026-03-01",
		merchant: "Opening deposit",
		amount: 1
	};
	const spendingAfter = (postedAt) =>
		forecast(
			[historyStart, { postedAt, merchant: "Market", amount: -900 }],
			"2026-06-14"
		)[0].spending;
	const today = spendingAfter("2026-06-14");
	const earlier = spendingAfter("2026-04-30");

	assert.ok(today > 0);
	assert.ok(Math.abs(today - 2 * earlier) <= 0.02, `${today} ${earlier}`);
});

test("a shorter fitted spending half-life puts more weight on recent activity", () => {
	const ledger = [
		...rows("Market", -10, eachDay("2026-01-01", "2026-04-30")),
		...rows("Market", -30, eachDay("2026-05-01", "2026-06-30"))
	];
	const asOf = "2026-06-30";
	const shipped = forecast(ledger, asOf);
	assert.deepEqual(
		forecast(ledger, asOf, { spendingHalfLifeDays: 45 }),
		shipped
	);
	const [faster] = forecast(ledger, asOf, { spendingHalfLifeDays: 21 });
	const [slower] = forecast(ledger, asOf, { spendingHalfLifeDays: 90 });
	assert.ok(faster.spending > shipped[0].spending);
	assert.ok(slower.spending < shipped[0].spending);
});

test("rows posted after asOf do not change the forecast", () => {
	const ledger = [
		...steadyLedger("2026-08-31"),
		...rows("Travel", -900, ["2026-05-20", "2026-07-20"])
	];

	assert.deepEqual(
		forecast(ledger, "2026-06-30"),
		forecast(
			ledger.filter(({ postedAt }) => postedAt <= "2026-06-30"),
			"2026-06-30"
		)
	);
});

test("transfers between the user's accounts add no income or spending to the forecast", () => {
	const ledger = steadyLedger("2026-10-24");
	const transfers = eachDay("2026-01-01", "2026-10-24")
		.filter((day) => day.endsWith("-02"))
		.flatMap((postedAt) => [
			{
				postedAt,
				merchant: "Transfer to savings",
				category: "Transfer",
				amount: -500
			},
			{
				postedAt,
				merchant: "Transfer from checking",
				category: "Transfer",
				amount: 500
			}
		]);

	assert.deepEqual(
		forecast([...ledger, ...transfers], "2026-10-24"),
		forecast(ledger, "2026-10-24")
	);
});

test("the likely range needs three past months to replay", () => {
	const range = (ledger, asOf) => forecast(ledger, asOf)[0].netRange;

	assert.equal(range(steadyLedger("2026-04-30"), "2026-04-30"), null);
	assert.equal(
		range(steadyLedger("2026-05-30"), "2026-05-30"),
		null,
		"the current month is not over"
	);
	assert.equal(
		range(
			steadyLedger("2026-05-31").filter(
				({ postedAt }) => postedAt > "2026-01-01"
			),
			"2026-05-31"
		),
		null,
		"the ledger does not cover the whole first month"
	);
	assert.deepEqual(
		range(steadyLedger("2026-05-31"), "2026-05-31"),
		[2700, 2700]
	);
});

test("the likely range has zero width when every month repeats exactly", () => {
	assert.deepEqual(
		forecast(steadyLedger("2026-06-30"), "2026-06-30").map(
			({ month, netRange }) => [month, netRange]
		),
		[
			["2026-07", [2690, 2690]],
			["2026-08", [2690, 2690]],
			["2026-09", [2700, 2700]]
		]
	);
});

test("what a commitment cost in the past does not widen the likely range", () => {
	const ledger = [
		...steadyLedger("2026-06-30"),
		...rows("Rent", -900, ["2026-01-01", "2026-02-01", "2026-03-01"]),
		...rows("Rent", -1000, ["2026-04-01", "2026-05-01", "2026-06-01"])
	];
	const [july] = forecastCashFlow({
		ledger,
		commitments: [{ amount: 1000, rowIds: paidTo(ledger, "Rent") }],
		asOf: "2026-06-30"
	});

	assert.deepEqual(july, {
		month: "2026-07",
		income: 3000,
		spending: 1310,
		netRange: [1690, 1690]
	});
});

test("the likely range is wider for a noisier history and always contains the forecast net", () => {
	const withTrips = (cost) => [
		...steadyLedger("2026-06-30"),
		...rows("Travel", -cost, ["2026-02-20", "2026-04-20", "2026-06-20"])
	];
	const calm = forecast(withTrips(200), "2026-06-30");
	const noisy = forecast(withTrips(600), "2026-06-30");

	const steady = forecast(steadyLedger("2026-06-30"), "2026-06-30");

	assert.ok(width(calm[0].netRange) > 0);
	assert.ok(width(noisy[0].netRange) > width(calm[0].netRange));
	for (const { month, income, spending, netRange } of [
		...steady,
		...calm,
		...noisy
	]) {
		const [low, high] = netRange;
		const net = cents(income - spending);
		assert.ok(low <= net && net <= high, `${month}: ${low} ${net} ${high}`);
	}
});

test("the likely range replays each past month from what had posted before it", () => {
	const ledger = [
		...steadyLedger("2026-06-30"),
		...rows("New job", 1000, ["2026-04-20", "2026-05-20", "2026-06-20"])
	];
	const [july] = forecast(ledger, "2026-06-30");
	const missedInMarchToJune = [0, 1000, 1000, 0];
	const half =
		1.2816 *
		Math.sqrt(
			missedInMarchToJune.reduce((sum, missed) => sum + missed ** 2, 0) /
				missedInMarchToJune.length
		);

	assert.equal(july.income, 4000);
	assert.equal(july.spending, 310);
	assert.deepEqual(july.netRange, [cents(3690 - half), cents(3690 + half)]);
});

test("target months follow the month of asOf and cross into the next year", () => {
	const months = (asOf, options) =>
		forecast([], asOf, options).map(({ month }) => month);

	assert.deepEqual(months("2026-10-24"), ["2026-11", "2026-12", "2027-01"]);
	assert.deepEqual(months("2026-12-31"), ["2027-01", "2027-02", "2027-03"]);
	assert.deepEqual(months("2026-12-01", { months: 1 }), ["2027-01"]);
});

test("an empty ledger forecasts only the known commitments", () => {
	assert.deepEqual(
		forecastCashFlow({
			ledger: [],
			commitments: [{ amount: 900, rowIds: [] }],
			asOf: "2026-10-24",
			months: 2
		}),
		[
			{ month: "2026-11", income: 0, spending: 900, netRange: null },
			{ month: "2026-12", income: 0, spending: 900, netRange: null }
		]
	);
});

test("a commitment that does not name the rows that paid it is an error", () => {
	assert.throws(
		() =>
			forecastCashFlow({
				ledger: rows("Rent", -900, ["2026-09-01", "2026-10-01"]),
				commitments: [{ name: "Rent", amount: 900 }],
				asOf: "2026-10-24"
			}),
		TypeError
	);
});

test("one bonus or short check among six paychecks keeps the pay rhythm and stays out of the amount", () => {
	const income = (ledger) => forecast(ledger, "2026-06-20")[0].income;
	const paydays = [
		"2026-03-06",
		"2026-03-20",
		"2026-04-03",
		"2026-04-17",
		"2026-05-01",
		"2026-05-15",
		"2026-05-29",
		"2026-06-12"
	];
	const steady = income(rows("Payroll", 2000, paydays));
	const oddOn = (day, amount) => [
		...rows(
			"Payroll",
			2000,
			paydays.filter((payday) => payday !== day)
		),
		...rows("Payroll", amount, [day])
	];

	assert.equal(steady, 4348.21);
	assert.equal(
		income(oddOn("2026-05-15", 4200)),
		steady,
		"a bonus paid with a paycheck"
	);
	assert.equal(income(oddOn("2026-05-29", 950)), steady, "a short check");
	for (const [day, amount] of [
		["2026-05-18", 5000],
		["2026-05-22", 5000],
		["2026-05-22", 45]
	]) {
		assert.equal(
			income([
				...rows("Payroll", 2000, paydays),
				...rows("Payroll", amount, [day])
			]),
			steady,
			`${amount} on ${day}, a day of its own`
		);
	}
});

test("a bonus paid with a weekly paycheck keeps the weekly rhythm", () => {
	const income = (ledger) => forecast(ledger, "2026-06-20")[0].income;
	const fridays = eachDay("2026-04-03", "2026-06-19").filter(
		(_, index) => index % 7 === 0
	);
	const steady = income(rows("Payroll", 1000, fridays));

	assert.equal(steady, 4348.21);
	assert.equal(
		income([
			...rows(
				"Payroll",
				1000,
				fridays.filter((day) => day !== "2026-06-05")
			),
			...rows("Payroll", 3200, ["2026-06-05"])
		]),
		steady
	);
});

test("one last odd deposit does not keep a payer whose paychecks stopped", () => {
	const paychecks = rows("Payroll", 2000, [
		"2026-02-06",
		"2026-02-20",
		"2026-03-06",
		"2026-03-20",
		"2026-04-03",
		"2026-04-17"
	]);
	const payout = rows("Payroll", 300, ["2026-05-20"]);

	assert.equal(forecast([...paychecks, ...payout], "2026-06-02")[0].income, 0);
});

test("a bonus or a short check on a monthly payday keeps the payer until the next payday", () => {
	const paydays = [
		"2026-06-25",
		"2026-07-24",
		"2026-08-25",
		"2026-09-25",
		"2026-10-23",
		"2026-11-25"
	];
	for (const december of [10000, 1800]) {
		const ledger = [
			...rows("Payroll", 4000, paydays),
			...rows("Payroll", december, ["2026-12-24"])
		];
		for (const asOf of eachDay("2026-12-24", "2027-01-24")) {
			assert.equal(
				forecast(ledger, asOf)[0].income,
				4000,
				`${december} on 2026-12-24, as of ${asOf}`
			);
		}
	}
});

test("a new payer's short first check still counts as a month of pay", () => {
	const ledger = [
		...rows("Payroll", 400, ["2026-09-25"]),
		...rows("Payroll", 1000, [
			"2026-10-02",
			"2026-10-09",
			"2026-10-16",
			"2026-10-23",
			"2026-10-30"
		])
	];

	assert.equal(forecast(ledger, "2026-10-30")[0].income, 4348.21);
});

test("a payer moving from weekly to biweekly pay is not projected above its new pay", () => {
	const ledger = [
		...rows(
			"Payroll",
			1000,
			eachDay("2026-04-03", "2026-06-05").filter((_, index) => index % 7 === 0)
		),
		...rows("Payroll", 2000, ["2026-06-12", "2026-06-26", "2026-07-10"])
	];

	for (const asOf of eachDay("2026-07-10", "2026-07-23")) {
		assert.ok(forecast(ledger, asOf)[0].income <= 4348.21, asOf);
	}
});
