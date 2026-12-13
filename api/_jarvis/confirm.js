import { balanceChanges, nextDueAfter, formatCents } from '../../src/lib/rules/index.js'
import { loadContext } from './db.js'
import { checkChange, payRowFor } from './propose.js'
import { loadExtras } from './extras.js'
import { AREAS } from './areas/index.js'

const FIELDS = ['type', 'amount_cents', 'date', 'account_id', 'to_account_id', 'category_id', 'note', 'goal_id']
const DAY_MS = 24 * 60 * 60 * 1000

const changedTx = 'That transaction changed in the app since; nothing was saved.'
const changedArea = 'That changed in the app since; nothing was saved.'
const changedRec = 'That recurring entry changed since; nothing was saved.'

// Deep equality that ignores key order (jsonb reorders keys) and treats null and missing as equal.
function sameValue(a, b) {
  if (a == null || b == null) return (a ?? null) === (b ?? null)
  if (typeof a !== 'object' || typeof b !== 'object') return a === b
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]))
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((k) => sameValue(a[k], b[k]))
}

const fail = (text) => ({ ok: false, text })

const sameRow = (a, b) => FIELDS.every((f) => (a?.[f] ?? null) === (b?.[f] ?? null))

// Store a proposal (and tidy this user's long-expired ones first). Row-level security limits both to the owner's rows.
export async function saveProposal(db, proposal) {
  const old = new Date(Date.now() - DAY_MS).toISOString()
  await db.from('pending_changes').delete().lt('expires_at', old)
  const { data, error } = await db
    .from('pending_changes')
    .insert({
      kind: proposal.kind,
      target_id: proposal.target_id ?? null,
      payload: proposal.payload ?? {},
      snapshot: proposal.snapshot ?? null,
      preview: proposal.preview,
    })
    .select('id, preview')
    .single()
  if (error) throw new Error(error.message)
  return { id: data.id, preview: data.preview }
}

async function setStatus(db, id, status) {
  const { error } = await db.from('pending_changes').update({ status }).eq('id', id)
  return error ? error.message : null
}

// Only touch the row if it is still exactly as it was when proposed (null and missing count as equal).
function guarded(q, snapshot) {
  let out = q
  for (const f of FIELDS) {
    const v = snapshot?.[f] ?? null
    out = v === null ? out.is(f, null) : out.eq(f, v)
  }
  return out
}

async function whyNotPending(db, id) {
  const { data, error } = await db.from('pending_changes').select('status, expires_at').eq('id', id).maybeSingle()
  if (error) return "Couldn't check that proposal; try again."
  if (!data) return 'No such proposal.'
  if (data.status === 'done') return 'Already saved.'
  if (data.status === 'cancelled') return 'That proposal was cancelled.'
  if (new Date(data.expires_at) > new Date()) return 'That proposal is still being saved; try again in a moment.'
  return 'That proposal expired; ask again.'
}

function balanceNote(ctx, before, after) {
  const moved = balanceChanges(before, after)
  const lines = ctx.accounts.filter((a) => moved.get(a.id)).map((a) => `${a.name}: ${formatCents(a.balance_cents)}`)
  return lines.length ? ' ' + lines.join('\n') : ''
}

export async function confirmChange(db, id, today) {
  const { data: claimed, error: claimError } = await db
    .from('pending_changes')
    .update({ status: 'done' })
    .eq('id', id)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .select()
  if (claimError) return fail(`Couldn't save: ${claimError.message}`)
  const p = claimed?.[0]
  if (!p) return fail(await whyNotPending(db, id))

  const cancel = async (message) => {
    await setStatus(db, id, 'cancelled')
    return fail(message)
  }
  const release = async (message) => {
    const failed = await setStatus(db, id, 'pending')
    return fail(`Couldn't save: ${message}${failed ? ` (and the proposal could not be reopened: ${failed})` : ''}`)
  }

  try {
    const ctx = await loadContext(db, today)

    const area = AREAS[p.kind]
    if (area) {
      // see the contract at the top of areas/index.js
      const fresh = await area.current(db, p)
      const creates = area.creates ? area.creates(p) : p.payload?.action === 'create'
      const saved = area.isSaved ? area.isSaved(p, fresh) : fresh?.id === p.id
      if (creates && saved) return { ok: true, text: 'Saved.' }
      if (!creates && !fresh) return cancel(changedArea)
      if (p.snapshot != null) {
        const now = area.snapshotOf ? area.snapshotOf(fresh) : fresh
        if (!sameValue(now, p.snapshot)) return cancel(changedArea)
      }
      const extras = await loadExtras(db, ctx, { portfolio: false })
      const problem = area.check(ctx, extras, p, fresh)
      if (problem) return cancel(problem)
      const res = await area.apply(db, p, fresh)
      if (res?.error) return release(res.error.message ?? res.error)
      return { ok: true, text: 'Saved.' }
    }

    let before = null
    let after = null
    let entry = null

    if (p.kind === 'edit' || p.kind === 'delete') {
      const { data: current, error } = await db.from('transactions').select('*').eq('id', p.target_id).maybeSingle()
      if (error) return release(error.message)
      if (!current || !sameRow(current, p.snapshot)) return cancel(changedTx)
      before = current
      after = p.kind === 'edit' ? p.payload : null
    } else if (p.kind === 'pay_recurring') {
      entry = ctx.recurring.find((r) => r.id === p.target_id)
      if (!entry || !entry.active || entry.next_due !== p.snapshot?.next_due) return cancel(changedRec)
      after = payRowFor(entry, p.payload)
    } else if (p.kind === 'add') {
      after = p.payload
    } else return cancel(`Unknown change "${p.kind}".`)

    if (p.kind === 'add') {
      // a retry after the insert went through (but the answer got lost): already saved, so say so
      const { data: existing, error } = await db.from('transactions').select('id').eq('id', p.id).maybeSingle()
      if (error) return release(error.message)
      if (existing) return { ok: true, text: 'Saved.' }
    }

    const problem = checkChange(ctx, before, after)
    if (problem) return cancel(problem)

    let res
    if (p.kind === 'add') {
      // the proposal's id doubles as the transaction id, so a retry can never save it twice
      res = await db.from('transactions').insert({ ...after, id: p.id })
      if (res.error?.code === '23505') res = { error: null }
    } else if (p.kind === 'edit' || p.kind === 'delete') {
      const base = db.from('transactions')
      const q = p.kind === 'edit' ? base.update(after) : base.delete()
      res = await guarded(q.eq('id', p.target_id), p.snapshot).select('id')
      if (!res.error && !res.data?.length) return cancel(changedTx)
    } else
      res = await db.rpc('record_recurring_payment', {
        p_payment_id: entry.id,
        p_due: p.snapshot.next_due,
        p_amount_cents: p.payload.amount_cents,
        p_account_id: p.payload.account_id,
        p_date: p.payload.date,
        p_next_due: nextDueAfter(p.snapshot.next_due, entry.start_date, entry.frequency),
        p_goal_id: p.payload.goal_id ?? null,
      })
    if (res.error) return release(res.error.message)

    let note = ''
    try {
      note = balanceNote(await loadContext(db, today), before, after)
    } catch {
      // the change is saved; the balance lines are only a courtesy
    }
    return { ok: true, text: `Saved.${note}` }
  } catch (e) {
    return release(e.message)
  }
}

export async function cancelChange(db, id) {
  const { data, error } = await db
    .from('pending_changes')
    .update({ status: 'cancelled' })
    .eq('id', id)
    .eq('status', 'pending')
    .select()
  if (error) return fail(`Couldn't cancel: ${error.message}`)
  if (data?.[0]) return { ok: true, text: 'Cancelled. Nothing was saved.' }
  const { data: row } = await db.from('pending_changes').select('status').eq('id', id).maybeSingle()
  if (!row) return fail('No such proposal.')
  if (row.status === 'done') return fail('Already saved.')
  return fail('That proposal was cancelled.')
}
