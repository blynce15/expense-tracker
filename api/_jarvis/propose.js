import {
  balanceChanges,
  overdraftProblem,
  savingsEffect,
  transactionGoalProblem,
  suggestCategory,
} from '../../src/lib/rules/index.js'
import { resolve, toCents } from './match.js'
import { previewText } from './preview.js'

const GENERAL_NAME = 'General savings'
const TYPES = ['expense', 'income', 'transfer', 'invest', 'divest']
const NO_LONGER = "That transaction doesn't exist any more."

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

const dateError = (s) => `"${s}" isn't a valid date. Use YYYY-MM-DD, for example 2026-12-13.`

// Every rule that works on full rows. before / after are rows (either may be null). Returns a sentence or null.
export function checkChange(ctx, before, after) {
  if (after) {
    const acc = ctx.accounts.find((a) => a.id === after.account_id)
    if (!acc) return 'That account no longer exists.'
    // New money can't go to an archived account; an edit may keep the account it already has.
    for (const f of ['account_id', 'to_account_id']) {
      const a = after[f] && ctx.accounts.find((x) => x.id === after[f])
      if (a?.archived && after[f] !== (before?.[f] ?? null)) return `${a.name} is archived; pick another account.`
    }
    if (after.type === 'transfer') {
      if (!after.to_account_id) return 'A transfer needs a destination account.'
      if (after.to_account_id === after.account_id) return 'A transfer needs two different accounts.'
      if (!ctx.accounts.some((a) => a.id === after.to_account_id)) return 'The destination account no longer exists.'
      if (after.category_id) return "A transfer can't have a category."
    } else if (after.type === 'invest' || after.type === 'divest') {
      if (after.category_id) return "Investing can't have a category."
      if (after.to_account_id) return "Investing can't have a destination account."
    } else if (after.type === 'expense' || after.type === 'income') {
      if (after.to_account_id) return 'Only a transfer has a destination account.'
      if (after.category_id) {
        const all = ctx.allCategories ?? ctx.categories
        const c = all.find((x) => x.id === after.category_id)
        if (!c) return 'That category no longer exists.'
        if (c.archived && after.category_id !== (before?.category_id ?? null)) return `${c.name} is archived; pick another category.`
        if (c.kind !== after.type) return `${c.name} is an ${c.kind} category, so it can't be used for this ${after.type}.`
      }
    } else return `Unknown type "${after.type}".`
  }
  for (const [id, cents] of balanceChanges(before, after)) {
    const a = ctx.accounts.find((x) => x.id === id)
    if (a && a.archived && cents < 0) return `${a.name} is archived, so money can't leave it.`
  }
  if (after) {
    const moves = savingsEffect(ctx.goalsState.accounts, after) !== 0
    if (after.goal_id && !moves) return 'Only transactions that move savings money can have a goal.'
    if (after.goal_id && !ctx.goalsState.goals.some((g) => g.id === after.goal_id)) return 'That goal no longer exists.'
  }
  return overdraftProblem(ctx.accounts, before, after) ?? transactionGoalProblem(ctx.goalsState, before, after)
}

function namesFor(ctx, t) {
  const acc = (id) => ctx.accounts.find((a) => a.id === id)?.name ?? ''
  return {
    account: acc(t.account_id),
    toAccount: t.to_account_id ? acc(t.to_account_id) : '',
    category: t.category_id ? ((ctx.allCategories ?? ctx.categories).find((c) => c.id === t.category_id)?.name ?? '') : '',
  }
}

function balanceLines(ctx, before, after) {
  const change = balanceChanges(before, after)
  const lines = []
  for (const a of ctx.accounts) {
    const c = change.get(a.id)
    if (c) lines.push({ name: a.name, before_cents: a.balance_cents, after_cents: a.balance_cents + c })
  }
  return lines
}

function goalNameFor(ctx, row) {
  if (!row) return null
  if (row.goal_id) return ctx.goalsState.goals.find((g) => g.id === row.goal_id)?.name ?? 'This goal'
  return savingsEffect(ctx.goalsState.accounts, row) !== 0 ? GENERAL_NAME : null
}

// Goal input → { goal_id } | { error }. "General savings" (or empty) = null.
function resolveGoal(ctx, input) {
  if (input === undefined) return { unset: true }
  if (input === null || String(input).trim() === '') return { goal_id: null }
  if (String(input).trim().toLowerCase() === GENERAL_NAME.toLowerCase()) return { goal_id: null }
  const r = resolve(ctx.goalsState.goals, input, 'goal')
  return r.error ? r : { goal_id: r.item.id }
}

function pick(list, input, label) {
  const r = resolve(list, input, label)
  return r.error ? { error: r.error, choices: r.choices } : { id: r.item.id }
}

// Shared by add / edit: fields = merged row inputs. Runs checks, builds the result.
function finish(ctx, { kind, target_id, before, row, snapshot, verb, was }) {
  const problem = checkChange(ctx, before, row)
  if (problem) return { error: problem }
  const preview = previewText({
    verb,
    t: row,
    names: namesFor(ctx, row),
    balanceLines: balanceLines(ctx, before, row),
    goalName: goalNameFor(ctx, row),
    was,
    today: ctx.today,
  })
  return { kind, target_id, payload: row, snapshot, preview }
}

export function proposeAdd(input, ctx) {
  const type = input.type
  if (!TYPES.includes(type)) return { error: `Type must be one of: ${TYPES.join(', ')}.` }
  const date = input.date ?? ctx.today
  if (!validDate(date)) return { error: dateError(date) }
  const amt = toCents(input.amount)
  if (amt.error) return { error: amt.error }

  let account_id = ctx.defaultAccountId
  if (input.account !== undefined && input.account !== null && input.account !== '') {
    const r = pick(ctx.accounts, input.account, 'account')
    if (r.error) return r
    account_id = r.id
  }
  if (!account_id) return { error: 'Which account should this use? I have no default account to fall back on.' }

  let to_account_id = null
  if (input.to_account) {
    const r = pick(ctx.accounts, input.to_account, 'account')
    if (r.error) return r
    to_account_id = r.id
  }
  const note = input.name ? String(input.name).trim() : ''
  let category_id = null
  if (input.category) {
    const r = pick(ctx.categories.filter((c) => !c.archived), input.category, 'category')
    if (r.error) return r
    category_id = r.id
  } else if (type === 'expense' || type === 'income') {
    const s = note ? suggestCategory(ctx.nameHistory, type, note) : null
    if (s && ctx.categories.some((c) => c.id === s && c.kind === type)) category_id = s
  }
  const g = resolveGoal(ctx, input.goal)
  if (g.error) return g

  const row = {
    type,
    amount_cents: amt.cents,
    date,
    account_id,
    to_account_id,
    category_id,
    note: note || null,
    goal_id: g.goal_id ?? null,
  }
  return finish(ctx, { kind: 'add', target_id: null, before: null, row, snapshot: null, verb: 'Add' })
}

export function proposeEdit(input, ctx, current) {
  if (!current) return { error: NO_LONGER }
  const type = input.type ?? current.type
  if (!TYPES.includes(type)) return { error: `Type must be one of: ${TYPES.join(', ')}.` }
  const date = input.date ?? current.date
  if (!validDate(date)) return { error: dateError(date) }
  let amount_cents = current.amount_cents
  if (input.amount !== undefined) {
    const amt = toCents(input.amount)
    if (amt.error) return { error: amt.error }
    amount_cents = amt.cents
  }
  let account_id = current.account_id
  if (input.account) {
    const r = pick(ctx.accounts, input.account, 'account')
    if (r.error) return r
    account_id = r.id
  }
  let to_account_id = current.to_account_id ?? null
  if (input.to_account) {
    const r = pick(ctx.accounts, input.to_account, 'account')
    if (r.error) return r
    to_account_id = r.id
  } else if (type !== 'transfer') to_account_id = null
  let category_id = current.category_id ?? null
  if (input.category) {
    const r = pick(ctx.categories.filter((c) => !c.archived), input.category, 'category')
    if (r.error) return r
    category_id = r.id
  } else if (type === 'transfer' || type === 'invest' || type === 'divest') category_id = null
  else if (type !== current.type && category_id) {
    // switching expense <-> income: the old category's kind no longer fits
    const c = (ctx.allCategories ?? ctx.categories).find((x) => x.id === category_id)
    if (c && c.kind !== type) category_id = null
  }
  const note = input.name !== undefined ? String(input.name ?? '').trim() || null : (current.note ?? null)
  const g = resolveGoal(ctx, input.goal)
  if (g.error) return g
  const row = { type, amount_cents, date, account_id, to_account_id, category_id, note, goal_id: current.goal_id ?? null }
  if (!g.unset) row.goal_id = g.goal_id
  else if (savingsEffect(ctx.goalsState.accounts, row) === 0) row.goal_id = null // no longer moves savings: drop the old tag
  return finish(ctx, {
    kind: 'edit',
    target_id: current.id,
    before: current,
    row,
    snapshot: current,
    verb: 'Change',
    was: { t: current, names: namesFor(ctx, current) },
  })
}

export function proposeDelete(ctx, current) {
  if (!current) return { error: NO_LONGER }
  const problem = checkChange(ctx, current, null)
  if (problem) return { error: problem }
  const preview = previewText({
    verb: 'Delete',
    t: current,
    names: namesFor(ctx, current),
    balanceLines: balanceLines(ctx, current, null),
    goalName: goalNameFor(ctx, current),
    today: ctx.today,
  })
  return { kind: 'delete', target_id: current.id, payload: null, snapshot: current, preview }
}

// The transaction a recurring "Paid" / "Received" creates.
export function payRowFor(entry, payload) {
  return {
    type: entry.type === 'income' ? 'income' : 'expense',
    amount_cents: payload.amount_cents,
    date: payload.date,
    account_id: payload.account_id,
    to_account_id: null,
    category_id: entry.category_id ?? null,
    note: entry.name,
    goal_id: payload.goal_id ?? null,
  }
}

export function proposePayRecurring(input, ctx) {
  const r = resolve(ctx.recurring, input.recurring, 'recurring payment')
  if (r.error) return { error: r.error, choices: r.choices }
  const entry = r.item
  if (!entry.active) return { error: `${entry.name} is paused. Resume it in the app first.` }
  const date = input.date ?? (entry.next_due < ctx.today ? entry.next_due : ctx.today)
  if (!validDate(date)) return { error: dateError(date) }
  let amount_cents = entry.amount_cents
  if (input.amount !== undefined) {
    const amt = toCents(input.amount)
    if (amt.error) return { error: amt.error }
    amount_cents = amt.cents
  }
  let account_id = entry.account_id ?? ctx.defaultAccountId
  if (input.account) {
    const a = pick(ctx.accounts, input.account, 'account')
    if (a.error) return a
    account_id = a.id
  }
  if (!account_id) return { error: 'Which account should this use?' }
  const g = resolveGoal(ctx, input.goal)
  if (g.error) return g
  const payload = { recurring_id: entry.id, amount_cents, account_id, date, goal_id: g.goal_id ?? null }
  const row = payRowFor(entry, payload)
  const problem = checkChange(ctx, null, row)
  if (problem) return { error: problem }
  const preview = previewText({
    verb: row.type === 'income' ? 'Receive' : 'Pay',
    t: row,
    names: namesFor(ctx, row),
    balanceLines: balanceLines(ctx, null, row),
    goalName: goalNameFor(ctx, row),
    today: ctx.today,
  })
  return {
    kind: 'pay_recurring',
    target_id: entry.id,
    payload,
    snapshot: entry,
    preview,
  }
}
