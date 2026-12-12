# Cash-Flow and Spending Forecasts

Money Forecast projects income, spending, and net cash flow from transaction history or monthly cash balances. This Python package contains three models from [MonkeyFinance](https://github.com/JunWeiLi233/monkeyfinance).

## Quick start

Use Python 3.10 or newer. Install the package in your virtual environment from a local checkout. Inference uses the Python standard library and the bundled model weights.

```sh
python -m pip install .
```

Run this example in Python to forecast the next three months.

```python
from money_forecast import forecast_cash_flow

forecast = forecast_cash_flow(
    as_of="2026-04-30",
    ledger=[
        {"postedAt": "2026-03-15", "merchant": "Payroll", "amount": 3000},
        {"postedAt": "2026-04-15", "merchant": "Payroll", "amount": 3000},
        {"postedAt": "2026-04-20", "merchant": "Market", "amount": -80},
    ],
    commitments=[{"amount": 1200, "rowIds": []}],
)
for point in forecast:
    print(point["month"], point["income"], point["spending"])
```

| Month | Projected income | Projected spending |
| --- | ---: | ---: |
| 2026-05 | 3,000.00 | 1,263.08 |
| 2026-06 | 3,000.00 | 1,261.04 |
| 2026-07 | 3,000.00 | 1,263.08 |

## Forecast models

| Model | Input | Output |
| --- | --- | --- |
| Recurring cash flow | Signed ledger transactions and known monthly commitments | Monthly income and spending, with a net range when enough history is available to replay |
| Calendar LightGBM | Signed ledger transactions in one currency | Net cash flow for the next seven days, three full months, and twelve full months, with alternative paths |
| Declining cash pool | Monthly opening cash, closing cash, and spending | Monthly or seven-day spending estimates with simulated alternative paths |

### Recurring cash flow

The model estimates how often each payer deposits money and gives more weight to recent deposits. It adds known commitments to a forecast of day-to-day spending, weighted toward recent transactions. When enough history is available, it replays prior months to estimate a net cash-flow range.

### Calendar LightGBM

The calendar model uses the target month, forecast lead, and summaries of recent income, spending, and net cash flow. It scales features by recent gross activity so the same trees can score histories of different sizes.

The bundled trees were trained on the earliest 56 of 70 complete months from the public Berka ledger. The original training run reserved the final 14 months for evaluation. It fit a central estimate with absolute-error loss and separate trees for the 20th and 80th percentiles. The [tree export](money_forecast/trees.json) comes from the Berka archive with SHA-256 `dfd5e9490eb5a668e4465af8af3fcb8b607e9e4df75727d551f3e177ccfdd5af`.

### Declining cash pool

The model uses recent ratios of closing cash to opening cash and spending to opening cash. It projects how much cash carries into future months and resamples paired ratios to simulate spending paths. A fixed seed makes repeated calls with the same input reproducible.

## Verify the bundled models

```sh
python -m unittest discover -s tests -v
```

| Test suite | Passing tests | Coverage |
| --- | ---: | --- |
| Recurring cash flow | 33 | Pay schedules, commitments, transfer exclusion, and replay-based ranges |
| Calendar LightGBM | 4 | Native LightGBM reference parity, feature construction, and forecast horizons |
| Declining cash pool | 4 | Central estimates, reproducible paths, and weeks spanning a month boundary |

The tree evaluator matches native LightGBM within `1e-12` for the central and both quantile tree ensembles on the bundled reference input. The table reports implementation checks. Forecast accuracy on held-out data requires a separate backtest.

## Use your own transactions

- **Recurring cash flow.** Call `forecast_cash_flow(ledger, commitments, as_of)`. Ledger rows use `postedAt`, `merchant`, and a signed `amount`. Use positive amounts for deposits and negative amounts for spending. For each commitment, provide a positive monthly `amount` and the `rowIds` of past payments already covered. The default is three months. Pass `months`, `spending_half_life_days`, or `categorized_income_only` to change the projection settings. `prepare_cash_flow` and `project_cash_flow` expose the two steps separately.
- **Calendar cash flow.** Call `calendar_forecast_from_ledger(rows, as_of, currency)`. Use `date`, signed `amount`, and `category` for each row, with ISO dates and one currency per call. The model requires four complete months after the first posting month. To score monthly aggregates directly, call `predict_calendar_cash_flow(history, month, lead)` with oldest-first nonnegative `income` and `spending` totals, a calendar month from 1 through 12, and a positive lead.
- **Declining cash pool.** Call `project_declining_pool(history, first_month, month_count=3)` or `project_declining_pool_week(history, as_of)`. Supply at least four complete, oldest-first rows with `month` in `YYYY-MM` format, positive `openingCash` and `closingCash`, and nonnegative `spending`. For monthly projections, set `first_month` after the last history month.

The public functions are exported from [`money_forecast/__init__.py`](money_forecast/__init__.py).
