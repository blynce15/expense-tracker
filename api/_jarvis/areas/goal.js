import { randomUUID } from 'node:crypto'
import { balanceChanges, formatCents, goalProblem, holdings, savingsAccounts } from '../../../src/lib/rules/index.js'
import { resolve, toCents } from '../match.js'
import { checkChange } from '../propose.js'
import { dayText } from '../preview.js'

// Savings goals (the app's Savings screen): create, edit, add money, take out, move between goals.
// payload.action: create | edit | add_money | take_out | move.
// Money in and out of a goal is a goal_move (between goals) or a transfer card <-> savings account tagged with the goal.
// Every create uses the proposal id as the new row's id (a goal's start-with move has its own id, move_id, kept in the
// payload), so a retried confirm never creates a row twice.
export const kind = 'goal'

const GENERAL_NAME = 'General savings'
const DEFAULT_ICON = '🎯'

const isGeneral = (s) => String(s ?? '').trim().toLowerCase() === GENERAL_NAME.toLowerCase()
const nameOf = (state, id) => (id ? (state.goals.find((g) => g.id === id)?.name ?? 'This goal') : GENERAL_NAME)

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// Goal input → { id } (null = General savings) | { error, choices }
function pickGoal(ctx, input, label = 'goal') {
  if (isGeneral(input)) return { id: null }
  const r = resolve(ctx.goalsState.goals, input, label)
  if (r.error) {
    if (r.error.startsWith('More than one')) return r
    return { error: `${r.error}, ${GENERAL_NAME}`, choices: [...r.choices, GENERAL_NAME] }
  }
  return { id: r.item.id }
}

const cardsOf = (ctx) => ctx.accounts.filter((a) => a.type !== 'savings' && !a.archived)

// The other side of add money / take out: a goal (General included) or a card
function pickSide(ctx, input, label) {
  if (isGeneral(input)) return { goal: true, id: null }
  const g = resolve(ctx.goalsState.goals, input, 'goal')
  const c = resolve(cardsOf(ctx), input, 'card')
  if (!g.error && !c.error) return { error: `"${input}" matches both a goal and a card. Say which.`, choices: [g.item.name, c.item.name] }
  if (!g.error) return { goal: true, id: g.item.id }
  if (!c.error) return { card: true, id: c.item.id }
  const ambiguous = [g, c].find((r) => r.error.startsWith('More than one'))
  if (ambiguous) return { error: ambiguous.error, choices: ambiguous.choices }
  const choices = [...cardsOf(ctx).map((a) => a.name), ...ctx.goalsState.goals.map((x) => x.name), GENERAL_NAME]
  return { error: `No card or goal matches "${input}" (${label}). Available: ${choices.join(', ')}`, choices }
}

function totalLine(state, id, change) {
  const before = holdings(state.accounts, state.transactions, state.moves).get(id) ?? 0
  const after = holdings(state.accounts, change.transactions ?? state.transactions, change.moves ?? state.moves).get(id) ?? 0
  const goal = id ? state.goals.find((g) => g.id === id) : null
  const of = goal ? ` of ${formatCents(goal.target_cents)}` : ''
  return `${nameOf(state, id)}: ${formatCents(before)} → ${formatCents(after)}${of}`
}

const moveRow = (from, to, cents, date) => ({ from_goal_id: from, to_goal_id: to, amount_cents: cents, date })

function proposeCreate(input, ctx) {
  const name = String(input.name ?? '').trim()
  if (!name) return { error: 'Give the goal a name.' }
  const t = toCents(input.target)
  if (t.error) return { error: `Target: ${t.error}` }
  if (ctx.goalsState.goals.some((g) => g.name.trim().toLowerCase() === name.toLowerCase())) return { error: `There is already a goal called "${name}".` }
  const deadline = input.deadline ?? null
  if (deadline !== null && !validDate(deadline)) return { error: `"${deadline}" isn't a valid date. Use YYYY-MM-DD, for example 2026-12-13.` }
  let start = 0
  if (input.start_with !== undefined && input.start_with !== null && input.start_with !== 0) {
    const s = toCents(input.start_with)
    if (s.error) return { error: `Start with: ${s.error}` }
    start = s.cents
  }
  const payload = {
    action: 'create',
    name,
    icon: String(input.icon ?? '').trim() || DEFAULT_ICON,
    target_cents: t.cents,
    deadline,
    start_with_cents: start,
    move_id: start ? randomUUID() : null,
    date: ctx.today,
  }
  const lines = [`Create goal ${payload.icon} ${name} · ${formatCents(t.cents)} target${deadline ? ` · by ${dayText(deadline, ctx.today)}` : ''}`]
  if (start) {
    const move = moveRow(null, 'new', start, ctx.today)
    const state = { ...ctx.goalsState, goals: [...ctx.goalsState.goals, { id: 'new', name, target_cents: t.cents }] }
    const problem = goalProblem(state, { moves: [...state.moves, move] })
    if (problem) return { error: problem }
    lines.push(`Start with ${formatCents(start)} from ${GENERAL_NAME}`)
    lines.push(totalLine(state, null, { moves: [...state.moves, move] }))
  }
  return { kind, target_id: null, payload, snapshot: null, preview: lines.join('\n') }
}

function proposeEdit(input, ctx) {
  const g = pickGoal(ctx, input.goal)
  if (g.error) return g
  if (g.id === null) return { error: `${GENERAL_NAME} is not a goal, so it can't be edited.` }
  const goal = ctx.goalsState.goals.find((x) => x.id === g.id)
  const changes = {}
  const lines = []
  if (input.name !== undefined) {
    const name = String(input.name ?? '').trim()
    if (!name) return { error: 'Give the goal a name.' }
    if (ctx.goalsState.goals.some((x) => x.id !== goal.id && x.name.trim().toLowerCase() === name.toLowerCase())) return { error: `There is already a goal called "${name}".` }
    if (name !== goal.name) { changes.name = name; lines.push(`Name: ${goal.name} → ${name}`) }
  }
  if (input.icon !== undefined) {
    const icon = String(input.icon ?? '').trim() || DEFAULT_ICON
    if (icon !== (goal.icon || DEFAULT_ICON)) { changes.icon = icon; lines.push(`Icon: ${goal.icon || DEFAULT_ICON} → ${icon}`) }
  }
  if (input.target !== undefined) {
    const t = toCents(input.target)
    if (t.error) return { error: `Target: ${t.error}` }
    if (t.cents !== goal.target_cents) { changes.target_cents = t.cents; lines.push(`Target: ${formatCents(goal.target_cents)} → ${formatCents(t.cents)}`) }
  }
  if (input.deadline !== undefined) {
    const d = input.deadline === '' ? null : input.deadline
    if (d !== null && !validDate(d)) return { error: `"${d}" isn't a valid date. Use YYYY-MM-DD, for example 2026-12-13.` }
    if (d !== (goal.deadline ?? null)) {
      changes.deadline = d
      lines.push(`Deadline: ${goal.deadline ? dayText(goal.deadline, ctx.today) : 'none'} → ${d ? dayText(d, ctx.today) : 'none'}`)
    }
  }
  if (!lines.length) return { error: `Nothing to change on ${goal.name}.` }
  return { kind, target_id: goal.id, payload: { action: 'edit', changes }, snapshot: goal, preview: [`Change goal ${goal.name}`, ...lines].join('\n') }
}

// add_money / take_out: the goal and the other side (card = transfer, goal = move)
function proposeMoney(action, input, ctx) {
  const add = action === 'add_money'
  const g = pickGoal(ctx, input.goal)
  if (g.error) return g
  const amt = toCents(input.amount)
  if (amt.error) return { error: amt.error }
  const side = pickSide(ctx, add ? input.from : input.to, add ? 'from' : 'to')
  if (side.error) return side
  const state = ctx.goalsState
  const goalName = nameOf(state, g.id)

  if (side.goal) {
    if (side.id === g.id) return { error: `That is the same goal on both sides (${goalName}).` }
    const [from, to] = add ? [side.id, g.id] : [g.id, side.id]
    const move = moveRow(from, to, amt.cents, ctx.today)
    const problem = goalProblem(state, { moves: [...state.moves, move] })
    if (problem) return { error: problem }
    const change = { moves: [...state.moves, move] }
    const other = nameOf(state, side.id)
    const head = add ? `Add ${formatCents(amt.cents)} to ${goalName} from ${other}` : `Take ${formatCents(amt.cents)} out of ${goalName} to ${other}`
    const lines = [head, totalLine(state, g.id, change), totalLine(state, side.id, change)]
    return { kind, target_id: g.id, payload: { action, move }, snapshot: null, preview: lines.join('\n') }
  }

  const savings = savingsAccounts(ctx.accounts)
  if (!savings.length) return { error: 'There is no savings account to hold the money. Add one in the app first.' }
  const card = ctx.accounts.find((a) => a.id === side.id)
  // The app: money in goes to the first savings account; money out comes from the one with the most money
  const account = add ? savings[0] : [...savings].sort((a, b) => b.balance_cents - a.balance_cents)[0]
  const [from, to] = add ? [card, account] : [account, card]
  const row = {
    type: 'transfer',
    amount_cents: amt.cents,
    date: ctx.today,
    account_id: from.id,
    to_account_id: to.id,
    category_id: null,
    note: goalName,
    goal_id: g.id,
  }
  const problem = checkChange(ctx, null, row)
  if (problem) return { error: problem }
  const moved = balanceChanges(null, row).get(card.id)
  const head = add ? `Add ${formatCents(amt.cents)} to ${goalName} from ${card.name}` : `Take ${formatCents(amt.cents)} out of ${goalName} to ${card.name}`
  const lines = [
    head,
    `${card.name}: ${formatCents(card.balance_cents)} → ${formatCents(card.balance_cents + moved)}`,
    totalLine(state, g.id, { transactions: [...state.transactions, { ...row, id: 'new' }] }),
  ]
  return { kind, target_id: g.id, payload: { action, row }, snapshot: null, preview: lines.join('\n') }
}

function proposeMove(input, ctx) {
  const f = pickGoal(ctx, input.from, 'from goal')
  if (f.error) return f
  const t = pickGoal(ctx, input.to, 'to goal')
  if (t.error) return t
  if (f.id === t.id) return { error: `That is the same goal on both sides (${nameOf(ctx.goalsState, f.id)}).` }
  const amt = toCents(input.amount)
  if (amt.error) return { error: amt.error }
  const state = ctx.goalsState
  const move = moveRow(f.id, t.id, amt.cents, ctx.today)
  const problem = goalProblem(state, { moves: [...state.moves, move] })
  if (problem) return { error: problem }
  const change = { moves: [...state.moves, move] }
  const lines = [`Move ${formatCents(amt.cents)} from ${nameOf(state, f.id)} to ${nameOf(state, t.id)}`, totalLine(state, f.id, change), totalLine(state, t.id, change)]
  return { kind, target_id: null, payload: { action: 'move', move }, snapshot: null, preview: lines.join('\n') }
}

export function propose(input, ctx) {
  switch (input?.action) {
    case 'create': return proposeCreate(input, ctx)
    case 'edit': return proposeEdit(input, ctx)
    case 'add_money':
    case 'take_out': return proposeMoney(input.action, input, ctx)
    case 'move': return proposeMove(input, ctx)
    default: return { error: 'Goal action must be one of: create, edit, add_money, take_out, move.' }
  }
}

async function one(db, table, col, id) {
  const { data, error } = await db.from(table).select('*').eq(col, id).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export const creates = (p) => p.payload?.action !== 'edit'

// create: { goal, move } (either may be missing after a half-done apply); edit: the goal row;
// money / move: the transaction or goal_move with this proposal's id (or null)
export async function current(db, p) {
  const a = p.payload.action
  if (a === 'edit') return one(db, 'savings_goals', 'id', p.target_id)
  if (a === 'create') {
    const goal = await one(db, 'savings_goals', 'id', p.id)
    const move = p.payload.move_id ? await one(db, 'goal_moves', 'id', p.payload.move_id) : null
    return { goal, move }
  }
  return one(db, p.payload.row ? 'transactions' : 'goal_moves', 'id', p.id)
}

// A create is saved only when every row of it exists
export function isSaved(p, fresh) {
  if (p.payload.action === 'create') return !!fresh?.goal && (!p.payload.move_id || !!fresh.move)
  return fresh?.id === p.id
}

const goalExists = (ctx, id) => id === null || ctx.goalsState.goals.some((g) => g.id === id)

export function check(ctx, extras, p, fresh) {
  const { action } = p.payload
  const state = ctx.goalsState
  if (action === 'edit') {
    const name = p.payload.changes.name
    if (name && state.goals.some((x) => x.id !== p.target_id && x.name.trim().toLowerCase() === name.toLowerCase())) return `There is already a goal called "${name}".`
    return null
  }
  if (action === 'create') {
    const { name, start_with_cents: start, move_id, date } = p.payload
    if (!fresh?.goal && state.goals.some((g) => g.name.trim().toLowerCase() === name.toLowerCase())) return `There is already a goal called "${name}".`
    if (!start || fresh?.move) return null
    const s = fresh?.goal ? state : { ...state, goals: [...state.goals, { id: p.id, name }] }
    return goalProblem(s, { moves: [...state.moves, { id: move_id, ...moveRow(null, p.id, start, date) }] })
  }
  if (action === 'add_money' || action === 'take_out') {
    if (p.payload.row) {
      if (!goalExists(ctx, p.payload.row.goal_id)) return 'That goal no longer exists.'
      return checkChange(ctx, null, p.payload.row)
    }
  }
  const m = p.payload.move
  if (!goalExists(ctx, m.from_goal_id) || !goalExists(ctx, m.to_goal_id)) return 'That goal no longer exists.'
  return goalProblem(state, { moves: [...state.moves, { id: p.id, ...m }] })
}

// a duplicate key means an earlier try already inserted this row
const ignoreDuplicate = (res) => (res.error?.code === '23505' ? { error: null } : res)

export async function apply(db, p, fresh) {
  const { action } = p.payload
  if (action === 'edit') {
    const res = await db.from('savings_goals').update(p.payload.changes).eq('id', p.target_id).select('id')
    if (res.error) return { error: res.error.message }
    return res.data?.length ? {} : { error: 'That goal is no longer there.' }
  }
  if (action === 'create') {
    const { name, icon, target_cents, deadline, start_with_cents, move_id, date } = p.payload
    if (!fresh?.goal) {
      const res = ignoreDuplicate(await db.from('savings_goals').insert({ id: p.id, name, icon, target_cents, deadline }))
      if (res.error) return { error: res.error.message }
    }
    if (start_with_cents && !fresh?.move) {
      const res = ignoreDuplicate(await db.from('goal_moves').insert({ id: move_id, ...moveRow(null, p.id, start_with_cents, date) }))
      if (res.error) return { error: res.error.message }
    }
    return {}
  }
  const table = p.payload.row ? 'transactions' : 'goal_moves'
  const res = ignoreDuplicate(await db.from(table).insert({ ...(p.payload.row ?? p.payload.move), id: p.id }))
  return res.error ? { error: res.error.message } : {}
}
