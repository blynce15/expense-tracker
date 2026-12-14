import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAnalytics, formatCents, holdings, incomeSources, netWorthOf } from '../src/lib/rules/index.js'

vi.mock('../api/_jarvis/getquin.js', () => ({ fetchPortfolio: vi.fn() }))
vi.mock('../api/_jarvis/rate.js', () => ({ usdRate: vi.fn(async () => null) }))

import { fetchPortfolio } from '../api/_jarvis/getquin.js'
import { loadExtras } from '../api/_jarvis/extras.js'
import { getAnalytics, getBrokerCash, getGoal, getNetWorth, getPension, getPortfolio } from '../api/_jarvis/read-more.js'

// Today is 13 December 2026
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 13, 12, 0))
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

const accounts = [
  { id: 'main', name: 'Main card', type: 'debit', archived: false, starting_balance_cents: 0, balance_cents: 100000 },
  { id: 'sav', name: 'Savings', type: 'savings', archived: false, starting_balance_cents: 30000, balance_cents: 50000 },
]
const tx = (date, type, amount_cents, extra = {}) => ({ id: `${date}${type}${amount_cents}`, date, type, amount_cents, account_id: 'main', to_account_id: null, category_id: null, note: null, goal_id: null, created_at: `${date}T10:00:00Z`, ...extra })
const rows = [
  tx('2026-11-01', 'income', 200000, { category_id: 'sal', note: 'Salary' }),
  tx('2026-12-01', 'income', 100000, { category_id: 'sal', note: 'Salary' }),
  tx('2026-12-02', 'expense', 30000, { category_id: 'groc', note: 'Pingo Doce' }),
  tx('2026-11-05', 'expense', 20000, { category_id: 'groc', note: 'Pingo Doce' }),
  tx('2026-12-03', 'transfer', 20000, { to_account_id: 'sav', goal_id: 'g1' }),
]
const goals = [{ id: 'g1', name: 'Trip', icon: '✈️', target_cents: 100000, deadline: '2027-06-30' }]
const ctx = {
  today: '2026-12-13',
  accounts,
  categories: [{ id: 'groc', name: 'Groceries', kind: 'expense' }, { id: 'sal', name: 'Salary', kind: 'income' }],
  allCategories: [{ id: 'groc', name: 'Groceries', kind: 'expense' }, { id: 'sal', name: 'Salary', kind: 'income' }],
  goalsState: { accounts, transactions: rows.filter((t) => t.type === 'transfer'), moves: [], goals },
  recurring: [{ id: 'r1', name: 'Netflix', type: 'expense', amount_cents: 1299, frequency: 'monthly', next_due: '2026-12-20', active: true }],
}

// A stand-in for the supabase-js chain: filters by gte / in / eq, ignores order and range.
function fakeDb(tables) {
  return {
    from(table) {
      let list = tables[table] ?? []
      const b = {
        select: () => b,
        order: () => b,
        range: () => b,
        gte: (c, v) => ((list = list.filter((r) => r[c] >= v)), b),
        in: (c, vs) => ((list = list.filter((r) => vs.includes(r[c]))), b),
        eq: (c, v) => ((list = list.filter((r) => r[c] === v)), b),
        maybeSingle: () => Promise.resolve({ data: Array.isArray(tables[table]) ? tables[table][0] ?? null : tables[table] ?? null, error: null }),
        then: (res, rej) => Promise.resolve({ data: list, error: null }).then(res, rej),
      }
      return b
    },
  }
}
const dbWith = (extra = {}) => fakeDb({ transactions: rows, user_settings: [{ answers: {} }], pension_entries: [], ...extra })

const noPortfolio = (note) => ({ answers: {}, pension: { fund: null, entries: [] }, cash: [], rate: null, portfolio: null, since: null, linked: false, portfolioNote: note })

describe('getNetWorth', () => {
  it('total equals netWorthOf today and lists the four parts', async () => {
    const pension = [{ id: 'p1', date: '2026-11-30', value_cents: 40000, put_in_cents: 40000, company_put_in_cents: 0, units: 10 }]
    const extras = { ...noPortfolio(null), pension: { fund: { name: 'Fund' }, entries: pension } }
    const text = await getNetWorth(dbWith(), ctx, { extras })
    const a = buildAnalytics({ kind: 'month', key: '2026-12' }, accounts, ctx.recurring, rows)
    const w = netWorthOf(a, {}, pension)
    const total = w.parts.accounts + w.parts.savings + w.parts.investments + w.parts.pension
    expect(text).toContain(`NET WORTH TODAY: ${formatCents(total)}`)
    for (const part of ['Accounts', 'Savings', 'Investments', 'Pension']) expect(text).toContain(`- ${part}`)
    expect(text).toContain('LAST 12 MONTHS')
  })

  it('still answers when getquin could not be reached, and says so', async () => {
    const note = "investments not included: getquin couldn't be reached"
    const text = await getNetWorth(dbWith(), ctx, { extras: { ...noPortfolio(note), linked: true } })
    expect(text).toContain('Accounts')
    expect(text).toContain('Savings')
    expect(text).toContain('Pension')
    expect(text).toContain(note)
  })

  it('loads extras itself and survives a rejecting getquin fetch', async () => {
    fetchPortfolio.mockRejectedValue(new Error('down'))
    const db = dbWith({ user_settings: [{ answers: { getquinUrl: 'https://getqu.in/x' } }] })
    const text = await getNetWorth(db, ctx)
    expect(text).toContain("getquin couldn't be reached")
    expect(text).toContain('NET WORTH TODAY')
  })

  it('all time lists every month from the first transaction', async () => {
    const text = await getNetWorth(dbWith(), ctx, { range: 'all', extras: noPortfolio("getquin isn't linked") })
    expect(text).toContain('EVERY MONTH')
    expect(text).toContain("getquin isn't linked")
  })

  describe("the app's rule for the percentage", () => {
    const one = (start, income) => {
      const acc = [{ id: 'main', name: 'Main card', type: 'debit', archived: false, starting_balance_cents: start, balance_cents: start + income }]
      const c = { ...ctx, accounts: acc, goalsState: { accounts: acc, transactions: [], moves: [], goals: [] } }
      const r = income ? [tx('2026-12-02', 'income', income, { category_id: 'sal' })] : []
      return getNetWorth(fakeDb({ transactions: r, user_settings: [{ answers: {} }], pension_entries: [] }), c, { extras: noPortfolio(null) })
    }
    const changeLine = (t) => t.split('\n').find((l) => l.startsWith('CHANGE since'))

    it('shows a % from a small start above €0 (not only from €100)', async () => {
      expect(changeLine(await one(5000, 0))).toMatch(/\(/)
    })
    it('shows no % when it started at €0', async () => {
      expect(changeLine(await one(0, 100000))).not.toMatch(/\(/)
    })
    it('shows no % when the change is 200% or more of the start', async () => {
      expect(changeLine(await one(10000, 90000))).not.toMatch(/\(/)
    })
    it('shows a % for a change under 200%', async () => {
      expect(changeLine(await one(10000, 10000))).toMatch(/\(/)
    })
  })

  it('a getquin that never answers is given up on after 15 seconds; the rest still answers', async () => {
    fetchPortfolio.mockReturnValue(new Promise(() => {}))
    const db = dbWith({ user_settings: [{ answers: { getquinUrl: 'https://getqu.in/x' } }] })
    const pending = getNetWorth(db, ctx)
    await vi.advanceTimersByTimeAsync(15001)
    const text = await pending
    expect(text).toContain('NET WORTH TODAY')
    expect(text).toContain("getquin couldn't be reached")
  })

  it('refuses a bad range', async () => {
    expect(await getNetWorth(dbWith(), ctx, { range: '5y' })).toHaveProperty('error')
  })
})

describe('getAnalytics periods', () => {
  it('a period outside 2000-2100 is a plain error, not a crash', async () => {
    for (const period of ['0000', '1999', '2101', '0001-05', '9999']) {
      const r = await getAnalytics(dbWith(), ctx, { topic: 'overview', period })
      expect(r).toHaveProperty('error')
      expect(r.error).toMatch(/2000 and 2100/)
    }
  })
})

describe('getPortfolio', () => {
  const portfolio = {
    value_cents: 100000,
    invested_cents: 80000,
    dividends_cents: 1500,
    realized_cents: 500,
    positions: [
      { name: 'ETF A', ticker: 'ETFA', kind: 'etf', value_cents: 70000, gain_cents: 10000, gain_rate: 0.16, day_cents: 700, day_rate: 0.01 },
      { name: 'Stock B', ticker: 'B', kind: 'stock', value_cents: 30000, gain_cents: 10000, gain_rate: 0.5, day_cents: -300, day_rate: -0.01 },
    ],
    days: [{ date: '2026-06-01', cents: 50000 }],
    updated_at: '2026-12-13T09:00:00Z',
    series: {},
  }
  it('shows value with cash, gain, positions, allocation and put in', async () => {
    const extras = { ...noPortfolio(null), portfolio, linked: true, since: '2026-12-01', cash: [{ id: 'c', currency: 'EUR', cents: 10000, history: [] }] }
    const text = await getPortfolio(dbWith({ transactions: [...rows, tx('2026-12-05', 'invest', 25000)] }), ctx, { extras })
    expect(text).toContain('PORTFOLIO VALUE: €1.100,00')
    expect(text).toContain('Gain on positions: +€200,00 (+25%)')
    expect(text).toContain('ETF A')
    expect(text).toContain('Stock B')
    expect(text).toContain('ALLOCATION')
    expect(text).toContain('Cash')
    expect(text).toContain('PUT IN THIS MONTH: €250,00')
  })
  it('says why there is no portfolio', async () => {
    expect(await getPortfolio(dbWith(), ctx, { extras: noPortfolio("getquin isn't linked") })).toContain("getquin isn't linked")
  })
})

describe('getBrokerCash', () => {
  it('lists dollar cash but leaves it out of the total when there is no rate', async () => {
    const cash = [
      { id: 'c1', currency: 'EUR', cents: 10000, history: [{ date: '2026-12-13', cents: 10000 }] },
      { id: 'c2', name: 'IBKR', currency: 'USD', cents: 50000, history: [] },
    ]
    const text = await getBrokerCash(dbWith(), ctx, { extras: { ...noPortfolio(null), cash, rate: null, linked: true } })
    expect(text).toContain('$500,00')
    expect(text).toContain('Euros: €100,00')
    expect(text).toContain('Total in euros: €100,00')
    expect(text).toContain('left out of the total')
  })
  it('converts dollars when a rate exists', async () => {
    const cash = [{ id: 'c2', currency: 'USD', cents: 50000, history: [] }]
    const text = await getBrokerCash(dbWith(), ctx, { extras: { ...noPortfolio(null), cash, rate: 0.9, linked: true } })
    expect(text).toContain('≈ €450,00')
    expect(text).toContain('Total in euros: €450,00')
  })
})

describe('getPension', () => {
  it('points to the app when there is no fund', async () => {
    expect(await getPension(dbWith(), ctx, { extras: noPortfolio(null) })).toBe('No pension set up — set it up in Investments → Pension.')
  })
  it('shows the latest value and says the update is due when this month has no entry', async () => {
    const entries = [
      { id: 'e1', date: '2026-10-31', value_cents: 100000, put_in_cents: 100000, company_put_in_cents: 0, units: 10 },
      { id: 'e2', date: '2026-11-30', value_cents: 112000, put_in_cents: 5000, company_put_in_cents: 5000, units: 10.5 },
    ]
    const extras = { ...noPortfolio(null), pension: { fund: { name: 'PPR', provider: 'Ageas' }, entries } }
    const text = await getPension(dbWith(), ctx, { extras })
    expect(text).toContain('PPR (Ageas)')
    expect(text).toContain('Latest value: €1.120,00')
    expect(text).toContain("update is due")
    expect(text.indexOf('[e2]')).toBeLessThan(text.indexOf('[e1]'))
    const done = await getPension(dbWith(), ctx, { extras: { ...extras, pension: { ...extras.pension, entries: [...entries, { id: 'e3', date: '2026-12-02', value_cents: 113000, put_in_cents: 0, company_put_in_cents: 0, units: 10.5 }] } } })
    expect(done).toContain('update is done')
  })
})

describe('getGoal', () => {
  it('General savings money equals holdings', () => {
    const text = getGoal(ctx, 'General savings')
    const general = holdings(accounts, ctx.goalsState.transactions, []).get(null)
    expect(text).toContain(`Money: €${(general / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })}`)
    expect(text).toContain('built in')
  })
  it('finds a goal by name with target, pace and history', () => {
    const text = getGoal(ctx, 'trip')
    expect(text).toContain('Trip [g1]')
    expect(text).toContain('Money: €200,00')
    expect(text).toContain('20% there')
    expect(text).toContain('a month to reach it by')
    expect(text).toContain('From Main card')
  })
  it('returns an error for an unknown goal', () => {
    expect(getGoal(ctx, 'Boat')).toHaveProperty('error')
  })
})

describe('getAnalytics', () => {
  it('spending total equals buildAnalytics', async () => {
    const a = buildAnalytics({ kind: 'month', key: '2026-12' }, accounts, ctx.recurring, rows)
    const text = await getAnalytics(dbWith(), ctx, { topic: 'spending' })
    expect(a.totals.spent).toBe(30000)
    expect(text).toContain('Spent: €300,00')
    expect(text).toContain('Groceries')
    expect(text).toContain('Pingo Doce')
  })
  it('works for a year and every topic', async () => {
    for (const topic of ['overview', 'spending', 'categories', 'saving', 'income', 'recurring', 'trends']) {
      const text = await getAnalytics(dbWith(), ctx, { topic, period: topic === 'trends' ? '2026' : '2026-12' })
      expect(typeof text).toBe('string')
      expect(text.length).toBeGreaterThan(20)
    }
  })
  it('refuses a bad period or topic', async () => {
    expect(await getAnalytics(dbWith(), ctx, { topic: 'spending', period: '13-2026' })).toHaveProperty('error')
    expect(await getAnalytics(dbWith(), ctx, { topic: 'nope' })).toHaveProperty('error')
  })
})

describe('loadExtras', () => {
  it('reads answers and reports getquin states', async () => {
    const db = dbWith({ user_settings: [{ answers: { brokerCash: [{ id: 'c' }], getquinSince: '2026-01-01' } }] })
    const x = await loadExtras(db, ctx)
    expect(x.cash).toHaveLength(1)
    expect(x.since).toBe('2026-01-01')
    expect(x.portfolioNote).toBe("getquin isn't linked")
  })
})

describe('topics match the app', () => {
  const more = [
    tx('2026-10-10', 'expense', 10000, { category_id: 'groc', note: 'Lidl' }),
    tx('2026-09-10', 'expense', 10000, { category_id: 'groc', note: 'Lidl' }),
    tx('2025-12-05', 'expense', 50000, { category_id: 'groc', note: 'Lidl' }),
    tx('2025-12-06', 'income', 400000, { category_id: 'sal', note: 'Salary' }),
    tx('2026-11-20', 'expense', 1299, { category_id: 'groc', note: 'Netflix' }),
    tx('2026-12-05', 'expense', 1499, { category_id: 'groc', note: 'Netflix' }),
  ]
  const all = [...rows, ...more]
  const recurringList = [
    { id: 'r1', name: 'Netflix', type: 'expense', amount_cents: 1499, frequency: 'monthly', next_due: '2027-01-05', active: true, created_at: '2026-12-01T10:00:00Z' },
    { id: 'r2', name: 'Spotify', type: 'expense', amount_cents: 999, frequency: 'monthly', next_due: '2027-01-05', active: false, created_at: '2025-01-01T10:00:00Z' },
    { id: 'r3', name: 'Salary', type: 'income', amount_cents: 100000, frequency: 'monthly', next_due: '2027-01-01', active: true, created_at: '2026-12-02T10:00:00Z' },
  ]
  const c2 = { ...ctx, recurring: recurringList }
  const db = () => dbWith({ transactions: all })
  const month = { kind: 'month', key: '2026-12' }
  // Worked out after the outer beforeEach fixed today at 13 December (not when the file loads)
  let a
  beforeEach(() => {
    a = buildAnalytics(month, accounts, recurringList, all)
  })

  it('categories: vs usual for the fixture', async () => {
    const text = await getAnalytics(db(), c2, { topic: 'categories' })
    // usual month = average of the full active months (Oct, Nov, Sep) scaled to the days passed
    const share = a.days.passed / a.days.total
    const months = a.activeMonths.filter((k) => k !== '2026-12')
    const usual = Math.round((months.reduce((s, k) => s + (a.catBy.get(`${k}|groc`) ?? 0), 0) / months.length) * share)
    const c = a.categories.find((x) => x.id === 'groc')
    expect(text).toContain(`Groceries: ${formatCents(c.cents)}`)
    expect(text).toContain(`vs usual ${formatCents(usual)}`)
  })

  it('saving: kept equals the analytics numbers', async () => {
    const text = await getAnalytics(db(), c2, { topic: 'saving' })
    expect(a.saving.kept).not.toBe(0)
    expect(text).toContain(`Kept: ${formatCents(a.saving.kept)}`)
    expect(text).toContain(`Saved (into savings accounts): ${formatCents(a.totals.saved)}`)
    expect(text).toContain(`- Trip: +${formatCents(a.flowByGoal.get('g1'))}`)
  })

  it('income: regular and extra equal incomeSources', async () => {
    const text = await getAnalytics(db(), c2, { topic: 'income' })
    const src = incomeSources(a)
    expect(src.regular).toBeGreaterThan(0)
    expect(text).toContain(`Regular (named like a recurring income): ${formatCents(src.regular)} · Extra: ${formatCents(src.extra)}`)
  })

  it('recurring: monthly cost, an added payment, a price rise, paused, and no income', async () => {
    const text = await getAnalytics(db(), c2, { topic: 'recurring' })
    expect(text).toContain(`Recurring payments cost: ${formatCents(1499)} a month`)
    const changed = text.slice(text.indexOf('WHAT CHANGED'))
    expect(changed).toContain('Added: Netflix')
    expect(changed).toContain(`Price up: Netflix ${formatCents(1299)} → ${formatCents(1499)}`)
    expect(changed).toContain('Paused: Spotify')
    expect(changed).not.toContain('Salary')
  })

  it('trends, year view: last year by now', async () => {
    const y = buildAnalytics({ kind: 'year', key: '2026' }, accounts, recurringList, all)
    const share = y.days.passed / y.days.total
    const text = await getAnalytics(db(), c2, { topic: 'trends', period: '2026' })
    expect(text).toContain('VS 2025 (up to the same day)')
    expect(text).toContain(`Income: ${formatCents(y.totals.income)} vs ${formatCents(Math.round(y.previous.income * share))}`)
    expect(text).toContain(`Spending: ${formatCents(y.totals.spent)} vs ${formatCents(y.compare.spent)}`)
    expect(text).not.toContain('whole year')
  })
})
