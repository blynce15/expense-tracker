# Jarvis connector · Expenses — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A remote MCP server on Vercel (`/api/mcp`) that lets Claude read the owner's LynxOS data and add / edit / delete transactions and mark recurring entries paid, only through a proposal → confirm step, signed in with Supabase OAuth.

**Architecture:** Pure money rules move into `src/lib/rules/*.js` (no Supabase import, explicit `.js` imports) so both the app and the server use the same code. The server lives in `api/mcp.js` plus helpers in `api/_jarvis/` (underscore = not deployed as its own function). Every request runs as the signed-in user (publishable key + the user's OAuth access token), so RLS applies. Proposals live in a new table `pending_changes`.

**Tech Stack:** Vercel Node functions (ESM), `@modelcontextprotocol/sdk` (approved; brings `zod`), `@supabase/supabase-js` 2.117 (has `auth.oauth`), Supabase OAuth 2.1 server (beta), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-jarvis-connector-expenses-design.md`

## Global Constraints

- Money in integer cents; display with `formatCents` (€1.234,56). Amounts > 0 and ≤ `MAX_CENTS` (999999999).
- Same money rules as the app: no account below €0 (only accounts the change lowers), no goal below €0, archived accounts can't be paid from, transfer needs a different to-account and no category, invest/divest: no category, no to-account; goal only when savings money moves; category kind must match type.
- Transfers and invest/divest are never spending or income in summaries.
- Never the service_role key for user data. RLS on the new table, own-rows policies for `authenticated`.
- Any query that can exceed 1.000 rows uses `fetchAll` (src/lib/fetchAll.js) or an rpc.
- "Today" on the server = Europe/Lisbon date (Vercel runs in UTC).
- Proposal expiry: 10 minutes. One change per proposal.
- Everything under `src/lib/rules/` and `api/` imports with explicit `.js` extensions (plain Node ESM on Vercel).
- Migrations: backup first (`npm run backup`), apply with Supabase `apply_migration` (project xvnhqrtilpbqrmgcbycc), keep the `.sql` in `supabase/migrations`.
- The app must behave exactly as before (except the new `/oauth/consent` page). `npm test` and `npm run build` pass after every task. Commit after every task. Publishing (`git push`) only after asking the owner.
- Plain-language preview format (spec):
  `Add expense €12,00 · Pingo Doce · Groceries · Revolut · today (13 Dec)` / next line `Revolut: €340,00 → €328,00`.

## Review Focus

1. Amounts as Claude sends them ("12,50", "€1.234,56", "2.100", 12.5 as a number) → the same cents the app's number pad would give; "12,505" or "-5" → refused with a message, not rounded.
2. Ambiguous or unknown names ("card" when there are "Main card" and "Revolut card"; a category that's income-only for an expense) → choices returned, nothing proposed.
3. Confirm twice, confirm after 10 minutes, confirm a cancelled one → nothing saved, clear message.
4. Edit/delete confirmed after the same transaction was changed or deleted in the app → refused, nothing saved.
5. Requests between 00:00 and 01:00 Lisbon time (23:00–00:00 UTC) → "today" is the Lisbon date.

---

### Task 1: Pure money rules shared by app and server

**Files:**
- Create: `src/lib/rules/balances.js`, `src/lib/rules/goals.js`, `src/lib/rules/budget.js`, `src/lib/rules/recurring.js`, `src/lib/rules/suggest.js`, `src/lib/rules/index.js`
- Modify: `src/lib/balances.js`, `src/lib/goals.js`, `src/lib/budget.js`, `src/lib/recurring.js`, `src/screens/TransactionSheet.jsx` (import moved code; re-export so every existing import still works)
- Test: `tests/rules-node.test.js`

**Interfaces:**
- Produces (moved verbatim, same names/signatures): `INVEST_TYPES`, `isInvest`, `balanceChanges(before, after)`, `overdraftProblem(accounts, before, after)` (rules/balances.js); `GENERAL`, `savingsAccounts`, `savingsEffect`, `holdings`, `goalProblem(state, change)`, `transactionGoalProblem(state, before, after)` (rules/goals.js; `state` = `{ accounts, transactions, moves, goals }`); `BUDGET_ACCOUNT_TYPES`, `startDayOf`, `budgetPeriod`, `computeBudget` (rules/budget.js, plus `shiftDays` copied or moved from dates.js); `nextDueAfter`, `isIncome`, `monthlyCents` (rules/recurring.js); `suggestCategory(history, type, name)` and new pure `nameHistoryFrom(rows) → Map` (the loop from TransactionSheet's fetchNameHistory) (rules/suggest.js). `rules/index.js` re-exports all of them plus `formatCents`, `parseToCents`, `MAX_CENTS` from `../money.js`.

- [ ] **Step 1: Write the failing test** `tests/rules-node.test.js`: runs plain Node on the rules, so a missing `.js` extension or a Supabase import fails it.

```js
import { execFileSync } from 'node:child_process'
import { test, expect } from 'vitest'
test('rules load in plain Node (no Vite)', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    "const r = await import('./src/lib/rules/index.js'); console.log(typeof r.overdraftProblem, typeof r.goalProblem, typeof r.computeBudget, typeof r.suggestCategory, typeof r.parseToCents)"],
    { encoding: 'utf8' })
  expect(out.trim()).toBe('function function function function function')
})
```

- [ ] **Step 2:** Run `npx vitest run tests/rules-node.test.js` → FAIL (module not found).
- [ ] **Step 3:** Move the functions listed above into the rules files (bodies unchanged; only import paths change, each with `.js`). Old modules import from `./rules/….js` and re-export the same names. TransactionSheet imports `suggestCategory` and `nameHistoryFrom` from rules.
- [ ] **Step 4:** Run `npm test` → all tests pass (old tests unchanged prove the app's rules are the same). Run `npm run build` → succeeds.
- [ ] **Step 5:** Start the test harness (see CLAUDE.md "Test harness note"), add one expense and edit it, confirm the category suggestion and the "Not enough money" message still appear.
- [ ] **Step 6:** Commit: `Money rules in src/lib/rules (no Supabase import) so the Jarvis connector can share them`.

### Task 2: Table `pending_changes` (migration 023)

**Files:**
- Create: `supabase/migrations/023_pending_changes.sql`

**Interfaces:**
- Produces table `public.pending_changes`: `id uuid pk default gen_random_uuid()`, `user_id uuid not null default auth.uid() references auth.users on delete cascade`, `kind text check (kind in ('add','edit','delete','pay_recurring'))`, `target_id uuid null`, `payload jsonb not null`, `snapshot jsonb null`, `preview text not null`, `status text not null default 'pending' check (status in ('pending','done','cancelled'))`, `created_at timestamptz default now()`, `expires_at timestamptz not null default now() + interval '10 minutes'`.
- RLS on; policies select / insert / update / delete for `authenticated` with `(select auth.uid()) = user_id`; grants select, insert, update, delete to authenticated; nothing to anon.
- `delete_my_data()` recreated from its migration-022 body plus `delete from public.pending_changes where user_id = uid;`.

- [ ] **Step 1:** Run `npm run backup`; check the new folder in BACKUP_DIR has backup.json.
- [ ] **Step 2:** Write the migration; apply with `apply_migration` (name `023_pending_changes`).
- [ ] **Step 3:** Verify with `execute_sql`: `select relrowsecurity from pg_class where relname='pending_changes'` → true; `select count(*) from pg_policies where tablename='pending_changes'` → 4; `get_advisors` (security) shows nothing new for this table.
- [ ] **Step 4:** Commit: `Migration 023: pending_changes for Jarvis proposals; delete_my_data clears it`.

### Task 3: Server helpers — Lisbon date, name matching, amounts, preview text

**Files:**
- Create: `api/_jarvis/today.js`, `api/_jarvis/match.js`, `api/_jarvis/preview.js`
- Test: `tests/jarvis-helpers.test.js`

**Interfaces:**
- `lisbonToday(now = new Date()) → 'YYYY-MM-DD'` (Intl.DateTimeFormat with timeZone 'Europe/Lisbon').
- `normalize(s) → string` (lowercase, accents removed, trimmed).
- `resolve(list, input, label) → { item } | { error: string, choices?: string[] }`: matches by id, else exact normalized name, else a unique name that contains the input; several → error `More than one ${label} matches "…": A, B` with choices; none → error listing all names.
- `toCents(amount: string|number) → { cents } | { error }`: numbers via `String(n)`; then `parseToCents`; 0 / null → error "Amount must be between €0,01 and €9.999.999,99."
- `dayText(iso, today) → 'today (13 Dec)' | 'yesterday (12 Dec)' | '12 Dec' | '12 Dec 2025'` (year only when not this year).
- `previewText({ verb, t, names, balanceLines }) → string`: line 1 `${verb} ${typeWord} ${formatCents(amount)} · ${name} · ${category|to account|'Investing'} · ${account} · ${dayText}` (omit empty parts); then one line per affected account `Name: €before → €after`; plus `Goal: <goal name>` when a goal is set. verb ∈ Add / Change / Delete / Pay; typeWord ∈ expense / income / transfer / invest / take-out. For Change, line 1 shows the new version and a second line `Was: <old line 1 parts that differ>`.

- [ ] **Step 1: Write failing tests:**
  - `lisbonToday(new Date('2026-07-01T23:30:00Z'))` → `'2026-07-02'`; `lisbonToday(new Date('2026-12-31T23:30:00Z'))` → `'2026-12-31'`.
  - `toCents('12,50')` → `{cents:1250}`; `toCents('€1.234,56')` → 123456; `toCents('2.100')` → 210000; `toCents(12.5)` → 1250; `toCents('12,505')`, `toCents('-5')`, `toCents(0)` → `{error}`.
  - `resolve([{id:'a',name:'Main card'},{id:'b',name:'Revolut card'}], 'card', 'account')` → error with choices `['Main card','Revolut card']`; `'revolut'` → item b; `'Café'` matches name `'cafe'`.
  - `previewText` for the spec example → exactly `'Add expense €12,00 · Pingo Doce · Groceries · Revolut · today (13 Dec)\nRevolut: €340,00 → €328,00'`.
- [ ] **Step 2:** `npx vitest run tests/jarvis-helpers.test.js` → FAIL.
- [ ] **Step 3:** Implement the three files (imports from `../../src/lib/rules/index.js`).
- [ ] **Step 4:** Tests pass; `npm test` passes.
- [ ] **Step 5:** Commit: `Jarvis helpers: Lisbon today, name matching, amounts, preview text`.

### Task 4: Building proposals (pure)

**Files:**
- Create: `api/_jarvis/propose.js`
- Test: `tests/jarvis-propose.test.js`

**Interfaces:**
- Consumes: Task 1 rules, Task 3 helpers.
- `ctx` (built in Task 5): `{ today, accounts /* with balance_cents */, categories, goalsState /* {accounts, transactions, moves, goals} */, recurring, defaultAccountId /* pinned, else last used, else first active non-savings */, nameHistory /* Map */ }`.
- Each builder returns `{ error: string, choices?: string[] }` or `{ kind, target_id, payload, snapshot, preview }` (payload = the full transaction row as it will be saved: type, amount_cents, date, account_id, to_account_id, category_id, note, goal_id; for pay_recurring: `{ recurring_id, amount_cents, account_id, date, goal_id }`).
  - `proposeAdd(input, ctx)`; input `{ type, amount, name?, date?, account?, category?, to_account?, goal? }`.
  - `proposeEdit(input, ctx, current)`; input `{ id, ...fields to change }`; `current` = the row as stored (null → error "That transaction doesn't exist any more.").
  - `proposeDelete(ctx, current)`.
  - `proposePayRecurring(input, ctx)`; input `{ recurring, account?, goal?, amount?, date? }`; date defaults to `next_due` if before today else today (same as recordPayment); refused if the entry is paused.
- Rules applied in this order, first failure returned: date valid ISO (`YYYY-MM-DD`, real day) → amount (toCents) → names resolve → type rules (transfer: to_account required and different, no category; invest/divest: no category/to_account; expense/income: category optional, kind must match) → account not archived for money leaving it → goal only when `savingsEffect` ≠ 0 (default General = null) → `overdraftProblem(ctx.accounts, before, after)` → `transactionGoalProblem(ctx.goalsState, before, after)`.
- Category default for add: `suggestCategory(ctx.nameHistory, type, name)`.

- [ ] **Step 1: Write failing tests** with a small fixture (Main card €340, Revolut €5, Savings €1.000 with goal Travel €200, categories Groceries/Salary, an archived account):
  - add expense €12 Pingo Doce on Main card → preview as spec, payload.amount_cents 1200, date = ctx.today.
  - add expense €12 on Revolut → `{error}` equal to `overdraftProblem`'s message ("Not enough money in Revolut: it has €5,00, …").
  - add expense from the archived account → error; transfer Main card → Main card → error; transfer with category → error; expense with category "Salary" → error (income category).
  - add withdrawal from Savings €300 tagged Travel → goal error ("Travel has €200,00, …"); untagged → General savings used.
  - add expense name "pingo doce" with history mapping to Groceries → category_id Groceries.
  - edit amount 1200 → 1400: preview starts `Change expense €14,00` and has a `Was:` line; payload keeps unchanged fields; snapshot = current.
  - delete: preview starts `Delete expense`, balance line goes up.
  - pay recurring paused → error; pay with amount "13,99" → payload.amount_cents 1399.
  - date '2026-02-30' → error.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; `npm test` passes.
- [ ] **Step 5:** Commit: `Jarvis proposals: add, edit, delete, pay recurring with the app's money rules`.

### Task 5: Loading data and the read tools

**Files:**
- Create: `api/_jarvis/db.js`, `api/_jarvis/read.js`
- Test: `tests/jarvis-read.test.js`

**Interfaces:**
- `userClient(token) → SupabaseClient` (VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY, `global.headers.Authorization = Bearer token`, `auth.persistSession false`).
- `loadContext(db, today) → ctx` (Task 4 shape): accounts + rpc `account_balances` (same sum as fetchAccountsWithBalances), categories (not archived), savings_goals, goal_moves, savings-touching transactions via fetchAll (same filter as fetchGoalsState), recurring_payments, user_settings (defaultAccountId, budget_start_day), last 1.000 named transactions for `nameHistoryFrom`, last used account (latest transaction's account_id).
- Pure summarizers (tested): `summarize(rows, categories, from, to) → { income_cents, spending_cents, kept_cents, by_category: [{ name, cents, share, count }], top_places: [{ name, cents, count }] }` (transfers, invest, divest excluded from income/spending; kept = income − spending); `overviewFrom(ctx, periodExpenses, monthRows, usualMonthCents)`.
- Tool handlers (each returns plain text for Claude, amounts via formatCents, plus ids in brackets so Claude can refer back):
  - `getOverview(db, ctx)`: accounts with balances and total; budget left / per day / days left (`budgetPeriod` + `computeBudget`); spent this calendar month vs usual (average of the last 3 full months' spending, scaled to days passed); next 3 recurring.
  - `listAccounts(ctx)`, `listCategories(ctx)`, `listGoals(ctx)` (with `holdings`), `listRecurring(ctx)`.
  - `findTransactions(db, ctx, { from?, to?, types?, account?, category?, text?, min?, max?, limit = 30 (max 200) })` → total count + rows `[id] 12 Dec · expense €8,50 · Uber · Transport · Main card`.
  - `spendingSummary(db, ctx, { from, to })` → summarize over fetchAll rows.

- [ ] **Step 1: Write failing tests** for `summarize`: a transfer €500 and an invest €100 change nothing; income 2000 / expenses 300+200 → kept 1500; by_category sorted by cents, shares sum to 1; top_places groups names case-insensitively.
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** PASS, `npm test` passes.
- [ ] **Step 5:** Commit: `Jarvis read tools and data loading as the signed-in user`.

### Task 6: Confirm and cancel

**Files:**
- Create: `api/_jarvis/confirm.js`
- Test: `tests/jarvis-confirm.test.js` (with a tiny fake `db` object recording calls)

**Interfaces:**
- `saveProposal(db, proposal) → { id, preview }` (insert into pending_changes; first deletes this user's rows with `expires_at < now() - 1 day`).
- `confirmChange(db, id, today) → string`:
  1. Claim: `update pending_changes set status='done' where id=… and status='pending' and expires_at > now() returning *`. No row → read it: missing → "No such proposal."; done → "Already saved."; cancelled → "That proposal was cancelled."; expired → "That proposal expired; ask again."
  2. For edit/delete: read the transaction; missing or any of type/amount_cents/date/account_id/to_account_id/category_id/note/goal_id differs from `snapshot` → set status `'cancelled'` and answer "That transaction changed in the app since; nothing was saved."
  3. Reload `loadContext`, re-run the same builder (Task 4) with the stored payload; an error → set `'cancelled'`, answer the error.
  4. Save: add = insert; edit = update by id; delete = delete by id; pay_recurring = rpc `record_recurring_payment` with `p_payment_id, p_due (recurring.next_due), p_amount_cents, p_account_id, p_date, p_next_due (nextDueAfter), p_goal_id`.
  5. Save fails → set status back to `'pending'`, answer "Couldn't save: …". Success → "Saved. " + new balance lines.
- `cancelChange(db, id) → string`.

- [ ] **Step 1: Failing tests:** second confirm of the same id → "Already saved." and no insert call; expired → no insert; edit whose current row's amount differs from snapshot → no update call, status cancelled; insert error → status back to pending.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit: `Jarvis confirm/cancel: single use, re-checked, refuses changed rows`.

### Task 7: The MCP endpoint and sign-in discovery

**Files:**
- Create: `api/mcp.js`, `api/oauth-resource.js`
- Modify: `package.json` (`npm install @modelcontextprotocol/sdk`), `vercel.json`
- Test: `tests/jarvis-mcp.test.js`

**Interfaces:**
- `api/oauth-resource.js` answers JSON `{ resource: "https://<host>/api/mcp", authorization_servers: ["<VITE_SUPABASE_URL>/auth/v1"], bearer_methods_supported: ["header"], resource_name: "LynxOS" }` (host from `x-forwarded-host`/`host`).
- `api/mcp.js` default export `(req, res)`: no/invalid bearer token (`createClient(...).auth.getUser(token)` fails) → 401 with header `WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource"`. Valid → new `McpServer({ name: 'LynxOS', version: '1.0.0' })` per request, register tools, `StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`, `transport.handleRequest(req, res, req.body)`. GET/DELETE → 405.
- Tools (zod input shapes; descriptions tell Claude: amounts in euros as text, dates YYYY-MM-DD, names or ids accepted, never call confirm_change without the owner's explicit yes in their latest message):
  `get_overview`, `list_accounts`, `list_categories`, `list_goals`, `list_recurring`, `find_transactions`, `spending_summary` (annotations `readOnlyHint: true`);
  `propose_add_transaction`, `propose_edit_transaction`, `propose_delete_transaction`, `propose_mark_recurring_paid` (`readOnlyHint: false`, `destructiveHint: false`; they return the preview + `Proposal id: …` + "Show this to the owner and wait for yes.");
  `confirm_change` (`destructiveHint: true`), `cancel_change`.
- `vercel.json`: `rewrites`: `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/mcp` → `/api/oauth-resource`; `/oauth/consent` → `/index.html`. `functions` `api/mcp.js` region `fra1`.

- [ ] **Step 1: Failing test:** call the handler with a fake req without Authorization → status 401 and the WWW-Authenticate header; `tools/list` with a mocked valid user lists the 13 tool names above and `confirm_change` has `destructiveHint: true`.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm run build` passes.
- [ ] **Step 5:** Commit: `Jarvis MCP endpoint (/api/mcp) with Supabase OAuth discovery`.

### Task 8: Consent page and Supabase OAuth settings

**Files:**
- Create: `src/screens/OAuthConsent.jsx`
- Modify: `src/App.jsx` (before anything else in `App`: `if (window.location.pathname === '/oauth/consent') return <OAuthConsent />` (lazy)), `vite.config.js` only if needed so the dev server serves `/oauth/consent`

**Interfaces:**
- OAuthConsent: reads `authorization_id` from the query; no session → renders the existing `<Login />`, then continues; `supabase.auth.oauth.getAuthorizationDetails(id)` → if the answer has `redirect_url` and no `authorization_id`, go there; else show LynxOS logo, "Claude wants to use your LynxOS data", the client name, "It can read your accounts and transactions and propose changes you confirm.", buttons Allow (blue) / Deny. Approve/deny → follow the returned `redirect_url` (`window.location.assign`). Errors in plain words. Design tokens only (bg-card, shadow-card, rounded-[24px], .h-section); works light and dark.

- [ ] **Step 1:** Build the page; check in the test harness at `/oauth/consent?authorization_id=test` with the mock returning a fake client (signed out → login; signed in → consent; Deny/Allow call the right method).
- [ ] **Step 2:** `npm test`, `npm run build` pass. Commit: `OAuth consent page for connecting Claude`.
- [ ] **Step 3:** Ask the owner to publish (`git push`). After deploy: `curl https://expense-tracker-phi-ivory-98.vercel.app/.well-known/oauth-protected-resource` → the JSON; `curl -i -X POST …/api/mcp` → 401 with WWW-Authenticate.
- [ ] **Step 4:** Owner, in Supabase dashboard → Authentication → OAuth Server: enable, Authorization path `/oauth/consent`, allow dynamic client registration; URL Configuration → Site URL = `https://expense-tracker-phi-ivory-98.vercel.app`. Claude guides click by click.

### Task 9: Connect, try it end to end, instructions and notes

**Files:**
- Create: `docs/jarvis/project-instructions.md`, `docs/jarvis/connect.md`
- Modify: `.claude/CLAUDE.md` (Progress + data model: pending_changes, migration 023; Jarvis connector section)

- [ ] **Step 1:** Write `project-instructions.md` (the text the owner pastes into a Claude Project "Jarvis"): who the owner is, EUR and European numbers, Lisbon dates, cards and their usual use come from `list_accounts`, always show the proposal preview word for word and wait for a clear yes in the owner's own next message before `confirm_change`; one change at a time; when unsure about account/amount/category, ask; never "Always allow" advice.
- [ ] **Step 2:** Write `connect.md`: Claude → Settings → Connectors → Add custom connector → URL `https://expense-tracker-phi-ivory-98.vercel.app/api/mcp` → sign in → Allow; set `confirm_change` to "ask every time".
- [ ] **Step 3:** With the owner on the iPhone: ask "how am I doing this month?"; add a €0,01 test expense → preview → yes → Allow → appears in the app; edit it to €0,02; delete it; try an expense larger than an account's balance → refused; confirm the same proposal twice → "Already saved." Compare `get_overview` numbers with Home.
- [ ] **Step 4:** Update CLAUDE.md, commit `Jarvis connector: instructions, connect guide, notes`, ask the owner before pushing.
