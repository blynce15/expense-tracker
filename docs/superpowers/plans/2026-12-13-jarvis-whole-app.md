# Jarvis module 2: the whole app — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the LynxOS connector read every part of the app (net worth, portfolio, broker cash, pension, goals, analytics) and change the everyday things (goals, recurring, pension updates, broker cash, accounts, categories) through the existing proposal → yes → confirm_change flow.

**Architecture:** Same server (api/mcp.js + api/_jarvis/). The app's pure calculations move into src/lib/rules/ (as module 1 did) so the server computes exactly what the app shows. Each new change area is one module in api/_jarvis/areas/ exposing `propose`, `check` and `apply`; confirm_change dispatches to it by the proposal's kind. getquin fetching is moved out of api/getquin.js into a shared helper both endpoints use.

**Tech Stack:** Node ESM on Vercel, @modelcontextprotocol/sdk, zod, supabase-js, Vitest.

**Spec:** docs/superpowers/specs/2026-12-13-jarvis-whole-app-design.md (module 1: docs/superpowers/specs/2026-12-13-jarvis-connector-expenses-design.md)

## Global Constraints

- Never the service_role key: every query runs as the signed-in owner (publishable key + their token), so RLS applies.
- Nothing is saved without a proposal the owner saw and confirm_change. One change per proposal. Proposals are single-use, expire after 10 minutes, are re-checked on fresh data at confirm, and are refused if their target changed since (snapshot).
- Creates use the proposal id as the new row's id, so a retried confirm never creates twice (as module 1's add).
- Same rules as the app: no account below €0; no goal (General savings included) below €0 (goalProblem / transactionGoalProblem); a new or edited account can't start below €0; archived accounts can't pay or receive; amounts 1 cent … MAX_CENTS (€9.999.999,99); one pension entry per calendar month.
- App only (Jarvis refuses and names the screen): deleting accounts ("Profile → Accounts & cards → the account → Delete"), deleting goals ("Savings → the goal → pencil → Delete goal"), settings incl. budget day, default account, profile, appearance, notifications, app lock, getquin link, pension fund setup/removal ("Profile"), archiving accounts ("Profile → Accounts & cards → the account → Archive"), deleting a pension entry ("Investments → Pension → History"), changing an account's type ("Profile → Accounts & cards → the account"), Delete all data ("Profile → Delete all data").
- "Today" = Europe/Lisbon. api/mcp.js sets `process.env.TZ = 'Europe/Lisbon'` before anything else so the app's local-time date helpers give the Lisbon date on the server.
- Explicit `.js` in every import reachable from api/; nothing reachable from api/ may import src/lib/supabase.js or use import.meta.env / localStorage.
- Money shown as €1.234,56 (formatCents). Plain short English in tool text.
- The app must behave exactly as before; old module exports keep working (re-export from rules/).
- Tool annotations: read tools readOnlyHint true; propose tools readOnlyHint false, destructiveHint false; confirm_change destructiveHint true (unchanged).
- Refusals and validation problems return isError: true (helpers return `{ error }` for reads, `{ error, choices? }` for proposals, `{ ok, text }` for confirm), as in module 1.
- `npm test` and `npm run build` pass after every task. Commit after every task, adding only the task's files by path (never .harness/ or .claude/launch.json).

## Review Focus

1. Broker cash lives inside user_settings.answers (one jsonb with name, photo, getquinUrl, pension…). A confirm that writes answers must change only brokerCash and keep every other key; and refuse if brokerCash changed since the proposal. Test: answers with name/photo/pension stay identical after a broker-cash confirm (Task 7).
2. getquin unreachable or not linked: get_net_worth, get_portfolio and get_analytics still answer the rest and say "investments not included: getquin couldn't be reached" / "getquin isn't linked". Test with a rejecting fetch (Task 3).
3. A goal take-out to a card when the savings accounts hold the goal's money in two accounts: the app takes it from the savings account with the most money; that account must not go below €0, and the goal must not go below €0. Test both refusals (Task 5).
4. Editing an account's starting balance down so that General savings (or a goal) would go below €0, or the account below €0: refused with the app's message. Test (Task 8).
5. A retried confirm for any create (goal, recurring, pension entry, account, category, goal move, goal transfer) after the first one went through: answers "Saved." and creates nothing new. Test per area via the shared framework (Task 4) plus one per area.

---

### Task 1: Shared calculations the server can load

**Files:**
- Create: `src/lib/rules/dates.js`, `src/lib/rules/analytics.js`, `src/lib/rules/networth.js`, `src/lib/rules/pension.js`, `src/lib/rules/cash.js`, `src/lib/rules/portfolio.js`
- Modify: `src/lib/dates.js`, `src/lib/analytics.js`, `src/lib/networth.js`, `src/lib/pension.js`, `src/lib/cash.js`, `src/lib/portfolio.js`, `src/lib/rules/index.js`
- Test: `tests/rules-node.test.js`

**Interfaces:**
- Produces (moved bodies unchanged, imports rewritten with `.js`): rules/dates.js `todayISO, shiftDays` (and any other pure helpers analytics needs from dates.js); rules/analytics.js `shiftMonth, monthShort, currentPeriod, shiftPeriod, periodLabel, prevLabel, isCurrentPeriod, buildAnalytics, placesFrom, verdictOf, noticings, creepOf, incomeSources, worthHistory` plus the private helpers they use; rules/networth.js `netWorthOf`; rules/pension.js `pensionSummary, isPensionDue, pensionValueOn, entryForMonth`; rules/cash.js `CURRENCIES, formatIn, cashEntries, toEuroCents, cashTotal, cashOn, withAmount, updatedText`; rules/portfolio.js every pure export of src/lib/portfolio.js.
- The old files keep their fetching/caching code (fetchAnalytics, cachedAnalytics, fetchWorthHistory, fetchPension, savePensionEntry, cachedUsdRate, fetchUsdRate…) and re-export the moved names, so no screen import changes.
- rules/index.js re-exports the new modules.

- [ ] **Step 1:** Extend `tests/rules-node.test.js`: in plain Node (as it already does for rules/index.js) dynamically import each new rules module and assert the exported names above are functions/objects. Run `npx vitest run tests/rules-node.test.js` → FAIL (files missing).
- [ ] **Step 2:** Move the bodies. Where a moved function calls something that touches Supabase or localStorage, leave that function in the old file. Note: networth.js imports shiftMonth from analytics — point it at rules/analytics.js.
- [ ] **Step 3:** `npx vitest run tests/rules-node.test.js` → PASS; `npm test` (all existing analytics/networth/pension/cash/portfolio tests unchanged) → PASS; `npm run build` → OK.
- [ ] **Step 4:** Commit `Move analytics, net worth, pension, cash and portfolio maths into src/lib/rules`.

### Task 2: getquin and the dollar rate on the server

**Files:**
- Create: `api/_jarvis/getquin.js`, `api/_jarvis/rate.js`
- Modify: `api/getquin.js`
- Test: `tests/jarvis-getquin.test.js`

**Interfaces:**
- Produces: `api/_jarvis/getquin.js` exports `isAllowed(url: URL) → boolean` and `fetchPortfolio(link: string) → Promise<portfolio>` (exactly the object api/getquin.js answers today, incl. months/days/activity/series/history and their `*_error` fallbacks); throws on an unreadable page or a disallowed link. Also `priceSeries(isin, currency)` moved alongside.
- `api/_jarvis/rate.js` exports `usdRate() → Promise<{ rate, date } | null>` (frankfurter `latest?base=USD&symbols=EUR`; null on any failure, never throws).
- api/getquin.js keeps its auth check and responses byte-for-byte; it now calls these helpers.

- [ ] **Step 1:** Tests (mock global fetch): `isAllowed` accepts https getqu.in / getquin.com hosts and refuses http and other hosts; `usdRate()` returns `{ rate: 0.92, date }` from a mocked frankfurter answer and `null` when fetch rejects. Run → FAIL.
- [ ] **Step 2:** Move the code; keep api/getquin.js's behaviour (statuses, messages, cache headers) identical.
- [ ] **Step 3:** Tests PASS; `npm test`, `npm run build` OK. Confirm `node --input-type=module -e "await import('./api/getquin.js')"` loads with dummy env vars.
- [ ] **Step 4:** Commit `Share getquin fetching and the dollar rate with the connector`.

### Task 3: Read tools for net worth, portfolio, broker cash, pension, goals, analytics

**Files:**
- Create: `api/_jarvis/extras.js`, `api/_jarvis/read-more.js`
- Test: `tests/jarvis-read-more.test.js`

**Interfaces:**
- Consumes: `loadContext` (api/_jarvis/db.js), rules from Task 1, `fetchPortfolio`, `usdRate` from Task 2.
- Produces `api/_jarvis/extras.js`: `loadExtras(db, ctx, { portfolio = true } = {}) → { answers, pension: { fund, entries }, cash, rate, portfolio, since, portfolioNote }`. `answers` = user_settings.answers; `cash` = answers.brokerCash ?? []; `since` = answers.getquinSince; `portfolio` = fetchPortfolio(answers.getquinUrl) or null; `portfolioNote` = null | "getquin isn't linked" | "investments not included: getquin couldn't be reached". `rate` from usdRate() or null.
- Also `loadAnalytics(db, ctx, period) → buildAnalytics(...)` loading transactions exactly as src/lib/analytics.js fetchAnalytics does (same columns, same `from`, fetchAll).
- Produces `api/_jarvis/read-more.js` (each returns a string, or `{ error }` for bad input):
  - `getNetWorth(db, ctx, { range = '12m' | 'all' })` — today's parts (Accounts, Savings, Investments, Pension), total, change over the range, line per month; built with netWorthOf (12m) or worthHistory + netWorthOf (all), as Analytics → Over time does.
  - `getPortfolio(db, ctx)` — value, gain € and %, invested, dividends, realized profit, positions (name, value, gain, share; all of them), today's best/worst 3, allocation by kind incl. cash, period changes 1D 1M YTD 1Y ALL (periodChange), put in this month and last 12 months (putInMonths with getquinSince and own Invest/Take out transactions).
  - `getBrokerCash(db, ctx)` — each entry: name or "Euros"/"US dollars", amount in its currency, "≈ €…" when a rate exists, updated text; total in euros; when no rate: dollar cash listed, left out of the total, with a note.
  - `getPension(db, ctx)` — fund name and provider, latest value, you / company put in, growth, per unit, units, this year, whether this month's update is due (isPensionDue), history newest first (date, value, you, company, units). "No pension set up — set it up in Investments → Pension." when there's no fund.
  - `getGoal(ctx, goal)` — resolve by name or id (or "General savings"); money, target, %, pace, and history (goalHistory's maths: move goalHistory into rules/goals.js if it needs to be shared; keep the app import working).
  - `getAnalytics(db, ctx, { topic, period })` — topic overview | spending | categories | saving | income | recurring | trends; period "2026-12" (month) or "2026" (year), default this month. Same numbers as the Analytics pages: overview = verdictOf + noticings; spending = total, vs usual, per day, on track for, top categories with share, top places, biggest purchases, no-spend days, priciest day; categories = each category: spent, share, vs usual by now; saving = kept, saved, invested, rate, usual rate, where it went (flowByGoal) ; income = total, vs usual, incomeSources; recurring = monthly cost, yearly, share of income, active list, what changed; trends = creepOf, records, vs same period last year.

- [ ] **Step 1:** Tests with a fixture ctx + fixture rows (reuse the shapes from tests/analytics.test.js and tests/networth.test.js, today fixed with vi.setSystemTime):
  - getNetWorth's total equals netWorthOf(...)'s today total for the same inputs; the four parts are listed.
  - With `portfolio: null, portfolioNote: "investments not included: getquin couldn't be reached"` the answer still has Accounts/Savings/Pension and contains that note (Review Focus 2).
  - getBrokerCash with a USD entry and rate null: lists "$…", total excludes it, note present.
  - getPension with no fund → the set-up hint; with entries → latest value and "due" when no entry this month.
  - getAnalytics('spending', this month) total equals buildAnalytics(...)'s spending total; bad period "13-2026" → `{ error }`.
  - getGoal("General savings") money equals holdings' General amount.
  Run → FAIL.
- [ ] **Step 2:** Implement. Text style like module 1's read.js (short labelled lines, ids in brackets where Claude may need them).
- [ ] **Step 3:** Tests PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis read tools: net worth, portfolio, broker cash, pension, goal, analytics`.

### Task 4: Change framework and migration 024

**Files:**
- Create: `supabase/migrations/024_pending_changes_kinds.sql`, `api/_jarvis/areas/index.js`
- Modify: `api/_jarvis/confirm.js`
- Test: `tests/jarvis-areas.test.js`

**Interfaces:**
- Migration 024: replace the pending_changes kind check with `kind in ('add','edit','delete','pay_recurring','goal','recurring','pension','broker_cash','account','category')`; comment updated. (Applied live by the controller with apply_migration after `npm run backup`.)
- An area module exports `{ kind, propose(input, ctx, extras) → { kind, target_id, payload, snapshot, preview } | { error, choices? }, check(ctx, extras, proposal, fresh) → string|null, apply(db, proposal, fresh) → Promise<{ error }|{}>, current(db, proposal) → Promise<fresh|null> }`. `payload.action` names the action; `snapshot` holds what must be unchanged at confirm; `current` re-reads the target (null = gone).
- `api/_jarvis/areas/index.js` exports `AREAS` (kind → module) and `proposeIn(kind, input, ctx, extras)`.
- confirm.js: after the claim, if `AREAS[p.kind]` exists: load fresh ctx (and extras without portfolio), `fresh = await area.current(db, p)`; if the snapshot no longer matches → cancel "That changed in the app since; nothing was saved."; `problem = area.check(...)` → cancel(problem); `apply` → release on error; for creates an existing row with id = p.id means "Saved." (each area's `current` returns it). Module 1 kinds keep their exact path.

- [ ] **Step 1:** Tests with a fake area and a mocked db (pattern of tests/jarvis-confirm.test.js): claim → current → check → apply called in order; snapshot mismatch → cancelled, apply not called; check refusal → cancelled; apply error → released to pending; create whose row already exists → ok "Saved.", apply not called (Review Focus 5). Run → FAIL.
- [ ] **Step 2:** Implement; write the migration file.
- [ ] **Step 3:** Tests PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis: change areas framework; migration 024 widens pending_changes kinds`.

### Task 5: Savings goals area

**Files:**
- Create: `api/_jarvis/areas/goal.js`
- Modify: `api/_jarvis/areas/index.js`
- Test: `tests/jarvis-area-goal.test.js`

**Interfaces:** kind `goal`; actions:
- `create` { name, icon?, target, deadline?, start_with? } → savings_goals row { id: proposal id, name, icon (default '🎯'), target_cents, deadline }; start_with > 0 adds a goal_move { from_goal_id: null, to_goal_id: new id, amount_cents, date: today } (id derived deterministically, e.g. the proposal id for the goal and a second uuid stored in payload for the move, so a retry creates neither twice). start_with ≤ General savings' money.
- `edit` { goal, name?, icon?, target?, deadline? (null clears) } → update; snapshot = the goal row.
- `add_money` { goal, amount, from } — from = a card (non-savings, active account) → transfer { type 'transfer', from card → first savings account (by created_at), note: goal name, goal_id, date today, category_id null }; from = another goal or "General savings" → goal_move. Checks: overdraftProblem / balanceChanges, transactionGoalProblem or goalProblem with the move.
- `take_out` { goal, amount, to } — to = a card → transfer from the savings account with the most money → card, tagged with the goal; to = a goal / General → goal_move. Checks as above (Review Focus 3).
- `move` { from, to, amount } → goal_move between two goals / General.
- Goals resolved by name or id with match.js resolve; "General savings" (any case) = null. Deleting is not an action (refused by the tool layer).
- Previews follow module 1's style, e.g. "Add €300,00 to Trip from Revolut\nRevolut: €413,96 → €113,96\nTrip: €1.200,00 → €1.500,00 of €3.000,00".

- [ ] **Step 1:** Tests: create (with and without start_with; start_with above General → error); edit target; add_money from a card (transfer row shape, card can't go below €0); add_money from General (goal_move); take_out to a card when the goal's money sits in two savings accounts (uses the richer account; refused when goal or account would go below €0); move refused when source goal short; unknown goal → choices; retried create → Saved, nothing new. Run → FAIL.
- [ ] **Step 2:** Implement using rules (goals.js holdings, goalProblem, transactionGoalProblem, savingsAccounts; balances.js overdraftProblem) — no new rule code.
- [ ] **Step 3:** PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis: savings goals changes`.

### Task 6: Recurring area

**Files:**
- Create: `api/_jarvis/areas/recurring.js`
- Modify: `api/_jarvis/areas/index.js`
- Test: `tests/jarvis-area-recurring.test.js`

**Interfaces:** kind `recurring`; actions:
- `create` { type expense|income, name, icon?, amount, frequency weekly|monthly|yearly, next_due, account, category } → row exactly like the app's RecurringForm: { id: proposal id, type, name, icon (default '🔁'), amount_cents, frequency, next_due, start_date: next_due, category_id, account_id } (active defaults true). Category must be active and of the same kind; account active.
- `edit` { recurring, …same fields optional } → update; start_date = next_due when next_due or frequency changes (as the app).
- `pause` / `resume` → active false/true.
- `delete` → delete row.
- Snapshot for edit/pause/resume/delete = the row (id, type, name, amount_cents, frequency, next_due, account_id, category_id, active).

- [ ] **Step 1:** Tests: create row shape (start_date = next_due, default icon); category of the wrong kind → error; edit changing frequency sets start_date; pause/resume; delete; stale snapshot → refused; retried create → Saved. Run → FAIL.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis: recurring payments and income changes`.

### Task 7: Pension update and broker cash areas

**Files:**
- Create: `api/_jarvis/areas/pension.js`, `api/_jarvis/areas/broker-cash.js`
- Modify: `api/_jarvis/areas/index.js`
- Test: `tests/jarvis-area-pension-cash.test.js`

**Interfaces:**
- kind `pension`: `add` { date? (default today), value, you_put_in?, company_put_in?, units? } → pension_entries row { id: proposal id, date, value_cents, put_in_cents, company_put_in_cents, units }; you/company default to the previous entry's amounts (as the update sheet starts from last month's); refused when no fund is set up (answers.pension null: "Set up the pension in the app first: Investments → Pension.") or the month already has an entry ("This month already has an update — edit it instead."). `edit` { month: "YYYY-MM" or date, …fields } → update that month's entry; snapshot = the entry. No delete.
- kind `broker_cash`: `add` { currency EUR|USD, amount, name? }, `edit` { entry (name or id), amount?, currency?, name? } (withAmount, today Lisbon), `remove` { entry }. Snapshot = the whole brokerCash array (JSON). Apply re-reads user_settings.answers, refuses if brokerCash differs from the snapshot, then writes `{ ...answers, brokerCash: next }` (only that key changes; Review Focus 1). Preview shows the amount in its currency and ≈ € when a rate exists.

- [ ] **Step 1:** Tests: pension add defaults from the previous entry; second entry same month → error; no fund → error; edit by month; broker cash add/edit/remove produce the right array; apply keeps answers.name, photo, pension, getquinUrl identical; changed brokerCash since proposal → refused. Run → FAIL.
- [ ] **Step 2:** Implement (withAmount and cash maths from rules/cash.js).
- [ ] **Step 3:** PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis: pension updates and broker cash changes`.

### Task 8: Accounts and categories areas

**Files:**
- Create: `api/_jarvis/areas/account.js`, `api/_jarvis/areas/category.js`
- Modify: `api/_jarvis/areas/index.js`
- Test: `tests/jarvis-area-account-category.test.js`

**Interfaces:**
- kind `account`: `create` { name, type debit|cash|savings|meal, starting_balance? (default 0, ≥ 0), color? } → { id: proposal id, name, type, color, starting_balance_cents }; color default = the first colour of the app's card palette the owner doesn't use yet (read the palette from where Accounts.jsx/BankCard.jsx keep it; if it imports UI code, copy the hex list into the area with a comment). `edit` { account, name?, color?, starting_balance? } → update; refused if the resulting balance < 0 or goalProblem(state, { accounts }) (Review Focus 4); type change, archive and delete are refused by the tool layer with the screen. Snapshot = the account row.
- kind `category`: `create` { name, kind expense|income, icon? (default '📦'), color? } → { id: proposal id, name, icon, color, kind, sort_order: max+1 }; duplicate name (23505) → "You already have a category with that name."; `edit` { category, name?, icon?, color? }; `archive` / `unarchive`; `delete` → on 23503 cancel with "This category is used by transactions, so it can't be deleted. Archive it instead."

- [ ] **Step 1:** Tests: account create shape and default colour; negative starting balance → error; edit lowering a savings account's starting balance below what goals hold → refused; category create sort_order; delete when used → the archive message; archive/unarchive; stale snapshot refused. Run → FAIL.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** PASS; `npm test`; `npm run build`.
- [ ] **Step 4:** Commit `Jarvis: account and category changes`.

### Task 9: Wire the tools, instructions and docs

**Files:**
- Modify: `api/mcp.js`, `vercel.json`, `docs/jarvis/project-instructions.md`, `docs/jarvis/connect.md`, `.claude/CLAUDE.md`
- Test: `tests/jarvis-mcp.test.js`

**Interfaces:**
- api/mcp.js: `process.env.TZ = 'Europe/Lisbon'` at the very top (before imports' side effects; a tiny first import file `api/_jarvis/tz.js` if needed). New read tools: get_net_worth { range? '12m'|'all' }, get_portfolio {}, get_broker_cash {}, get_pension {}, get_goal { goal }, get_analytics { topic, period? }. New propose tools, each with an `action` enum and optional fields per Tasks 5–8: propose_goal_change, propose_recurring_change, propose_pension_update, propose_broker_cash_change, propose_account_change, propose_category_change. They use saveProposal and the same propose text as module 1. Tool descriptions say what each action does and list what's app-only for that area.
- INSTRUCTIONS gain: the app-only list with screens (Global Constraints); "If something isn't visible (getquin not linked or unreachable, no pension set up), say so. Never offer a goal, category, account or transaction as a stand-in for something else."
- vercel.json: `functions["api/mcp.js"]` gets `"maxDuration": 30` (keep `regions: ["fra1"]`).
- docs/jarvis/project-instructions.md: the same additions in plain words; docs/jarvis/connect.md: the new tools in the "Always allow" advice (read + propose), confirm_change "Always ask".
- .claude/CLAUDE.md: data model (pending_changes kinds, migration 024), Jarvis stack line, a Progress entry for module 2.

- [ ] **Step 1:** Extend tests/jarvis-mcp.test.js: tools/list has 25 tools with the new names; every new read tool readOnlyHint true; every new propose tool readOnlyHint false, destructiveHint false; confirm_change destructiveHint true; a propose_goal_change call with an unknown goal returns isError with "Choices:". Run → FAIL.
- [ ] **Step 2:** Implement and write the docs.
- [ ] **Step 3:** PASS; `npm test`; `npm run build`; `node --input-type=module -e "await import('./api/mcp.js')"` with dummy env vars loads.
- [ ] **Step 4:** Commit `Jarvis module 2: tools for the whole app, instructions, docs`.

## After the tasks (controller, with the owner)

- Final whole-branch review on the most capable model.
- Apply migration 024 after `npm run backup` (apply_migration; keep the .sql file).
- Ask the owner before publishing (git push to main).
- Live test with the owner in the Claude app: pension question; net worth; "how am I doing vs usual"; create a test goal with €1 from General, move it back, (owner deletes it in the app); pause and resume a recurring payment; add and remove a €1 broker cash entry; create and delete a test category.
