import { describe, expect, test, vi } from 'vitest'

vi.mock('../src/lib/profile', () => ({ fetchProfile: async () => null, savePensionFund: async () => {} }))
const { entryForMonth, isPensionDue, pensionSummary, pensionValueOn } = await import('../src/lib/pension')

// Starting point in June (everything put in and every unit held before LynxOS), then monthly updates:
// €100 from you, €50 from the company, and the units bought that month
const entries = [
  { id: 'oct', date: '2026-10-31', value_cents: 1262400, put_in_cents: 10000, company_put_in_cents: 5000, units: '30.4' },
  { id: 'jun', date: '2026-06-30', value_cents: 1180000, put_in_cents: 900000, company_put_in_cents: 250000, units: '2391.2' },
  { id: 'jul', date: '2026-07-31', value_cents: 1214000, put_in_cents: 10000, company_put_in_cents: 5000, units: '30.3' },
  { id: 'aug', date: '2026-08-31', value_cents: 1209500, put_in_cents: 10000, company_put_in_cents: 5000, units: '30.4' },
  { id: 'sep', date: '2026-09-30', value_cents: 1238000, put_in_cents: 10000, company_put_in_cents: 5000, units: '30.1' },
]

describe('pension summary', () => {
  const s = pensionSummary(entries, '2026-11-06')
  test('value, money put in (yours + the company’s) and gain = market growth only', () => {
    expect(s.value).toBe(1262400)
    expect(s.you).toBe(940000)
    expect(s.company).toBe(270000)
    expect(s.putIn).toBe(1210000)
    expect(s.gain).toBe(52400)
    expect(s.rate).toBeCloseTo(52400 / 1210000)
  })
  test('this year leaves out the money added (base = first entry when none before 1 January)', () => {
    // 1.262.400 − 1.180.000 − 60.000 added = 22.400
    expect(s.year.cents).toBe(22400)
    expect(s.year.rate).toBeCloseTo(22400 / 1240000)
  })
  test('this year starts from the last entry of the year before', () => {
    const t = pensionSummary([...entries, { date: '2025-12-31', value_cents: 1000000, put_in_cents: 0, units: '2100' }], '2026-11-06')
    // from 1.000.000: 1.262.400 − 1.000.000 − (1.150.000 + 4 × 15.000) is negative: the June entry counts as money added
    expect(t.year.since).toBe('2025-12-31')
    expect(t.units).toBeCloseTo(4612.4) // 2.100 + 2.391,2 + 4 months
    expect(t.unitsAdded).toBeCloseTo(2512.4)
  })
  test('units held = every entry\'s units added up; price per unit uses them', () => {
    expect(s.perUnit).toBeCloseTo(1262400 / 2512.4)
    expect(s.perUnitChange).toBeCloseTo(1262400 / 2512.4 / (1180000 / 2391.2) - 1)
    expect(s.units).toBeCloseTo(2512.4)
    expect(s.unitsAdded).toBeCloseTo(121.2)
  })
  test('history carries the units held after each entry', () => {
    expect(s.history.map((h) => h.unitsTotal)).toEqual([2512.4, 2482, 2451.9, 2421.5, 2391.2].map((n) => expect.closeTo(n, 6)))
  })
  test('a month with no units bought keeps the total', () => {
    const t = pensionSummary([...entries, { id: 'nov', date: '2026-11-30', value_cents: 1270000, put_in_cents: 0, company_put_in_cents: 0, units: '0' }], '2026-12-06')
    expect(t.units).toBeCloseTo(2512.4)
    expect(t.perUnit).toBeCloseTo(1270000 / 2512.4)
  })
  test('history newest first with each month’s growth (change − money added)', () => {
    expect(s.history.map((h) => h.id)).toEqual(['oct', 'sep', 'aug', 'jul', 'jun'])
    expect(s.history[0].growth).toBe(1262400 - 1238000 - 15000)
    expect(s.history[2].growth).toBe(1209500 - 1214000 - 15000) // a month that lost value
    expect(s.history.at(-1)).toMatchObject({ start: true, growth: null, put_in_cents: 900000, company: 250000 })
    expect(s.history[0]).toMatchObject({ put_in_cents: 10000, company: 5000 })
  })
  test('no entries = no pension', () => expect(pensionSummary([])).toBeNull())
})

describe('entries saved before company money existed', () => {
  test('count as €0 from the company', () => {
    const t = pensionSummary([{ id: 'a', date: '2026-10-31', value_cents: 1000, put_in_cents: 900, units: '1' }], '2026-11-06')
    expect(t).toMatchObject({ you: 900, company: 0, putIn: 900, gain: 100 })
  })
})

describe('monthly update', () => {
  test('due when this month has no entry', () => {
    expect(isPensionDue(entries, '2026-11-01')).toBe(true)
    expect(isPensionDue(entries, '2026-10-15')).toBe(false)
  })
  test('never due without a pension', () => expect(isPensionDue([], '2026-11-01')).toBe(false))
  test('one entry per month: the month’s entry is found to change it', () => {
    expect(entryForMonth(entries, '2026-09-02').id).toBe('sep')
    expect(entryForMonth(entries, '2026-11-02')).toBeNull()
  })
})

describe('pension in net worth', () => {
  test('the latest value on or before the day', () => {
    expect(pensionValueOn(entries, '2026-09-30')).toBe(1238000)
    expect(pensionValueOn(entries, '2026-10-15')).toBe(1238000)
    expect(pensionValueOn(entries, '2026-12-31')).toBe(1262400)
  })
  test('nothing before the first entry', () => expect(pensionValueOn(entries, '2026-05-31')).toBe(0))
})
