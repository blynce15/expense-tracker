import { describe, it, expect } from 'vitest'
import { summarize, overviewFrom } from '../api/_jarvis/read.js'

const categories = [
  { id: 'groc', name: 'Groceries', kind: 'expense' },
  { id: 'eat', name: 'Eating out', kind: 'expense' },
  { id: 'sal', name: 'Salary', kind: 'income' },
]
const rows = [
  { type: 'income', amount_cents: 200000, date: '2026-12-01', category_id: 'sal', note: 'Salary' },
  { type: 'expense', amount_cents: 30000, date: '2026-12-02', category_id: 'groc', note: 'Pingo Doce' },
  { type: 'expense', amount_cents: 20000, date: '2026-12-03', category_id: 'eat', note: 'pingo doce' },
  { type: 'transfer', amount_cents: 50000, date: '2026-12-04', category_id: null, note: '' },
  { type: 'invest', amount_cents: 10000, date: '2026-12-05', category_id: null, note: 'ETF' },
  { type: 'divest', amount_cents: 7000, date: '2026-12-06', category_id: null, note: '' },
]

describe('summarize', () => {
  const s = summarize(rows, categories, '2026-12-01', '2026-12-31')
  it('ignores transfers, invest and divest', () => {
    expect(s.income_cents).toBe(200000)
    expect(s.spending_cents).toBe(50000)
    expect(s.kept_cents).toBe(150000)
  })
  it('sorts categories by cents and shares add up to 1', () => {
    expect(s.by_category.map((c) => c.name)).toEqual(['Groceries', 'Eating out'])
    expect(s.by_category[0]).toMatchObject({ cents: 30000, count: 1 })
    expect(s.by_category.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1)
  })
  it('groups places case-insensitively', () => {
    expect(s.top_places).toEqual([{ name: 'Pingo Doce', cents: 50000, count: 2 }])
  })
  it('only counts rows inside the range', () => {
    expect(summarize(rows, categories, '2026-12-03', '2026-12-03').spending_cents).toBe(20000)
  })
})

describe('summarize with archived categories', () => {
  it('names an archived category', () => {
    const cats = [{ id: 'old', name: 'Old hobby', kind: 'expense', archived: true }]
    const s = summarize([{ type: 'expense', amount_cents: 500, date: '2026-12-02', category_id: 'old', note: 'x' }], cats, '2026-12-01', '2026-12-31')
    expect(s.by_category[0].name).toBe('Old hobby')
  })
})

describe('overviewFrom', () => {
  const ctx = {
    today: '2026-12-10',
    accounts: [
      { id: 'a', name: 'Main card', type: 'debit', archived: false, balance_cents: 100000 },
      { id: 's', name: 'Savings', type: 'savings', archived: false, balance_cents: 50000 },
    ],
    recurring: [
      { id: 'r', name: 'Netflix', type: 'expense', amount_cents: 1299, next_due: '2026-12-12', active: true },
    ],
    budgetStartDay: 1,
  }
  const text = overviewFrom(ctx, [{ amount_cents: 20000, date: '2026-12-05', account_id: 'a' }], [{ type: 'expense', amount_cents: 20000, date: '2026-12-05' }], 31000)
  it('shows balances, budget, usual and upcoming', () => {
    expect(text).toContain('Main card')
    expect(text).toContain('€1.500,00')
    expect(text).toContain('€1.000,00')
    expect(text).toContain('Netflix')
    expect(text).toContain('usual')
  })
  it('says so when there is no usual month', () => {
    expect(overviewFrom(ctx, [], [], null)).toContain('no usual')
  })
})
