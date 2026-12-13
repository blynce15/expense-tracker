# Jarvis connector, module 2: the whole app — design

Builds on module 1 (docs/superpowers/specs/2026-12-13-jarvis-connector-expenses-design.md), which is live:
the LynxOS custom connector at /api/mcp, signed in through Supabase OAuth, with 13 tools for accounts,
categories, goals, recurring, transactions and summaries, and every change going proposal → owner's yes →
confirm_change (with the Claude app's Allow box).

## Intent

The owner wants to use Jarvis instead of opening the app for most things: ask anything about their money in
one chat, and do everyday changes and monthly chores by talking. Module 1 proved the pattern (add and delete
tested live on 2026-12-13). Its gap showed in the first real question: "how much do I have on my pension?"
Jarvis could not see the pension and, worse, said "LynxOS has no pension fund" and offered to make a
"Pension" savings goal instead.

## Goals

- Read everything the app shows: net worth (accounts, savings, investments, pension) today and over time;
  the getquin portfolio (value, gain, invested, dividends, positions, today's moves); broker cash; the pension
  (value, you / company put in, growth, history); savings goals with their history; Analytics' answers
  (this month vs usual, categories vs usual, where money goes, saving and investing, income by source,
  recurring costs and changes, records). Numbers match the app's screens.
- Change everyday things, each through the same proposal → yes → confirm_change:
  - savings goals: create, edit, add money, take out, move money between goals;
  - recurring payments and income: create, edit, pause, resume, delete;
  - pension: add or correct a month's update (value, you put in, company put in, units);
  - broker cash: add, edit, remove;
  - accounts: create, edit name and colour;
  - categories: create, edit, archive, unarchive, delete.
- Jarvis says plainly what it can't see or do, names the app screen for it, and never offers stand-ins.

## Non-goals (owner's decisions, 2026-12-13)

App only, Jarvis says "do that in the app" and names the screen:
- deleting accounts, deleting savings goals;
- changing settings (budget day, default account, profile, appearance, notifications, app lock, getquin link,
  pension fund setup or removal);
- archiving accounts; Delete all data.
Also not in this module: moving the monthly report or phone reminders to Claude (owner: maybe a later upgrade).

## Anti-goals

- Any change saved without a preview the owner saw and said yes to.
- A number that differs from the app's screen for the same thing.
- A change the app would refuse (an account or goal below €0, a second pension entry for a month, etc.).
- Breaking the app: the app must behave exactly as before.
- Claude guessing or inventing workarounds when it can't see something.

## Approaches (owner picked A)

- **A. One connector, tools grouped by area.** Each area gets one read tool and one propose tool with an
  `action`. About 25 tools in total; one sign-in; one "Always ask" setting (confirm_change). Needs the
  pending_changes table to accept new kinds (a small migration). **Chosen.**
- B. One tool per action (about 45 tools): clearest per tool, but a long list and more wrong-tool picks.
- C. Several connectors (Money, Investments, Savings): small each, but three sign-ins and cross-connector
  questions like net worth.

## Tools

Kept from module 1: get_overview, list_accounts, list_categories, list_goals, list_recurring,
find_transactions, spending_summary, propose_add/edit/delete_transaction, propose_mark_recurring_paid,
confirm_change, cancel_change.

New read tools (readOnlyHint):
- `get_net_worth` (range: 12 months | all time): today's parts (accounts, savings, investments = getquin +
  broker cash, pension) and the line per month, as Home and Analytics compute it.
- `get_portfolio`: getquin value, gain € and %, invested, dividends, realized profit, positions (value,
  gain, share), today's best/worst, allocation by kind, period changes (1D, 1M, YTD, 1Y, ALL), put in per
  month. Says when getquin isn't linked or can't be reached.
- `get_broker_cash`: each cash position (name, currency, amount, in euros at the ECB rate, updated when).
- `get_pension`: fund name and provider, value, you / company put in, growth, per unit, units, this year,
  history by month, whether this month's update is due.
- `get_goal`: one goal (or General savings): money, target, pace, history of moves in and out.
- `get_analytics` (topic: overview | spending | categories | saving | income | recurring | trends;
  period: month or year, default this month): the same answers as the Analytics pages.

New propose tools (readOnlyHint false, destructiveHint false), each returning a preview like module 1:
- `propose_goal_change` action create | edit | add_money | take_out | move.
  add_money / take_out follow the goal sheet: the other side is either a card (a real transfer between the
  card and a savings account, tagged with the goal) or another goal / General savings (a goal move, no
  money moves). Create can start with money from General savings.
- `propose_recurring_change` action create | edit | pause | resume | delete.
- `propose_pension_update` action add | edit (one entry per calendar month; the starting entry can't be
  removed; deleting an entry stays in the app).
- `propose_broker_cash_change` action add | edit | remove.
- `propose_account_change` action create | edit (name, colour; and starting balance, with the app's checks).
- `propose_category_change` action create | edit | archive | unarchive | delete (delete refused, as in the
  app, when transactions use the category: "archive it instead").

## Rules (same as the app)

Every rule the app enforces for these changes applies at proposal time and again at confirm on fresh data:
no account below €0, no goal (General included) below €0, a new account can't start below €0, amounts
capped at €9.999.999,99, one pension entry per month, archived accounts can't receive or pay. A proposal is
single-use, expires after 10 minutes, and is refused if the thing it changes was changed in the app since.

## Instructions to Claude (server + docs/jarvis/project-instructions.md)

Add: what Jarvis can't do (the non-goals above) and the screen to use instead; when something isn't visible
(e.g. getquin not linked), say so; never suggest a goal, category or transaction as a stand-in for
something else.

## Decided by Claude (owner may correct)

- Account edit covers name, colour and starting balance; changing an account's type stays in the app
  (it moves money in or out of savings goals).
- Pension fund setup and removal count as settings (app only); monthly entries are Jarvis's.
- Deleting a pension entry stays in the app; correcting one is allowed.
- The getquin portfolio is fetched by the server the same way the app's api/getquin.js does (owner's
  saved share link, Frankfurt region, EUR only). Prices for one position's chart are not included.
- api/mcp.js already runs in Frankfurt (fra1); it gets a longer time limit (maxDuration 30 s) for the
  getquin fetch. When getquin can't be reached or isn't linked, net worth and analytics still answer with
  the rest and say plainly "investments not included: getquin couldn't be reached" (partial, never silent).
- The dollar rate is fetched by the server (ECB via frankfurter, as the app does). If it can't be fetched,
  dollar cash is listed in dollars and left out of euro totals, with a note saying so.
- "Put in per month" uses user_settings.answers.getquinSince exactly as the app does.
- Broker cash lives in user_settings.answers (one jsonb). Jarvis writes only the brokerCash key: it re-reads
  answers at confirm, refuses if brokerCash changed since the proposal, and merges the new list into the
  rest of answers. No extra migration (single user).
- The instructions carry a fixed list of app-only actions with the screen for each (e.g. "Delete an
  account: Profile → Accounts & cards → the account → Delete").
- Analytics and net worth reuse the app's own calculations, moved into code the server can load (as module 1
  did with src/lib/rules/), so the numbers can't drift.

## Left to the builder

Tool argument shapes and preview wording (following module 1's style), how the shared calculations are
split, test layout, and the order of the plan's tasks.
