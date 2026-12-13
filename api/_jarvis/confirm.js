import { balanceChanges, nextDueAfter, formatCents } from '../../src/lib/rules/index.js'
import { loadContext } from './db.js'
import { checkChange, payRowFor } from './propose.js'

const FIELDS = ['type', 'amount_cents', 'date', 'account_id', 'to_account_id', 'category_id', 'note', 'goal_id']
const DAY_MS = 24 * 60 * 60 * 1000

const changedTx = 'That transaction changed in the app since; nothing was saved.'
const changedRec = 'That recurring entry changed since; nothing was saved.'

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
      payload: proposal.payload,
      snapshot: proposal.snapshot ?? null,
      preview: proposal.preview,
    })
    .select('id, preview')
    .single()
  if (error) throw new Error(error.message)
  return { id: data.id, preview: data.preview }
}

async function setStatus(db, id, status) {
  await db.from('pending_changes').update({ status }).eq('id', id)
}

async function whyNotPending(db, id) {
  const { data } = await db.from('pending_changes').select('status, expires_at').eq('id', id).maybeSingle()
  if (!data) return 'No such proposal.'
  if (data.status === 'done') return 'Already saved.'
  if (data.status === 'cancelled') return 'That proposal was cancelled.'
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
  if (claimError) return `Couldn't save: ${claimError.message}`
  const p = claimed?.[0]
  if (!p) return whyNotPending(db, id)

  const cancel = async (message) => {
    await setStatus(db, id, 'cancelled')
    return message
  }
  const release = async (message) => {
    await setStatus(db, id, 'pending')
    return `Couldn't save: ${message}`
  }

  try {
    const ctx = await loadContext(db, today)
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

    const problem = checkChange(ctx, before, after)
    if (problem) return cancel(problem)

    let res
    if (p.kind === 'add') res = await db.from('transactions').insert(after)
    else if (p.kind === 'edit') res = await db.from('transactions').update(after).eq('id', p.target_id)
    else if (p.kind === 'delete') res = await db.from('transactions').delete().eq('id', p.target_id)
    else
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
    return `Saved.${note}`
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
  if (error) return `Couldn't cancel: ${error.message}`
  if (data?.[0]) return 'Cancelled. Nothing was saved.'
  const { data: row } = await db.from('pending_changes').select('status').eq('id', id).maybeSingle()
  if (!row) return 'No such proposal.'
  if (row.status === 'done') return 'Already saved.'
  return 'That proposal was cancelled.'
}
