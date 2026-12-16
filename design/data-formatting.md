# Data Formatting

> Rules for displaying numbers, currency, percentages, and dates.
> Consistent formatting is critical in a finance application — inconsistency erodes trust.
> All financial data uses **JetBrains Mono** (`font-mono`) exclusively — never Geist.

---

## Currency & Numbers

| Format | Rule | Example | Font |
|---|---|---|---|
| Thousands separator | Comma (`,`) by default — configurable via `UserPreferences` in future | `1,234,567` | JetBrains Mono |
| Decimal places | Always exactly **2** for currency values | `100.00` | JetBrains Mono |
| Negative amount | Minus prefix, `text-negative-text` (`--color-negative-text` `#B91C1C`) | `-1,234.56 PLN` | JetBrains Mono |
| Positive income | Plus prefix, `text-positive-text` (`--color-positive-text` `#047857`) | `+1,500.00 PLN` | JetBrains Mono |
| Neutral amount | No prefix, `text` color (`--color-text`) | `1,234.56 PLN` | JetBrains Mono |
| Currency symbol position | **After** the number, space-separated | `1,234.56 PLN` | JetBrains Mono |
| Zero amount | Show as `0.00`, `text-text-muted` color (`--color-text-muted`) | `0.00 PLN` | JetBrains Mono |
| Secondary value (an account's balance on a picker row, components.md §6) | Minus prefix on a negative balance (`formatAmount` writes it; the span recolours it `text-negative-text`); the currency code follows when the workspace has more than one currency; muted for zero and positive, `text-text` on a selected row | `1,234.56 PLN` | JetBrains Mono, 12px, weight 400, `tabular-nums` |

---

## Percentages

| Context | Rule | Example | Font |
|---|---|---|---|
| Integer | No decimal places | `78%` | JetBrains Mono |
| Fractional | One decimal place | `35.5%` | JetBrains Mono |
| Budget progress | No decimal; cap display at `>999%` for extreme overages | `125%`, `>999%` | JetBrains Mono |

---

## Dates

| Context | Format | Example | Font |
|---|---|---|---|
| Table cells | ISO `YYYY-MM-DD` | `2026-02-16` | JetBrains Mono |
| Page header breadcrumb | Short month + full year | `Feb 2026` | JetBrains Mono |
| Context selector (period) | Short month + full year | `Feb 2026` | JetBrains Mono |
| Month label (stepper, month empty state) | Full month + year | `October 2026` | JetBrains Mono |
| Period name (period cards, picker, budget data view) | App-generated monthly name: full month + year, shown in the UI language at display time; a typed name as typed | `October 2026`, `październik 2026` (pl) | The host's register (interface font on a card, row or trigger; JetBrains Mono where it labels a figure) |
| Timestamp (last calculated) | Date + time, 12h | `3/23/2026, 11:14 AM` | JetBrains Mono |
| In a sentence (the planned item's delete confirmation) | `formatFullDate`: short month, day and year in the UI language (`Nov 17 2026`; `17.11.2026` in the eu number style) | `Nov 17 2026` | JetBrains Mono, the sentence's `font-mono tabular-nums` span |

---

## Rules

- **Never** format negative amounts with parentheses — `(100.00)` is forbidden; use `-100.00`
- **Never** place the currency symbol before the number — `PLN 100.00` is wrong; use `100.00 PLN`
- Thousands separator default is comma (`,`); will be configurable via `UserPreferences.number_format` in a future epic
- Right-align all amount columns in tables so decimal points visually align
- Amounts in inline text (toasts, descriptions) follow the same rules: `150.00 PLN`, not `PLN150`
- A currency's name follows the UI language wherever it is shown; a label that pairs code and name reads `CODE - Name` with a plain hyphen (`PLN - Polish Zloty` in English, `PLN - złoty polski` in Polish): the browser's `Intl.DisplayNames` supplies the name and the catalog's English name is the fallback for a currency it cannot name
- All numbers, amounts, dates, and percentages must use **JetBrains Mono** — never Geist
- Color references for amounts use semantic tokens: `text-positive-text` for income, `text-negative-text` for expenses, `text-text-muted` for zero values
