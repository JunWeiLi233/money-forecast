import { projectCashFlow } from "./cashFlowModel.js";

// Money moved between the user's own accounts. The ledger lists it, but it is
// neither money in nor money out.
function isTransfer({ category }) {
	return category === "Transfer";
}

function moneyInAndOut(items) {
	const counted = items.filter((item) => !isTransfer(item));
	return {
		deposits: counted.filter(({ amount }) => amount > 0),
		purchases: counted.filter(({ amount }) => amount < 0)
	};
}

/**
 * @param {{ ledger: { id?: string, merchant: string, category?: string, postedAt: string, amount: number }[],
 *   commitments: { amount: number, rowIds: readonly string[] }[],
 *   asOf: string, categorizedIncomeOnly?: boolean }} input
 */
export function prepareCashFlow({ ledger, commitments, asOf, categorizedIncomeOnly = false }) {
	const paid = new Set();
	for (const { rowIds } of commitments) {
		for (const id of rowIds) {
			paid.add(id);
		}
	}
	const { deposits, purchases } = moneyInAndOut(ledger);
	// Preserve payer grouping without sending merchant names or transaction IDs.
	const payers = new Map();
	const eligibleDeposits = deposits.filter(({ category, postedAt }) =>
		postedAt <= asOf && (!categorizedIncomeOnly || category === "Income")
	);
	const incomes = eligibleDeposits.map(({ merchant, postedAt, amount }) => {
		if (!payers.has(merchant)) payers.set(merchant, payers.size);
		return { merchant: payers.get(merchant), postedAt, amount };
	});
	const spending = new Map();
	for (const { id, postedAt, amount } of purchases) {
		if (!paid.has(id) && postedAt <= asOf) {
			spending.set(postedAt, (spending.get(postedAt) ?? 0) + amount);
		}
	}
	return {
		asOf,
		start: ledger.reduce((first, { postedAt }) => postedAt < first ? postedAt : first, asOf),
		committed: commitments.reduce((sum, { amount }) => sum + amount, 0),
		deposits: incomes,
		dayToDay: Array.from(spending, ([postedAt, amount]) => ({ postedAt, amount }))
	};
}

export function forecastCashFlow({ months, spendingHalfLifeDays, ...input }) {
	return projectCashFlow(prepareCashFlow(input), { months, spendingHalfLifeDays });
}
