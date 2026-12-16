import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: null }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))
vi.mock('../api/_jarvis/extras.js', () => ({ loadExtras: async () => ({}) }))

import { confirmChange } from '../api/_jarvis/confirm.js'
import { AREAS, proposeIn } from '../api/_jarvis/areas/index.js'

const TODAY = '2026-12-13'
const ctx = { today: TODAY, accounts: [], goalsState: { accounts: [], transactions: [], moves: [], goals: [] } }

const E = (id, date, value, you, company, units) => ({ id, date, value_cents: value, put_in_cents: you, company_put_in_cents: company, units, user_id: 'u', created_at: 'x' })
const ENTRIES = [E('e0', '2026-09-30', 500000, 500000, 0, 100), E('e1', '2026-10-31', 520000, 10000, 5000, 102), E('e2', '2026-11-30', 540000, 12000, 6000, 104)]
const FUND = { name: 'Ageas fund', provider: 'Ageas' }
const ANSWERS = { name: 'Bernardo', photo: 'data:image/jpeg;base64,AAA', pension: FUND, getquinUrl: 'https://getqu.in/x', getquinSince: '2026-10-14', defaultAccountId: 'a1' }

const pensionExtras = (entries = ENTRIES, fund = FUND) => ({ pension: { fund, entries } })
const cashExtras = (cash, extra = {}) => ({ cash, rate: null, linked: true, ...extra })

function fakeDb(pc, { entries = [], answers = ANSWERS } = {}) {
  const t = { pension_entries: entries.map((e) => ({ ...e })), user_settings: [{ user_id: 'u', answers: JSON.parse(JSON.stringify(answers)) }] }
  const inserts = []
  const upserts = []
  const db = {
    t, inserts, upserts,
    from(name) {
      const rows = name === 'pending_changes' ? pc : t[name]
      const st = { op: 'select', values: null, f: [], ret: false }
      const run = () => {
        const hit = rows.filter((r) => st.f.every(([c, v]) => r[c] === v))
        if (st.op === 'update') {
          if (name === 'user_settings') upserts.push(st.values) // settings writes (update since migration 026)
          hit.forEach((r) => Object.assign(r, st.values))
          return { data: st.ret || name !== 'pending_changes' ? hit : null, error: null }
        }
        if (st.op === 'upsert') {
          upserts.push(st.values)
          Object.assign(rows[0], st.values)
          return { data: null, error: null }
        }
        if (st.op === 'insert') {
          if (st.values.id && rows.some((r) => r.id === st.values.id)) return { data: null, error: { code: '23505', message: 'duplicate' } }
          if (name === 'pension_entries' && rows.some((r) => r.date.slice(0, 7) === st.values.date.slice(0, 7))) return { data: null, error: { code: '23505', message: 'month' } }
          rows.push({ ...st.values })
          inserts.push([name, st.values])
          return { data: null, error: null }
        }
        return { data: hit, error: null }
      }
      const b = {
        select() { if (st.op !== 'select') st.ret = true; return b },
        update(v) { st.op = 'update'; st.values = v; return b },
        insert(v) { st.op = 'insert'; st.values = v; return b },
        upsert(v) { st.op = 'upsert'; st.values = v; return b },
        eq(c, v) { st.f.push([c, v]); return b },
        not() { return b },
        gt() { return b },
        order() { return b },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }) },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
  return db
}

const toPending = (id, proposal) => ({
  id, kind: proposal.kind, target_id: proposal.target_id, payload: proposal.payload, snapshot: proposal.snapshot,
  preview: proposal.preview, status: 'pending', expires_at: new Date(Date.now() + 600000).toISOString(),
})
const pension = (input, extras = pensionExtras()) => proposeIn('pension', input, ctx, extras)
const cash = (input, list = [], extra) => proposeIn('broker_cash', input, ctx, cashExtras(list, extra))

beforeEach(() => { ctxRef.ctx = ctx })

describe('areas are registered', () => {
  it('pension and broker_cash', () => {
    expect(AREAS.pension.kind).toBe('pension')
    expect(AREAS.broker_cash.kind).toBe('broker_cash')
  })
})

describe('pension add', () => {
  it('starts put-ins from the previous monthly entry and builds the row', () => {
    const p = pension({ action: 'add', value: '5.600', units: '106,5' }, pensionExtras(ENTRIES.filter((e) => e.id !== 'e2').concat(E('e2', '2026-11-30', 540000, 12000, 6000, 104))))
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('pension')
    expect(p.target_id).toBeNull()
    expect(p.snapshot).toBeNull()
    expect(p.payload.row).toEqual({ date: TODAY, value_cents: 560000, put_in_cents: 12000, company_put_in_cents: 6000, units: 106.5 })
    expect(p.preview).toContain('Pension update for Dec 2026')
    expect(p.preview).toContain('Value: €5.600,00')
    expect(p.preview).toContain('Growth this month: +€20,00')
  })

  it('only the first entry so far: put-ins start at 0, explicit amounts (also 0) win', () => {
    const first = pension({ action: 'add', value: 100, units: 1 }, pensionExtras([E('e0', '2026-11-30', 90000, 90000, 0, 1)]))
    expect(first.payload.row).toMatchObject({ put_in_cents: 0, company_put_in_cents: 0 })
    const p = pension({ action: 'add', value: 5600, you_put_in: 0, company_put_in: '25', units: 106 })
    expect(p.payload.row).toMatchObject({ put_in_cents: 0, company_put_in_cents: 2500, units: 106 })
  })

  it('refuses without a fund, for a month that has an entry, bad numbers, future date', () => {
    expect(pension({ action: 'add', value: 100 }, pensionExtras([], null)).error).toBe('Set up the pension in the app first: Investments → Pension.')
    expect(pension({ action: 'add', value: 100, date: '2026-11-05' }).error).toBe('This month already has an update — edit it instead.')
    expect(pension({ action: 'add', value: 0 }).error).toMatch(/Value/)
    expect(pension({ action: 'add', value: 10000000 }).error).toMatch(/Value/)
    expect(pension({ action: 'add', value: 100, you_put_in: -5 }).error).toMatch(/You put in/)
    expect(pension({ action: 'add', value: 100, units: -1 }).error).toMatch(/Units/)
    expect(pension({ action: 'add', value: 100, date: '2027-01-05' }).error).toMatch(/future/)
    expect(pension({ action: 'add', value: 100, date: '2026-02-30' }).error).toMatch(/valid date/)
    expect(pension({ action: 'add', value: 100 }).error).toBe('How many units did you buy since the last update? (0 if none)')
    expect(pension({ action: 'add', value: 100, units: 0 }).payload.row.units).toBe(0) // a month with nothing bought
    expect(pension({ action: 'add', value: 100, units: 1, date: '2026-08-05' }).error).toMatch(/before your first pension entry \(2026-09-30\)/)
    expect(pension({ action: 'edit', month: '2026-09', units: 0 }).error).toMatch(/first entry .* above 0/) // the starting point holds every unit
    expect(pension({ action: 'edit', month: '2026-11', units: 0 }).payload.changes.units).toBe(0)
    expect(pension({ action: 'nope' }).error).toMatch(/add or edit/)
  })

  it('refuses a date outside 2000-2100', () => {
    expect(pension({ action: 'add', value: 100, units: 1, date: '0001-01-05' }).error).toMatch(/valid date/)
    expect(pension({ action: 'add', value: 100, units: 1, date: '1999-12-05' }).error).toMatch(/valid date/)
  })

  it('confirm inserts with the proposal id; a retry says Saved and adds nothing', async () => {
    const p = pension({ action: 'add', value: 5600, units: 106 })
    const pc = toPending('p1', p)
    const db = fakeDb([pc], { entries: ENTRIES })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.pension_entries.at(-1)).toMatchObject({ id: 'p1', date: TODAY, value_cents: 560000 })
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.inserts).toHaveLength(1)
  })

  it('the app saving this month first is a refusal, not "Saved."', async () => {
    const pc = toPending('p1', pension({ action: 'add', value: 5600, units: 105 }))
    const db = fakeDb([pc], { entries: [...ENTRIES, E('mine', '2026-12-02', 550000, 0, 0, 105)] })
    const r = await confirmChange(db, 'p1', TODAY)
    expect(r).toEqual({ ok: false, text: 'This month already has an update — edit it instead.' })
    expect(db.inserts).toHaveLength(0)
    expect(pc.status).toBe('cancelled')
  })

  it('a month taken during apply refuses (cancels) instead of releasing the proposal', async () => {
    const { apply } = await import('../api/_jarvis/areas/pension.js')
    const stub = (mine) => ({
      from: () => ({
        insert: async () => ({ data: null, error: { code: '23505', message: 'month' } }),
        select: () => ({ eq: async () => ({ data: mine, error: null }) }),
      }),
    })
    const p = { id: 'p1', payload: { action: 'add', row: { date: TODAY } } }
    expect(await apply(stub([]), p)).toEqual({ refuse: 'This month already has an update — edit it instead.' })
    expect(await apply(stub([{ id: 'p1' }]), p)).toEqual({})
  })

  it('the fund removed in the app meanwhile is refused', async () => {
    const pc = toPending('p1', pension({ action: 'add', value: 5600, units: 105 }))
    const db = fakeDb([pc], { entries: ENTRIES, answers: { ...ANSWERS, pension: null } })
    expect((await confirmChange(db, 'p1', TODAY)).text).toMatch(/Set up the pension in the app first/)
  })
})

describe('pension edit', () => {
  it('finds the month by YYYY-MM or a date; snapshot = the entry; confirm updates only the changes', async () => {
    const p = pension({ action: 'edit', month: '2026-11-15', value: 5500, company_put_in: 70 })
    expect(p.error).toBeUndefined()
    expect(p.target_id).toBe('e2')
    expect(p.payload).toEqual({ action: 'edit', changes: { value_cents: 550000, company_put_in_cents: 7000 } })
    expect(p.snapshot).toEqual({ id: 'e2', date: '2026-11-30', value_cents: 540000, put_in_cents: 12000, company_put_in_cents: 6000, units: 104 })
    expect(p.preview).toContain('Change pension update for Nov 2026')
    expect(p.preview).toContain('Value: €5.400,00 → €5.500,00')
    const db = fakeDb([toPending('p1', p)], { entries: ENTRIES })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.pension_entries.find((e) => e.id === 'e2')).toMatchObject({ value_cents: 550000, put_in_cents: 12000, company_put_in_cents: 7000, units: 104 })
  })

  it('refuses a missing month, no change, bad month; cancels when the entry changed meanwhile', async () => {
    expect(pension({ action: 'edit', month: '2026-12', value: 1 }).error).toMatch(/no pension update for Dec 2026/)
    expect(pension({ action: 'edit', month: '2026-11', value: 5400 }).error).toMatch(/Nothing to change/)
    expect(pension({ action: 'edit', month: 'nov', value: 5400 }).error).toMatch(/2026-11/)
    const p = pension({ action: 'edit', month: '2026-11', units: 105 })
    const db = fakeDb([toPending('p1', p)], { entries: ENTRIES.map((e) => (e.id === 'e2' ? { ...e, value_cents: 1 } : e)) })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('That changed in the app since; nothing was saved.')
  })
})

describe('broker cash', () => {
  const EUR = { id: 'c1', name: 'Trade Republic', currency: 'EUR', cents: 150000, history: [{ date: '2026-11-01', cents: 100000 }, { date: '2026-12-01', cents: 150000 }] }
  const USD = { id: 'c2', name: null, currency: 'USD', cents: 20000, history: [{ date: '2026-12-01', cents: 20000 }] }

  it('add: entry without id (the proposal id is used), snapshot = the whole list, preview with dollars and euros', () => {
    const p = cash({ action: 'add', currency: 'usd', amount: '1.234,56', name: ' IBKR ' }, [EUR], { rate: 0.9 })
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('broker_cash')
    expect(p.target_id).toBeNull()
    expect(p.snapshot).toEqual([EUR])
    expect(p.payload).toEqual({ action: 'add', entry: { name: 'IBKR', currency: 'USD', cents: 123456, history: [{ date: TODAY, cents: 123456 }] } })
    expect(p.preview).toBe('Add broker cash: IBKR · $1.234,56 (≈ €1.111,10)')
    expect(cash({ action: 'add', currency: 'EUR', amount: 50 }, [], { linked: false }).preview).toBe('Add broker cash: Euros · €50,00\nCash counts toward your investments once getquin is linked.')
    expect(cash({ action: 'add', currency: 'GBP', amount: 5 }).error).toMatch(/EUR or USD/)
    expect(cash({ action: 'add', currency: 'EUR', amount: 0 }).error).toMatch(/Amount/)
  })

  it('add / edit / remove give the right array and keep every other answer identical', async () => {
    const add = cash({ action: 'add', currency: 'EUR', amount: 75, name: 'XTB' }, [EUR, USD])
    let db = fakeDb([toPending('p1', add)], { answers: { ...ANSWERS, brokerCash: [EUR, USD] } })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.user_settings[0].answers).toEqual({ ...ANSWERS, brokerCash: [EUR, USD, { id: 'p1', name: 'XTB', currency: 'EUR', cents: 7500, history: [{ date: TODAY, cents: 7500 }] }] })

    const edit = cash({ action: 'edit', entry: 'trade republic', amount: 1800, name: 'TR' }, [EUR, USD])
    expect(edit.payload.entry).toEqual({ id: 'c1', name: 'TR', currency: 'EUR', cents: 180000, history: [...EUR.history, { date: TODAY, cents: 180000 }] })
    expect(edit.preview).toBe('Change broker cash Trade Republic\nName: Trade Republic → TR\nAmount: €1.500,00 → €1.800,00')
    db = fakeDb([toPending('p2', edit)], { answers: { ...ANSWERS, brokerCash: [EUR, USD] } })
    expect(await confirmChange(db, 'p2', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.user_settings[0].answers).toEqual({ ...ANSWERS, brokerCash: [edit.payload.entry, USD] })

    const rem = cash({ action: 'remove', entry: 'US dollars' }, [EUR, USD])
    expect(rem.payload).toEqual({ action: 'remove', entry_id: 'c2' })
    db = fakeDb([toPending('p3', rem)], { answers: { ...ANSWERS, brokerCash: [EUR, USD] } })
    expect(await confirmChange(db, 'p3', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    const a = db.t.user_settings[0].answers
    expect(a).toEqual({ ...ANSWERS, brokerCash: [EUR] })
    for (const k of ['name', 'photo', 'pension', 'getquinUrl', 'getquinSince', 'defaultAccountId']) expect(a[k]).toEqual(ANSWERS[k])
  })

  it('edit rules: same-currency history is kept, a currency change needs an amount, nothing to change', () => {
    expect(cash({ action: 'edit', entry: 'c1', currency: 'USD' }, [EUR]).error).toMatch(/needs the amount in USD/)
    const p = cash({ action: 'edit', entry: 'c1', currency: 'USD', amount: 100 }, [EUR])
    expect(p.payload.entry.history).toEqual([{ date: TODAY, cents: 10000 }])
    expect(cash({ action: 'edit', entry: 'c1', amount: 1500 }, [EUR]).error).toMatch(/Nothing to change/)
    expect(cash({ action: 'edit', entry: 'zzz', amount: 5 }, [EUR]).error).toMatch(/No cash entry matches/)
  })

  it('brokerCash changed since the proposal: refused, nothing written', async () => {
    const p = cash({ action: 'remove', entry: 'c1' }, [EUR, USD])
    const pc = toPending('p1', p)
    const db = fakeDb([pc], { answers: { ...ANSWERS, brokerCash: [EUR, { ...USD, cents: 99 }] } })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: false, text: 'That changed in the app since; nothing was saved.' })
    expect(db.upserts).toHaveLength(0)
    expect(pc.status).toBe('cancelled')
  })

  it('a retried add says Saved and leaves the array alone; other answers changing is fine', async () => {
    const add = cash({ action: 'add', currency: 'EUR', amount: 75 }, [EUR])
    const pc = toPending('p1', add)
    const db = fakeDb([pc], { answers: { ...ANSWERS, brokerCash: [EUR] } })
    await confirmChange(db, 'p1', TODAY)
    const after = JSON.parse(JSON.stringify(db.t.user_settings[0].answers))
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.user_settings[0].answers).toEqual(after)
    expect(db.upserts).toHaveLength(1)

    // the owner renamed themselves in the app meanwhile: the confirm keeps the new name
    const add2 = cash({ action: 'add', currency: 'EUR', amount: 10 }, [EUR])
    const db2 = fakeDb([toPending('p2', add2)], { answers: { ...ANSWERS, name: 'New name', brokerCash: [EUR] } })
    expect((await confirmChange(db2, 'p2', TODAY)).ok).toBe(true)
    expect(db2.t.user_settings[0].answers.name).toBe('New name')
  })

  it('apply re-reads right before writing: a new name is kept, a changed brokerCash is refused', async () => {
    const change = (db, mutate) => {
      const from = db.from.bind(db)
      let reads = 0
      db.from = (n) => {
        const b = from(n)
        if (n === 'user_settings') {
          const ms = b.maybeSingle
          b.maybeSingle = () => { if (++reads === 2) mutate(db.t.user_settings[0].answers); return ms() }
        }
        return b
      }
      return db
    }
    const add = cash({ action: 'add', currency: 'EUR', amount: 75 }, [EUR])
    const db = change(fakeDb([toPending('p1', add)], { answers: { ...ANSWERS, brokerCash: [EUR] } }), (a) => { a.name = 'Renamed' })
    expect((await confirmChange(db, 'p1', TODAY)).ok).toBe(true)
    expect(db.t.user_settings[0].answers.name).toBe('Renamed')
    expect(db.t.user_settings[0].answers.brokerCash).toHaveLength(2)

    const pc = toPending('p2', add)
    const db2 = change(fakeDb([pc], { answers: { ...ANSWERS, brokerCash: [EUR] } }), (a) => { a.brokerCash = [] })
    const r = await confirmChange(db2, 'p2', TODAY)
    expect(r.ok).toBe(false)
    expect(db2.upserts).toHaveLength(0)
    expect(db2.t.user_settings[0].answers.brokerCash).toEqual([])
  })

  it('two unnamed entries of one currency can be told apart by the short id', () => {
    const a = { ...EUR, id: 'aaaaaaaa-1', name: null }
    const b = { ...EUR, id: 'bbbbbbbb-2', name: null }
    const r = cash({ action: 'remove', entry: 'Euros' }, [a, b])
    expect(r.error).toMatch(/More than one/)
    expect(r.choices).toEqual(['Euros (aaaaaaaa)', 'Euros (bbbbbbbb)'])
    expect(cash({ action: 'remove', entry: 'bbbbbbbb-2' }, [a, b]).payload.entry_id).toBe('bbbbbbbb-2')
  })
})
