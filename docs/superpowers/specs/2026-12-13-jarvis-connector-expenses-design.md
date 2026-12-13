# Jarvis connector · module 1: Expenses — design

Date: 2026-12-13 · Status: draft for the owner's approval

## Intent

The owner wants a personal assistant ("Jarvis") that can help with anything about their money, and later with
an investment portfolio tracker, notifications, scheduled jobs and their Obsidian vault. Chosen shape: **Claude is
the brain and the interface** (Claude app on iPhone and PC, Claude Projects, Cowork), and we build **one custom
connector** (a remote MCP server) that gives Claude "hands". The connector grows module by module; this document
covers only module 1, **Expenses**: reading LynxOS data and adding, editing and deleting transactions.

Typical uses, from the Claude app on the iPhone:
- "I spent €12 at Pingo Doce with Revolut" → Jarvis proposes the expense, the owner says yes, it is saved.
- "How am I doing this month?", "How much did I spend on eating out since September?", "What's coming up?"
- "Delete the duplicate Uber from yesterday", "That lunch was €14, not €12".

## Goals

- Claude can read: accounts with balances, categories, transactions (search/filter), spending and income summaries
  for a period, recurring payments/income with their next due date, savings goals with their money.
- Claude can add, edit and delete transactions of every type the app has (expense, income, transfer, invest,
  divest), and mark a recurring entry as paid / received.
- **Nothing is changed without the owner's explicit yes** (decided: option B below).
- Every change obeys exactly the same money rules as the app (CLAUDE.md → Rules), so Jarvis can never do
  something the app would refuse.
- Works from the Claude app on iPhone and PC, and in Cowork, after a one-time sign-in.
- Built so later modules (portfolio, notes/Obsidian, notifications) plug into the same connector.

## Non-goals (this module)

- Editing accounts, categories, savings goals, goal moves, recurring entries themselves (only "mark paid").
- Investments/getquin, pension, broker cash, net worth (later module).
- Notifications, scheduled jobs, Obsidian (later modules).
- A chat screen inside LynxOS (possible later; it would reuse these tools).

## Anti-goals (a failure even if it "works")

- Any write happening without a confirmation step the owner saw in plain words (enforced by the proposal step,
  the instructions and the Claude app's Allow box; see Approaches).
- Any change that breaks a money rule (account below €0, goal below €0, archived account paid from, amount over
  MAX_CENTS, transfer to the same account…).
- The secret service_role key used to read or write the owner's data, or any data visible to anyone but the owner.
- Duplicate transactions from a confirmation being sent twice.
- Changing how the app itself behaves.

## Constraints

- Stack stays Vercel (serverless functions in `api/`) + Supabase. Publishing = `git push` to main.
- Supabase sends at most 1.000 rows per request: anything that can return more pages (fetchAll) or is added up in
  the database (rpc account_balances).
- Money in integer cents; amounts shown European style (€1.234,56) via formatCents.
- RLS on every table; new tables need RLS + own-rows policies; migrations via the Supabase plugin
  (apply_migration) and kept in `supabase/migrations`.
- New dependency approved by the owner: `@modelcontextprotocol/sdk` (official MCP toolkit).
- Tests: `npm run build` runs vitest; money-rule and calculation changes need tests.

## Approaches considered

**How confirmation works**
- **A · Claude app's own tool approval.** Simple, but the owner sees raw arguments (cents, uuids), and "Always
  allow" silently removes the confirmation forever.
- **B · Proposal, then confirm (chosen by the owner).** Write tools only create a *proposal*, stored on the server,
  and return a plain-language preview including balances before → after. Nothing changes until a separate
  `confirm_change` call. The rule lives in the connector, not in a client setting.

**How sure the server is that the owner said yes** (owner's decision, 2026-12-13): the server can't tell the
owner's "yes" from Claude's, so it relies on (1) the Jarvis instructions (never confirm without a clear yes in
the owner's own message) and (2) the Claude app's own Allow / Deny box before `confirm_change` (a real tap by the
owner; annotated destructive). Accepted weak spot: if the owner picks "Always allow" for confirm, only the
instructions remain. Rejected: a 4-digit code sent by phone notification (safest, too much friction for small
expenses).

**How Claude signs in**
- **Supabase OAuth 2.1 server (chosen, Claude's call).** Supabase acts as the identity provider; Claude registers
  itself (dynamic client registration) and the owner signs in once with their LynxOS email + password on a
  consent page served by LynxOS, then taps Allow. Tokens are normal Supabase user tokens, so RLS applies exactly
  as in the app. Beta, free on all plans.
- Secret URL / static token: rejected (a leaked link = full access, no RLS identity).

**Where proposals live**
- **Table `pending_changes` (chosen, Claude's call; needs the owner's OK as a data-model change).** One row per
  proposal, single use, expires. Survives between Claude's calls (serverless functions keep no memory) and
  makes a double confirm harmless.
- Signed token returned to Claude: no table, but can't be made single-use without storing something anyway.

## Design

### Pieces

1. **`api/mcp.js`** — Vercel function speaking MCP over Streamable HTTP (stateless). Every request must carry a
   valid Supabase access token (`Authorization: Bearer …`); otherwise it answers 401 with
   `WWW-Authenticate` pointing to the protected-resource metadata. With a valid token it creates a Supabase client
   *as that user* (publishable key + the user's token), so every query goes through RLS.
2. **OAuth discovery** — `/.well-known/oauth-protected-resource` (resource = the MCP URL, authorization server =
   the Supabase project's auth URL), following Supabase's "MCP authentication" guide. Supabase OAuth server
   enabled in the dashboard with dynamic registration on.
3. **Consent page** in LynxOS at the configured authorization path (e.g. `/oauth/consent`): if not signed in,
   the normal email + password login; then "Claude wants to access your LynxOS data" with Allow / Deny (calls
   Supabase's approve/deny). LynxOS look (logo, blue button). Must work in a normal browser tab (Claude opens it
   there), not only in the home-screen app.
4. **Shared money rules without the browser client.** Today `overdraftProblem`, `balanceChanges`, `goalProblem`,
   `holdings`, `formatCents`, MAX_CENTS, etc. live in modules that import `src/lib/supabase.js`, which reads
   `import.meta.env` and throws outside Vite. Move the pure functions into files with no supabase import
   (e.g. `src/lib/rules/…`), keep the old modules re-exporting them so the app is unchanged, and import the pure
   files from `api/`. Existing tests must keep passing.
5. **Migration 023 `pending_changes`**: id uuid, user_id (default auth.uid()), kind (`add` | `edit` | `delete` |
   `pay_recurring`), target_id (transaction or recurring id, null for add), payload jsonb (the full new row),
   snapshot jsonb (the transaction as it was, for edit/delete), preview text, status (`pending` | `done` |
   `cancelled` | `expired`), created_at, expires_at (created + 10 minutes). RLS own rows; `delete_my_data` clears it.
6. **Instructions for the Jarvis Project** in `docs/jarvis/project-instructions.md` (owner pastes into a Claude
   Project): who the owner is, euros and European numbers, always show the preview and wait for a clear yes before
   `confirm_change`, never confirm on its own, ask when the account or amount is unclear.

### Tools (module 1)

Read (no confirmation):
- `get_overview` — today: total in accounts, each account's balance, this budget period's left to spend and
  days left, spending this month vs the usual month, next 3 recurring entries.
- `list_accounts`, `list_categories` (expense / income), `list_goals` (goals + General savings with money).
- `find_transactions` — filters: date from/to, types, account, category, text in the name, min/max amount;
  newest first, limit (default 30, max 200) and a total count; each row has id, date, type, amount, name,
  category, account(s), goal.
- `spending_summary` — for a date range: income, spending, kept, by category (amount, share, count), top places.
  Transfers and invest/divest excluded from spending and income (same as Analytics).
- `list_recurring` — active and paused entries, amount, frequency, next due, account, category.

Write (proposal only):
- `propose_add_transaction` — type, amount (euros as text or number, converted to cents with the app's parsing),
  name, date (default today), account (default: the pinned default account, else last used), category (default:
  the one last used with the same name, same as the app's suggestion), to_account (transfers), goal (only when
  savings money moves; default General savings).
- `propose_edit_transaction` — id + only the fields to change.
- `propose_delete_transaction` — id.
- `propose_mark_recurring_paid` — recurring id, account (default its own), goal when savings move, and optionally
  a different amount or date ("it was €13,99 this time", "paid yesterday"; record_recurring_payment already takes
  p_amount_cents and p_date). (Claude's call.)
- `confirm_change` — proposal id. Annotated as destructive (not read-only) so the Claude app treats it as a change. Re-reads fresh balances, goals and (for edit/delete) the current row; if the row
  changed since the proposal or a rule now fails, refuses with the reason and nothing is saved. Otherwise saves
  (recurring "paid" through rpc `record_recurring_payment`, as the app does), marks the proposal done, and
  answers what was saved plus the new balance(s).
- `cancel_change` — proposal id.

Double confirm and races (Claude's call): `confirm_change` first claims the proposal with one conditional update
(`status = 'done' where id = … and status = 'pending' and expires_at > now()` returning the row); only the call
that gets the row back saves, so a repeated confirm does nothing. Rules are re-checked in the connector right
before saving, like the app does; a tiny race with the app saving at the same second is accepted (single user),
so no new database function is needed. If the save itself fails, the proposal is set back to pending.

Access (Claude's calls): the owner removes Jarvis's access by removing the connector in Claude's settings; no
Profile row and no "added by Jarvis" marker on transactions in this module. The phone's app lock (PIN / Face ID)
doesn't apply to the connector, which is guarded by the one-time sign-in and the Claude app's own login.

Accounts, categories and goals may be given by name (case-insensitive, accents ignored) or id; an ambiguous or
unknown name returns the choices instead of guessing.

### Proposal preview (what the owner reads)

Plain text, European numbers, one change per proposal, e.g.:

```
Add expense €12,00 · Pingo Doce · Groceries · Revolut · today (13 Dec)
Revolut: €340,00 → €328,00
```
```
Delete expense €8,50 · Uber · Transport · Main card · 12 Dec
Main card: €1.204,10 → €1.212,60
```
A proposal that would break a rule is not created; the tool answers with the same message the app shows
(e.g. "Not enough money in Revolut: it has €5,00, so this would leave it at −€7,00.").

### Money rules applied (same as the app)

Amount > 0 and ≤ MAX_CENTS; no account below €0 (only accounts the change lowers); no goal below €0; archived
accounts can't be paid from; transfers need a different to-account and no category; invest/divest have no
category or to-account; goal only when savings money moves; categories must match the kind (expense/income).

### Testing

- Unit tests (vitest) for: preview text, name → id matching, defaults, rule checks on proposals, confirm refusing
  a changed row or an expired / already-done proposal.
- End-to-end before publishing: run the MCP endpoint locally against the real project with the owner's sign-in,
  or connect the deployed connector in the Claude app and try: add, edit, delete, a refused overdraft, a
  double confirm.

## Left to the builder

- Exact file layout under `api/` and `src/lib/rules/`; whether Vercel needs a rewrite for `/oauth/consent` and
  `/.well-known/…` (current vercel.json has none; the PWA's navigateFallback must not swallow them).
- Exact tool argument names and descriptions (written so Claude picks the right tool).
- Whether `get_overview` reuses budget.js / analytics.js directly or a lighter calculation, as long as numbers
  match the app.
- Cleaning up expired proposals (on read is enough; no cron needed).
