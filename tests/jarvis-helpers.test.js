import { describe, it, expect } from 'vitest'
import { lisbonToday } from '../api/_jarvis/today.js'
import { normalize, resolve, toCents } from '../api/_jarvis/match.js'
import { dayText, previewText } from '../api/_jarvis/preview.js'

describe('lisbonToday', () => {
  it('uses the Lisbon date, not UTC', () => {
    expect(lisbonToday(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-02')
    expect(lisbonToday(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31')
  })
})

describe('toCents', () => {
  it('reads amounts like the number pad', () => {
    expect(toCents('12,50')).toEqual({ cents: 1250 })
    expect(toCents('€1.234,56')).toEqual({ cents: 123456 })
    expect(toCents('2.100')).toEqual({ cents: 210000 })
    expect(toCents(12.5)).toEqual({ cents: 1250 })
  })
  it('refuses instead of rounding', () => {
    for (const bad of ['12,505', '-5', 0, null, '0', 'abc', '99999999,99']) {
      expect(toCents(bad).error).toMatch(/between €0,01 and €9\.999\.999,99/)
    }
  })
})

describe('toCents with real numbers', () => {
  it('treats the dot as a decimal point', () => {
    expect(toCents(12.505).error).toBeTruthy()
    expect(toCents(1.234).error).toBeTruthy()
    expect(toCents(0.1 + 0.2)).toEqual({ cents: 30 })
    expect(toCents(1e3)).toEqual({ cents: 100000 })
    expect(toCents(NaN).error).toBeTruthy()
    expect(toCents(Infinity).error).toBeTruthy()
    expect(toCents(-5).error).toBeTruthy()
  })
})

describe('normalize / resolve', () => {
  const cards = [{ id: 'a', name: 'Main card' }, { id: 'b', name: 'Revolut card' }]
  it('normalizes', () => expect(normalize('  Café ')).toBe('cafe'))
  it('lists choices when ambiguous', () => {
    const r = resolve(cards, 'card', 'account')
    expect(r.error).toContain('More than one account matches "card"')
    expect(r.choices).toEqual(['Main card', 'Revolut card'])
  })
  it('matches unique partial, exact, id and accents', () => {
    expect(resolve(cards, 'revolut', 'account').item.id).toBe('b')
    expect(resolve(cards, 'a', 'account').item.id).toBe('a')
    expect(resolve([{ id: 'x', name: 'cafe' }], 'Café', 'category').item.id).toBe('x')
  })
  it('exact name beats partial', () => {
    const l = [{ id: '1', name: 'Card' }, { id: '2', name: 'Main card' }]
    expect(resolve(l, 'card', 'account').item.id).toBe('1')
  })
  it('lists everything when nothing matches', () => {
    const r = resolve(cards, 'zzz', 'account')
    expect(r.error).toContain('Main card')
    expect(r.error).toContain('Revolut card')
    expect(r.choices).toEqual(['Main card', 'Revolut card'])
  })
})

describe('dayText', () => {
  it('words', () => {
    expect(dayText('2026-12-13', '2026-12-13')).toBe('today (13 Dec)')
    expect(dayText('2026-12-12', '2026-12-13')).toBe('yesterday (12 Dec)')
    expect(dayText('2026-12-10', '2026-12-13')).toBe('10 Dec')
    expect(dayText('2025-12-12', '2026-12-13')).toBe('12 Dec 2025')
    expect(dayText('2026-03-01', '2026-03-02')).toBe('yesterday (1 Mar)')
  })
})

describe('previewText', () => {
  const t = { type: 'expense', amount_cents: 1200, note: 'Pingo Doce', date: '2026-12-13' }
  const names = { account: 'Revolut', toAccount: null, category: 'Groceries' }
  const balanceLines = [{ name: 'Revolut', before_cents: 34000, after_cents: 32800 }]
  it('matches the spec example', () => {
    expect(previewText({ verb: 'Add', t, names, balanceLines, today: '2026-12-13' })).toBe(
      'Add expense €12,00 · Pingo Doce · Groceries · Revolut · today (13 Dec)\nRevolut: €340,00 → €328,00',
    )
  })
  it('transfer, invest, goal, empty parts', () => {
    const tr = { type: 'transfer', amount_cents: 5000, note: '', date: '2026-12-13' }
    expect(previewText({ verb: 'Add', t: tr, names: { account: 'Main', toAccount: 'Savings' }, balanceLines: [], goalName: 'Trip', today: '2026-12-13' }))
      .toBe('Add transfer €50,00 · to Savings · Main · today (13 Dec)\nGoal: Trip')
    const inv = { type: 'divest', amount_cents: 100, note: null, date: '2026-12-12' }
    expect(previewText({ verb: 'Add', t: inv, names: { account: 'Main' }, balanceLines: [], today: '2026-12-13' }))
      .toBe('Add take-out €1,00 · Investing · Main · yesterday (12 Dec)')
  })
  it('Change shows what differs', () => {
    const old = { t: { ...t, amount_cents: 1000, note: 'Pingo Doce' }, names }
    const out = previewText({ verb: 'Change', t, names, balanceLines, was: old, today: '2026-12-13' })
    expect(out.split('\n')).toEqual([
      'Change expense €12,00 · Pingo Doce · Groceries · Revolut · today (13 Dec)',
      'Was: €10,00',
      'Revolut: €340,00 → €328,00',
    ])
  })
})
