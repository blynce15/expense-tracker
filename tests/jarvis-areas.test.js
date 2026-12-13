import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: { today: '2026-12-13', accounts: [] } }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))
const extrasMock = vi.fn(async () => ({ extras: true }))
vi.mock('../api/_jarvis/extras.js', () => ({ loadExtras: (...a) => extrasMock(...a) }))

import { confirmChange } from '../api/_jarvis/confirm.js'
import { AREAS, proposeIn } from '../api/_jarvis/areas/index.js'

// pending_changes only: claim (update status), whyNotPending (select), status updates
function fakeDb(rows) {
  const db = {
    rows,
    from() {
      const st = { op: 'select', values: null, f: [], ret: false }
      const run = () => {
        const hit = rows.filter((r) => st.f.every(([k, c, v]) => (k === 'eq' ? r[c] === v : k === 'gt' ? r[c] > v : true)))
        if (st.op === 'update') {
          hit.forEach((r) => Object.assign(r, st.values))
          return { data: st.ret ? hit : null, error: null }
        }
        return { data: hit, error: null }
      }
      const b = {
        select() { if (st.op !== 'select') st.ret = true; return b },
        update(v) { st.op = 'update'; st.values = v; return b },
        eq(c, v) { st.f.push(['eq', c, v]); return b },
        gt(c, v) { st.f.push(['gt', c, v]); return b },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data[0] ?? null, error: null }) },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
  return db
}

const future = () => new Date(Date.now() + 600000).toISOString()
const pending = (o) => ({ id: 'p1', kind: 'fake', target_id: null, payload: { action: 'edit' }, snapshot: { v: 1 }, preview: 'x', status: 'pending', expires_at: future(), ...o })

let order, area
beforeEach(() => {
  order = []
  extrasMock.mockClear()
  ctxRef.ctx = { today: '2026-12-13', accounts: [] }
  area = {
    kind: 'fake',
    propose: (input) => ({ kind: 'fake', target_id: null, payload: input, snapshot: null, preview: 'p' }),
    current: vi.fn(async () => { order.push('current'); return { v: 1 } }),
    check: vi.fn(() => { order.push('check'); return null }),
    apply: vi.fn(async () => { order.push('apply'); return {} }),
  }
  for (const k of Object.keys(AREAS)) delete AREAS[k]
  AREAS.fake = area
})

describe('proposeIn', () => {
  it('calls the area and reports an unknown kind', () => {
    expect(proposeIn('fake', { a: 1 }, {}, {}).payload).toEqual({ a: 1 })
    expect(proposeIn('nope', {}, {}, {})).toEqual({ error: 'Unknown change area "nope".' })
  })
})

describe('confirmChange with an area', () => {
  it('runs current, check, apply in order with fresh context and never loads extras', async () => {
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: true, text: 'Saved.' })
    expect(order).toEqual(['current', 'check', 'apply'])
    expect(extrasMock).not.toHaveBeenCalled()
    expect(area.check.mock.calls[0][1]).toBeNull()
    expect(area.check.mock.calls[0][0]).toBe(ctxRef.ctx)
    expect(area.apply.mock.calls[0][2]).toEqual({ v: 1 })
    expect(db.rows[0].status).toBe('done')
  })

  it('works when target_id is null (target named in payload)', async () => {
    const db = fakeDb([pending({ target_id: null })])
    expect((await confirmChange(db, 'p1', '2026-12-13')).ok).toBe(true)
  })

  it('cancels when the snapshot no longer matches', async () => {
    area.current = vi.fn(async () => ({ v: 2 }))
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'That changed in the app since; nothing was saved.' })
    expect(area.apply).not.toHaveBeenCalled()
    expect(db.rows[0].status).toBe('cancelled')
  })

  it('uses snapshotOf when the area has one', async () => {
    area.current = vi.fn(async () => ({ v: 1, noise: 'x' }))
    area.snapshotOf = (f) => ({ v: f.v })
    const db = fakeDb([pending({})])
    expect((await confirmChange(db, 'p1', '2026-12-13')).ok).toBe(true)
  })

  it('cancels when the target is gone', async () => {
    area.current = vi.fn(async () => null)
    const db = fakeDb([pending({})])
    expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('That changed in the app since; nothing was saved.')
    expect(area.apply).not.toHaveBeenCalled()
  })

  it('cancels with the area refusal and does not apply', async () => {
    area.check = vi.fn(() => 'Revolut would go below €0.')
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'Revolut would go below €0.' })
    expect(area.apply).not.toHaveBeenCalled()
    expect(db.rows[0].status).toBe('cancelled')
  })

  it('puts the proposal back to pending when apply fails', async () => {
    area.apply = vi.fn(async () => ({ error: 'boom' }))
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: "Couldn't save: boom" })
    expect(db.rows[0].status).toBe('pending')
  })

  it('an apply that answers refuse cancels the proposal with that text', async () => {
    area.apply = vi.fn(async () => ({ refuse: 'That name is taken.' }))
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'That name is taken.' })
    expect(db.rows[0].status).toBe('cancelled')
  })

  it('a create whose row already exists says Saved and applies nothing', async () => {
    area.current = vi.fn(async () => ({ id: 'p1' }))
    const db = fakeDb([pending({ payload: { action: 'create' }, snapshot: null })])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: true, text: 'Saved.' })
    expect(area.check).not.toHaveBeenCalled()
    expect(area.apply).not.toHaveBeenCalled()
    expect(db.rows[0].status).toBe('done')
  })

  it('a new create is checked and applied with fresh null', async () => {
    area.current = vi.fn(async () => null)
    const db = fakeDb([pending({ payload: { action: 'create' }, snapshot: null })])
    expect((await confirmChange(db, 'p1', '2026-12-13')).ok).toBe(true)
    expect(area.apply.mock.calls[0][2]).toBeNull()
  })

  it('a second confirm after success is refused as already saved', async () => {
    const db = fakeDb([pending({})])
    await confirmChange(db, 'p1', '2026-12-13')
    expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('Already saved.')
    expect(area.apply).toHaveBeenCalledTimes(1)
  })

  it('an unknown kind is still cancelled', async () => {
    const db = fakeDb([pending({ kind: 'mystery' })])
    expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('Unknown change "mystery".')
  })

  it('compares snapshots ignoring key order and null vs missing', async () => {
    area.current = vi.fn(async () => ({ b: 2, a: { y: 1, x: 'z' }, list: [{ q: 1, r: null }] }))
    const snap = { a: { x: 'z', y: 1, extra: null }, b: 2, list: [{ r: null, q: 1 }], gone: null }
    const db = fakeDb([pending({ snapshot: snap })])
    expect((await confirmChange(db, 'p1', '2026-12-13')).ok).toBe(true)
    area.current = vi.fn(async () => ({ b: 3, a: { y: 1, x: 'z' } }))
    const db2 = fakeDb([pending({ snapshot: { a: { x: 'z', y: 1 }, b: 2 } })])
    expect((await confirmChange(db2, 'p1', '2026-12-13')).ok).toBe(false)
  })

  it('a create whose current row has another id is not "Saved": check runs', async () => {
    area.current = vi.fn(async () => ({ id: 'other' }))
    area.check = vi.fn(() => 'Already one for that month.')
    const db = fakeDb([pending({ payload: { action: 'create' }, snapshot: null })])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'Already one for that month.' })
    expect(area.apply).not.toHaveBeenCalled()
  })

  it('creates with a snapshot are compared too', async () => {
    area.current = vi.fn(async () => ({ list: [1, 2] }))
    const db = fakeDb([pending({ payload: { action: 'create' }, snapshot: { list: [1] } })])
    expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('That changed in the app since; nothing was saved.')
    expect(area.apply).not.toHaveBeenCalled()
    area.current = vi.fn(async () => ({ list: [1] }))
    const db2 = fakeDb([pending({ payload: { action: 'create' }, snapshot: { list: [1] } })])
    expect((await confirmChange(db2, 'p1', '2026-12-13')).ok).toBe(true)
  })

  it('current throwing puts the proposal back to pending', async () => {
    area.current = vi.fn(async () => { throw new Error('db down') })
    const db = fakeDb([pending({})])
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: "Couldn't save: db down" })
    expect(db.rows[0].status).toBe('pending')
    expect(area.apply).not.toHaveBeenCalled()
  })
})
