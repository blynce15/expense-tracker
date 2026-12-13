import { balanceChanges } from './balances.js'
import { formatCents } from '../money.js'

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
