import { balanceChanges } from './balances.js'
import { formatCents } from '../money.js'
import { todayISO } from './dates.js'

// Savings goals follow the real money (migration 011). Nothing is stored per goal: its money is
//   + how much each transaction tagged with it moves the savings accounts (in adds, out takes away)
//   + moves from other goals − moves to other goals (goal_moves, no money leaves the account).
// Savings money without a goal is General savings (key null): the savings accounts' starting
// balances, untagged transactions and moves to/from null. So goals + General savings always add up
// to the savings accounts' balance. Archived savings accounts count too (they're at €0 anyway).

export const GENERAL = { id: null, name: 'General savings', icon: '🏦', target_cents: null, deadline: null }

export const savingsAccounts = (accounts) => accounts.filter((a) => a.type === 'savings' && !a.archived)

// How much a transaction moves the savings accounts in total (transfers between two savings accounts: 0)
export function savingsEffect(accounts, t) {
  const ids = new Set(accounts.filter((a) => a.type === 'savings').map((a) => a.id))
  let cents = 0
  for (const [id, c] of balanceChanges(null, t)) if (ids.has(id)) cents += c
  return cents
}

// Map goal id (null = General savings) → cents
export function holdings(accounts, transactions, moves) {
  const out = new Map([[null, 0]])
  const add = (id, cents) => out.set(id ?? null, (out.get(id ?? null) ?? 0) + cents)
  for (const a of accounts) if (a.type === 'savings') add(null, a.starting_balance_cents)
  for (const t of transactions) {
    const cents = savingsEffect(accounts, t)
    if (cents) add(t.goal_id, cents)
  }
  for (const m of moves) {
    add(m.from_goal_id, -m.amount_cents)
    add(m.to_goal_id, m.amount_cents)
  }
  return out
}

export const goalName = (state, id) => (id ? (state.goals.find((g) => g.id === id)?.name ?? 'This goal') : GENERAL.name)

// Money rule: no goal (General savings included) can go below €0. Like the overdraft rule, only
// goals this change lowers are checked. `change` is { transactions?, moves?, accounts? } with the
// lists as they'd be after the change. Returns a message, or null if it's fine.
export function goalProblem(state, change) {
  const before = holdings(state.accounts, state.transactions, state.moves)
  const after = holdings(change.accounts ?? state.accounts, change.transactions ?? state.transactions, change.moves ?? state.moves)
  for (const [id, cents] of after) {
    const was = before.get(id) ?? 0
    if (cents < 0 && cents < was) {
      return `${goalName(state, id)} has ${formatCents(Math.max(was, 0))}, so this would leave it at ${formatCents(cents)}.`
    }
  }
  return null
}

// Replacing transaction `before` with `after` (either may be null; `after` carries goal_id)
export function transactionGoalProblem(state, before, after) {
  const list = state.transactions.filter((t) => !before || t.id !== before.id)
  if (after) list.push({ ...after, id: before?.id ?? 'new' })
  return goalProblem(state, { transactions: list })
}

// Every move in or out of one goal (null = General savings), newest first: transactions that move the
// savings accounts and are tagged with it, and goal moves to or from it. Each item:
// { key, date, created_at, cents (+ in, − out), label } — label like "From Main card" or "To Trip".
export function goalHistory(state, goalId) {
  const id = goalId ?? null
  const accountName = (aid) => state.accounts.find((a) => a.id === aid)?.name ?? 'an account'
  const name = (gid) => goalName(state, gid ?? null)
  const items = []
  for (const t of state.transactions) {
    if ((t.goal_id ?? null) !== id) continue
    const cents = savingsEffect(state.accounts, t)
    if (!cents) continue
    let label
    if (t.type === 'transfer') label = cents > 0 ? `From ${accountName(t.account_id)}` : `To ${accountName(t.to_account_id)}`
    else label = t.note?.trim() || { income: 'Income', expense: 'Expense', invest: 'Invested', divest: 'Taken out of investments' }[t.type] || 'Transaction'
    items.push({ key: `t${t.id}`, date: t.date, created_at: t.created_at ?? '', cents, label })
  }
  for (const m of state.moves) {
    const from = m.from_goal_id ?? null
    const to = m.to_goal_id ?? null
    if (from === to) continue
    const date = m.date ?? m.created_at?.slice(0, 10) ?? todayISO()
    if (to === id) items.push({ key: `m${m.id}`, date, created_at: m.created_at ?? '', cents: m.amount_cents, label: `From ${name(from)}` })
    else if (from === id) items.push({ key: `m${m.id}`, date, created_at: m.created_at ?? '', cents: -m.amount_cents, label: `To ${name(to)}` })
  }
  return items.sort((a, b) => (b.date + b.created_at).localeCompare(a.date + a.created_at))
}

// Whole months left until the deadline (at least 1 while it's still ahead)
export function monthsLeft(deadline, today = todayISO()) {
  const [ty, tm, td] = today.split('-').map(Number)
  const [y, m, d] = deadline.split('-').map(Number)
  let months = (y - ty) * 12 + (m - tm)
  if (d > td) months += 1
  return months
}

// What a goal needs per month to make its deadline: null (reached or no deadline), { overdue: true } or { perMonth }
export function goalPace(goal, savedCents, today = todayISO()) {
  const left = goal.target_cents - savedCents
  if (left <= 0 || !goal.deadline) return null
  const months = monthsLeft(goal.deadline, today)
  if (months <= 0) return { overdue: true }
  return { perMonth: Math.ceil(left / months) }
}
