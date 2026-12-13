import { describe, it, expect } from 'vitest'
import { proposeAdd, proposeEdit, proposeDelete, proposePayRecurring, checkChange } from '../api/_jarvis/propose.js'
import { overdraftProblem } from '../src/lib/rules/index.js'

const accounts = [
  { id: 'main', name: 'Main card', type: 'debit', archived: false, balance_cents: 34000, starting_balance_cents: 34000 },
  { id: 'rev', name: 'Revolut', type: 'debit', archived: false, balance_cents: 500, starting_balance_cents: 500 },
  { id: 'sav', name: 'Savings', type: 'savings', archived: false, balance_cents: 100000, starting_balance_cents: 80000 },
  { id: 'old', name: 'Old card', type: 'debit', archived: true, balance_cents: 0, starting_balance_cents: 0 },
]
const categories = [
  { id: 'groc', name: 'Groceries', kind: 'expense' },
  { id: 'sal', name: 'Salary', kind: 'income' },
]
const goals = [{ id: 'travel', name: 'Travel' }]
const goalsState = {
  accounts: accounts.map((a) => ({ id: a.id, type: a.type, archived: a.archived, starting_balance_cents: a.starting_balance_cents })),
  transactions: [{ id: 'x1', type: 'income', amount_cents: 20000, account_id: 'sav', to_account_id: null, goal_id: 'travel' }],
  moves: [],
  goals,
}
const recurring = [
  { id: 'r1', type: 'expense', name: 'Netflix', amount_cents: 1299, frequency: 'monthly', start_date: '2026-01-10', next_due: '2026-12-10', account_id: 'main', category_id: 'groc', active: true },
  { id: 'r2', type: 'expense', name: 'Gym', amount_cents: 3000, frequency: 'monthly', start_date: '2026-01-10', next_due: '2026-12-20', account_id: 'main', category_id: null, active: false },
]
const ctx = {
  today: '2026-12-13',
  accounts,
  categories,
  goalsState,
  recurring,
  defaultAccountId: 'main',
  nameHistory: new Map([['expense|pingo doce', 'groc']]),
}

describe('proposeAdd', () => {
  it('builds a plain expense with the spec preview', () => {
    const p = proposeAdd({ type: 'expense', amount: '12', name: 'Pingo Doce', category: 'Groceries', account: 'Main card' }, ctx)
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('add')
    expect(p.payload.amount_cents).toBe(1200)
    expect(p.payload.date).toBe('2026-12-13')
    expect(p.preview).toBe('Add expense €12,00 · Pingo Doce · Groceries · Main card · today (13 Dec)\nMain card: €340,00 → €328,00')
  })
  it('uses the default account and suggests a category from the name', () => {
    const p = proposeAdd({ type: 'expense', amount: 12, name: 'pingo doce' }, ctx)
    expect(p.payload.account_id).toBe('main')
    expect(p.payload.category_id).toBe('groc')
  })
  it('refuses overdraft with the rule message', () => {
    const p = proposeAdd({ type: 'expense', amount: '12', account: 'Revolut' }, ctx)
    const msg = overdraftProblem(accounts, null, { type: 'expense', amount_cents: 1200, account_id: 'rev', to_account_id: null })
    expect(p.error).toBe(msg)
    expect(p.error).toMatch(/^Not enough money in Revolut: it has €5,00/)
  })
  it('refuses archived accounts, same-account transfers, transfer categories, wrong-kind categories', () => {
    expect(proposeAdd({ type: 'expense', amount: 5, account: 'Old card' }, ctx).error).toBeTruthy()
    expect(proposeAdd({ type: 'transfer', amount: 5, account: 'Main card', to_account: 'Main card' }, ctx).error).toBeTruthy()
    expect(proposeAdd({ type: 'transfer', amount: 5, account: 'Main card', to_account: 'Revolut', category: 'Groceries' }, ctx).error).toBeTruthy()
    expect(proposeAdd({ type: 'transfer', amount: 5, account: 'Main card' }, ctx).error).toBeTruthy()
    expect(proposeAdd({ type: 'expense', amount: 5, category: 'Salary' }, ctx).error).toMatch(/income/i)
  })
  it('checks goals when savings money leaves', () => {
    const tagged = proposeAdd({ type: 'transfer', amount: 300, account: 'Savings', to_account: 'Main card', goal: 'Travel' }, ctx)
    expect(tagged.error).toMatch(/^Travel has €200,00/)
    const general = proposeAdd({ type: 'transfer', amount: 300, account: 'Savings', to_account: 'Main card' }, ctx)
    expect(general.error).toBeUndefined()
    expect(general.payload.goal_id).toBeNull()
    expect(general.preview).toContain('Goal: General savings')
  })
  it('refuses a goal when no savings money moves', () => {
    expect(proposeAdd({ type: 'expense', amount: 5, goal: 'Travel' }, ctx).error).toBeTruthy()
  })
  it('refuses impossible dates and bad amounts', () => {
    expect(proposeAdd({ type: 'expense', amount: 5, date: '2026-02-30' }, ctx).error).toBeTruthy()
    expect(proposeAdd({ type: 'expense', amount: '-5' }, ctx).error).toMatch(/between/)
  })
  it('passes through ambiguous names with choices', () => {
    const c2 = { ...ctx, accounts: [...accounts, { id: 'rc', name: 'Revolut card', type: 'debit', archived: false, balance_cents: 1000 }] }
    const p = proposeAdd({ type: 'expense', amount: 5, account: 'card' }, c2)
    expect(p.error).toMatch(/More than one/)
    expect(p.choices.length).toBeGreaterThan(1)
  })
  it('asks which account when there is no default', () => {
    expect(proposeAdd({ type: 'expense', amount: 5 }, { ...ctx, defaultAccountId: null }).error).toMatch(/account/i)
  })
})

const current = { id: 't1', type: 'expense', amount_cents: 1200, date: '2026-12-13', account_id: 'main', to_account_id: null, category_id: 'groc', note: 'Pingo Doce', goal_id: null }

describe('proposeEdit / proposeDelete', () => {
  it('edits the amount', () => {
    const p = proposeEdit({ id: 't1', amount: '14' }, ctx, current)
    expect(p.kind).toBe('edit')
    expect(p.target_id).toBe('t1')
    expect(p.preview.startsWith('Change expense €14,00')).toBe(true)
    expect(p.preview).toContain('Was: ')
    expect(p.payload).toMatchObject({ amount_cents: 1400, account_id: 'main', category_id: 'groc', note: 'Pingo Doce' })
    expect(p.snapshot).toEqual(current)
    expect(p.preview).toContain('Main card: €340,00 → €338,00')
  })
  it('refuses a missing transaction', () => {
    expect(proposeEdit({ id: 't1', amount: 5 }, ctx, null).error).toBe("That transaction doesn't exist any more.")
    expect(proposeDelete(ctx, null).error).toBe("That transaction doesn't exist any more.")
  })
  it('deletes and shows the balance going up', () => {
    const p = proposeDelete(ctx, current)
    expect(p.kind).toBe('delete')
    expect(p.preview.startsWith('Delete expense')).toBe(true)
    expect(p.preview).toContain('Main card: €340,00 → €352,00')
  })
})

describe('proposePayRecurring', () => {
  it('refuses paused entries', () => {
    expect(proposePayRecurring({ recurring: 'Gym' }, ctx).error).toMatch(/paused/i)
  })
  it('pays with an amount override', () => {
    const p = proposePayRecurring({ recurring: 'Netflix', amount: '13,99' }, ctx)
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('pay_recurring')
    expect(p.payload).toMatchObject({ recurring_id: 'r1', amount_cents: 1399, account_id: 'main', date: '2026-12-10' })
    expect(p.preview.startsWith('Pay expense €13,99 · Netflix')).toBe(true)
  })
})

describe('checkChange', () => {
  const t = { id: 'o', type: 'income', amount_cents: 100, account_id: 'old', to_account_id: null, category_id: null, goal_id: null }
  it('refuses new money into an archived account', () => {
    expect(checkChange(ctx, null, t)).toBe('Old card is archived; pick another account.')
    expect(checkChange(ctx, null, { ...t, type: 'transfer', account_id: 'main', to_account_id: 'old' })).toBe('Old card is archived; pick another account.')
    expect(checkChange(ctx, null, { ...t, type: 'expense' })).toBeTruthy()
  })
  it('refuses paying a recurring income into an archived account', () => {
    const r = [{ id: 'r9', type: 'income', name: 'Pay', amount_cents: 100, frequency: 'monthly', start_date: '2026-01-10', next_due: '2026-12-10', account_id: 'old', category_id: null, active: true }]
    expect(proposePayRecurring({ recurring: 'Pay' }, { ...ctx, recurring: r }).error).toBe('Old card is archived; pick another account.')
  })
  it('lets an edit keep the archived account it already has', () => {
    const before = { ...t, id: 'e1', amount_cents: 50 }
    expect(checkChange(ctx, before, { ...before, amount_cents: 100 })).toBeNull()
  })
  it('keeps an archived category on an edit but refuses choosing one', () => {
    const cats = [...categories, { id: 'old', name: 'Old cat', kind: 'expense', archived: true }]
    const c2 = { ...ctx, categories, allCategories: cats }
    const cur = { ...current, category_id: 'old' }
    const p = proposeEdit({ id: 't1', amount: '14' }, c2, cur)
    expect(p.error).toBeUndefined()
    expect(p.preview).toContain('Old cat')
    expect(checkChange(c2, { ...current, category_id: 'groc' }, { ...current, category_id: 'old' })).toBe('Old cat is archived; pick another category.')
  })
})
