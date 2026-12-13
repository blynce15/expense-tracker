import { describe, expect, test } from 'vitest'
import { lisbonISO, pensionText, planReminders, reminderText } from '../api/remind.js'

// Phone reminders: plain text, one sentence (owner chose "One sentence", 2026-12-13)
describe('reminder text', () => {
  const netflix = { id: 'n', name: 'Netflix', amount_cents: 1299, account_id: 'main' }
  const spotify = { id: 's', name: 'Spotify', amount_cents: 1099, account_id: 'main' }
  const uber = { id: 'u', name: 'Uber', amount_cents: 1850, account_id: null }
  const cardName = (id) => (id === 'main' ? 'Main card' : null)

  test('one payment: when as the title, then name, amount and card', () => {
    expect(reminderText('due_tomorrow', [netflix], cardName)).toEqual({ title: 'Payment tomorrow', body: 'Netflix, €12,99, from Main card.' })
    expect(reminderText('due_today', [netflix], cardName)).toEqual({ title: 'Payment today', body: 'Netflix, €12,99, from Main card.' })
  })

  test('no card: just name and amount; round amounts lose ",00"; no doubled full stop', () => {
    expect(reminderText('due_tomorrow', [uber], cardName)).toEqual({ title: 'Payment tomorrow', body: 'Uber, €18,50.' })
    expect(reminderText('due_tomorrow', [{ name: 'Rent', amount_cents: 85000 }])).toEqual({ title: 'Payment tomorrow', body: 'Rent, €850.' })
  })

  test('several: count in the title, names and total in one sentence', () => {
    expect(reminderText('due_tomorrow', [netflix, spotify, uber], cardName)).toEqual({ title: '3 payments tomorrow', body: 'Netflix, Spotify and Uber, €42,48 in total.' })
    expect(reminderText('due_today', [netflix, spotify], cardName)).toEqual({ title: '2 payments today', body: 'Netflix and Spotify, €23,98 in total.' })
  })

  test('income goes into a card', () => {
    expect(reminderText('income_tomorrow', [{ name: 'Salary', amount_cents: 210000, account_id: 'main' }], cardName)).toEqual({
      title: 'Income tomorrow',
      body: 'Salary, €2.100, into Main card.',
    })
    expect(reminderText('income_tomorrow', [{ name: 'Salary', amount_cents: 210000 }, { name: 'Rent received', amount_cents: 50050 }])).toEqual({
      title: '2 incomes tomorrow',
      body: 'Salary and Rent received, €2.600,50 in total.',
    })
  })

  test('no emojis anywhere', () => {
    const t = reminderText('due_tomorrow', [{ name: 'Netflix', icon: '🎬', amount_cents: 1299 }])
    expect(t.title + t.body).not.toMatch(/\p{Extended_Pictographic}/u)
    expect(pensionText('2026-10-31')).toEqual({ title: 'Pension update', body: "Add this month's numbers. Last updated 31 Oct." })
  })
})

describe('which reminders go out', () => {
  const today = '2026-12-16'
  const tomorrow = '2026-12-17'
  const pay = (id, next_due, extra = {}) => ({ id, user_id: 'me', name: id, amount_cents: 1000, type: 'expense', next_due, account_id: null, ...extra })

  test('tomorrow and today are separate notes; income only the day before', () => {
    const notes = planReminders({
      payments: [pay('Claude', tomorrow), pay('Gym', today), pay('Salary', tomorrow, { type: 'income' }), pay('Bonus', today, { type: 'income' })],
      today,
      tomorrow,
    })
    expect(notes.map((n) => [n.kind, n.forDate, n.items.map((i) => i.id)])).toEqual([
      ['due_today', today, ['Gym']],
      ['due_tomorrow', tomorrow, ['Claude']],
      ['income_tomorrow', tomorrow, ['Salary']],
    ])
  })

  test('the afternoon run sends only what the morning run did not', () => {
    const sentKeys = new Set([`me|due_tomorrow|Claude|${tomorrow}`])
    const notes = planReminders({ payments: [pay('Claude', tomorrow), pay('Spotify', tomorrow)], sentKeys, today, tomorrow })
    expect(notes).toHaveLength(1)
    expect(notes[0].items).toEqual([{ id: 'Spotify' }])
    expect(notes[0].title).toBe('Payment tomorrow')
    expect(planReminders({ payments: [pay('Claude', tomorrow)], sentKeys, today, tomorrow })).toEqual([])
  })

  test('several of one kind become one note, biggest first', () => {
    const notes = planReminders({ payments: [pay('A', tomorrow, { amount_cents: 500 }), pay('B', tomorrow, { amount_cents: 900 })], today, tomorrow })
    expect(notes).toHaveLength(1)
    expect(notes[0].body).toBe('B and A, €14 in total.')
  })

  test('pension: only on the 1st, only without an entry this month, only once', () => {
    const latest = new Map([['me', '2026-11-30']])
    const first = { payments: [], pensionLatest: latest, today: '2026-12-01', tomorrow: '2026-12-02' }
    expect(planReminders(first).map((n) => [n.kind, n.body])).toEqual([['pension', "Add this month's numbers. Last updated 30 Nov."]])
    expect(planReminders({ ...first, sentKeys: new Set(['me|pension||2026-12-01']) })).toEqual([])
    expect(planReminders({ ...first, pensionLatest: new Map([['me', '2026-12-01']]) })).toEqual([])
    expect(planReminders({ ...first, today: '2026-12-02', tomorrow: '2026-12-03' })).toEqual([])
  })

  test('Lisbon dates', () => {
    expect(lisbonISO(0, new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31')
    expect(lisbonISO(1, new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01')
    expect(lisbonISO(0, new Date('2026-07-31T23:30:00Z'))).toBe('2026-08-01') // summer time: already the 1st in Lisbon
  })
})
