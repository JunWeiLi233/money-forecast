# Money Forecast

Cash-flow and spending models extracted from [MonkeyFinance](https://github.com/JunWeiLi233/monkeyfinance). The JavaScript package runs locally with Node.js 22 or later and has no runtime dependencies.

```sh
npm test
```

From a checkout, import the models from `./src/index.js`.

```js
import { forecastCashFlow } from "./src/index.js";

const nextThreeMonths = forecastCashFlow({
  asOf: "2026-04-30",
  ledger: [
    { postedAt: "2026-03-15", merchant: "Payroll", amount: 3000 },
    { postedAt: "2026-04-15", merchant: "Payroll", amount: 3000 },
    { postedAt: "2026-04-20", merchant: "Market", amount: -80 }
  ],
  commitments: [{ amount: 1200, rowIds: [] }]
});
```

## Models

- **Cash flow.** `forecastCashFlow({ ledger, commitments, asOf, months?, spendingHalfLifeDays?, categorizedIncomeOnly? })` projects recurring income and spending from signed transactions and known monthly commitments. Use positive amounts for deposits and negative amounts for spending. Each commitment has a positive monthly `amount` and a `rowIds` array of past payments already covered by that commitment. `prepareCashFlow` and `projectCashFlow` expose the preprocessing and projection steps independently.
- **Calendar cash flow.** `calendarForecastFromLedger(rows, asOf, currency)` takes signed rows with `date`, `amount`, and `category` and returns weekly, three-month, and twelve-month net cash-flow projections. Pass rows for one currency and ISO calendar dates. The model requires four complete months after the first posting month. `predictCalendarCashFlow(history, month, lead)` scores oldest-first monthly totals with nonnegative `income` and `spending`, a target calendar month from 1 through 12, and a positive lead. The bundled trees were trained on the public Berka ledger. The source archive checksum is recorded in the tree file.
- **Declining cash pool.** `projectDecliningPool(history, firstMonth, monthCount = 3)` estimates spending and simulates alternative spending paths using recent monthly cash retention and spending rates. Supply at least four complete, oldest-first entries with `month` (`YYYY-MM`), positive `openingCash`, positive `closingCash`, and nonnegative `spending`. Set `firstMonth` after the last history month. `projectDecliningPoolWeek(history, asOf)` projects the seven calendar days after `asOf`.

The tests cover the original forecast behavior, including parity between the bundled tree evaluator and native LightGBM for a reference input.
