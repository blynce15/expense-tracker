// Phone reminders, run by Vercel Cron twice a day (vercel.json): in the morning and again in the afternoon.
// Each run works out what's due (planReminders) and sends only what hasn't been sent yet: every reminder
// is written to reminder_log (migration 022), so the afternoon run catches up on anything the morning run
// missed (a failed send, a payment added later) and nothing is sent twice.
//   - recurring payment due tomorrow  → "Payment tomorrow"  / "Netflix, €12,99, from Main card."
//   - recurring payment due today     → "Payment today"     (only while it isn't marked paid: Paid moves next_due on)
//   - recurring income due tomorrow   → "Income tomorrow"   / "Salary, €2.100, into Main card."
//   - on the 1st, a pension without this month's entry → "Pension update" / "Add this month's numbers. Last updated 31 Oct."
// Plain text, no emojis (owner's choice, 2026-12-13). Sent as urgent so the iPhone doesn't hold them back.
// POST /api/remind?test=1 with the user's login token sends a test notification to that user only.
//
// Needs these Vercel settings: VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (server only, never in the app),
// VITE_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET.

import { createClient } from '@supabase/supabase-js'
import webpush from 'web-push'

const TIME_ZONE = 'Europe/Lisbon'

// "2026-10-10": today's (0) or tomorrow's (1) date where the owner lives
export function lisbonISO(addDays, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map((p) => [p.type, p.value]),
  )
  const d = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + addDays))
  return d.toISOString().slice(0, 10)
}

// "31 Oct"
function dayMonth(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).replace('Sept', 'Sep')
}

const euros = (cents) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100).replace(/\s?€$/, '').replace(/^/, '€')
// "€12,99", but "€2.100" for round amounts
const shortEuros = (cents) => euros(cents).replace(/,00$/, '')

// "Netflix", "Netflix and Spotify", "Netflix, Spotify and Uber"
const andList = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
// A sentence ends with one full stop, even if the name already has one
const sentence = (text) => text.replace(/\.*$/, '.')

const HEADS = {
  due_tomorrow: ['Payment tomorrow', 'payments tomorrow'],
  due_today: ['Payment today', 'payments today'],
  income_tomorrow: ['Income tomorrow', 'incomes tomorrow'],
}

// What a reminder says (owner chose "One sentence", 2026-12-13). `cardName(id)` gives an account's name.
//   one:     "Payment tomorrow" / "Netflix, €12,99, from Main card."
//   several: "3 payments tomorrow" / "Netflix, Spotify and Uber, €42,48 in total."
//   income:  "Income tomorrow" / "Salary, €2.100, into Main card."
export function reminderText(kind, list, cardName = () => null) {
  const [one, many] = HEADS[kind]
  if (list.length === 1) {
    const p = list[0]
    const card = cardName(p.account_id)
    const where = card ? `, ${kind === 'income_tomorrow' ? 'into' : 'from'} ${card}` : ''
    return { title: one, body: sentence(`${p.name}, ${shortEuros(p.amount_cents)}${where}`) }
  }
  const total = list.reduce((sum, p) => sum + p.amount_cents, 0)
  return { title: `${list.length} ${many}`, body: sentence(`${andList(list.map((p) => p.name))}, ${shortEuros(total)} in total`) }
}

export function pensionText(lastDate) {
  return { title: 'Pension update', body: `Add this month's numbers. Last updated ${dayMonth(lastDate)}.` }
}

// Every reminder due now, per user, leaving out what reminder_log says was already sent.
//   payments: active recurring entries due today or tomorrow; pensionLatest: Map user → last entry date
//   sentKeys: Set of `${user_id}|${kind}|${item_id ?? ''}|${for_date}` with status 'sent'
// Returns [{ userId, kind, forDate, items: [{ id }], title, body, url }]
export function planReminders({ payments, accounts = [], pensionLatest = new Map(), sentKeys = new Set(), today, tomorrow }) {
  const cardName = (id) => accounts.find((a) => a.id === id)?.name ?? null
  const key = (userId, kind, itemId, forDate) => `${userId}|${kind}|${itemId ?? ''}|${forDate}`
  const groups = new Map() // `${userId}|${kind}` → { userId, kind, forDate, list }
  for (const p of payments) {
    const income = p.type === 'income'
    const kind = p.next_due === tomorrow ? (income ? 'income_tomorrow' : 'due_tomorrow') : p.next_due === today && !income ? 'due_today' : null
    if (!kind || sentKeys.has(key(p.user_id, kind, p.id, p.next_due))) continue
    const g = groups.get(`${p.user_id}|${kind}`) ?? { userId: p.user_id, kind, forDate: p.next_due, list: [] }
    g.list.push(p)
    groups.set(`${p.user_id}|${kind}`, g)
  }
  const order = ['due_today', 'due_tomorrow', 'income_tomorrow']
  const notes = [...groups.values()]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    .map((g) => {
      const list = [...g.list].sort((a, b) => b.amount_cents - a.amount_cents || a.name.localeCompare(b.name))
      return { userId: g.userId, kind: g.kind, forDate: g.forDate, items: list.map((p) => ({ id: p.id })), ...reminderText(g.kind, list, cardName), url: '/#/recurring' }
    })

  // Pension: on the 1st, when the last entry is from an earlier month
  if (today.endsWith('-01')) {
    for (const [userId, date] of pensionLatest) {
      if (date.slice(0, 7) === today.slice(0, 7) || sentKeys.has(key(userId, 'pension', null, today))) continue
      notes.push({ userId, kind: 'pension', forDate: today, items: [{ id: null }], ...pensionText(date), url: '/#/investments/pension?update' })
    }
  }
  return notes
}

export default async function handler(req, res) {
  const missing = ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VITE_VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'CRON_SECRET'].filter((k) => !process.env[k])
  if (missing.length) return res.status(500).json({ error: `Reminders aren't set up yet (missing ${missing.join(', ')} in Vercel).` })

  // The publishable key looks similar but can't read other tables; say so clearly
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  let keyRole = key.startsWith('sb_secret_') ? 'service_role' : key.startsWith('sb_publishable_') ? 'anon' : null
  if (!keyRole) {
    try {
      keyRole = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role
    } catch {
      keyRole = 'unknown'
    }
  }
  if (keyRole === 'anon') {
    return res.status(500).json({ error: 'The key in Vercel (SUPABASE_SERVICE_ROLE_KEY) is the publishable one. Use the secret key from Supabase → Project Settings → API Keys.' })
  }

  const db = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  webpush.setVapidDetails('https://expense-tracker-phi-ivory-98.vercel.app', process.env.VITE_VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY)
  const token = (req.headers.authorization || '').replace(/^Bearer /, '')

  // Sends one notification to every phone of a user; forgets phones that turned notifications off.
  // Urgent, so the iPhone shows it right away; kept by Apple for 12 hours if the phone is offline.
  async function notify(userId, message) {
    const { data: subs, error } = await db.from('push_subscriptions').select('*').eq('user_id', userId)
    if (error) throw error
    let sent = 0
    const problems = []
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), { TTL: 60 * 60 * 12, urgency: 'high' })
        sent += 1
      } catch (e) {
        problems.push(`${e.statusCode ?? 'network'}: ${String(e.body || e.message).slice(0, 120)}`)
        if (e.statusCode === 404 || e.statusCode === 410) await db.from('push_subscriptions').delete().eq('id', s.id)
      }
    }
    if (problems.length) console.warn('push problems', userId, problems)
    return { phones: subs.length, sent, problems }
  }

  try {
    // Test from Profile: only the signed-in user, only their phones
    if (req.query.test) {
      const { data, error } = await db.auth.getUser(token)
      if (error || !data.user) return res.status(401).json({ error: 'Please sign in again.' })
      const { sent } = await notify(data.user.id, { title: 'Reminders are on', body: "You'll get a note the day before and on the day each payment is due.", tag: 'test' })
      return res.status(200).json({ sent })
    }

    // Scheduled runs: only Vercel Cron knows the secret
    if (token !== process.env.CRON_SECRET) return res.status(401).json({ error: 'Not allowed.' })

    const today = lisbonISO(0)
    const tomorrow = lisbonISO(1)
    const { data: payments, error } = await db
      .from('recurring_payments')
      .select('id, user_id, name, amount_cents, type, next_due, account_id')
      .eq('active', true)
      .in('next_due', [today, tomorrow])
    if (error) throw error

    const accountIds = [...new Set(payments.map((p) => p.account_id).filter(Boolean))]
    const { data: accounts, error: accountsError } = accountIds.length ? await db.from('accounts').select('id, name').in('id', accountIds) : { data: [] }
    if (accountsError) throw accountsError

    const pensionLatest = new Map()
    if (today.endsWith('-01')) {
      const { data: entries, error: pensionError } = await db.from('pension_entries').select('user_id, date')
      if (pensionError) throw pensionError
      for (const e of entries) if (!pensionLatest.has(e.user_id) || e.date > pensionLatest.get(e.user_id)) pensionLatest.set(e.user_id, e.date)
    }

    const { data: logged, error: logError } = await db.from('reminder_log').select('user_id, kind, item_id, for_date').eq('status', 'sent').gte('for_date', today)
    if (logError) throw logError
    const sentKeys = new Set(logged.map((r) => `${r.user_id}|${r.kind}|${r.item_id ?? ''}|${r.for_date}`))

    const notes = planReminders({ payments, accounts, pensionLatest, sentKeys, today, tomorrow })
    const results = []
    for (const n of notes) {
      const { phones, sent, problems } = await notify(n.userId, { title: n.title, body: n.body, tag: `${n.kind}-${n.forDate}-${Date.now()}`, url: n.url })
      const status = sent ? 'sent' : phones ? 'failed' : 'no_phone'
      const rows = n.items.map((it) => ({
        user_id: n.userId,
        kind: n.kind,
        item_id: it.id,
        for_date: n.forDate,
        title: n.title,
        body: n.body,
        status,
        detail: problems.length ? problems.join(' | ') : null,
        phones: sent,
        updated_at: new Date().toISOString(),
      }))
      const { error: writeError } = await db.from('reminder_log').upsert(rows, { onConflict: 'user_id,kind,item_id,for_date' })
      if (writeError) console.error('reminder_log write failed:', writeError.message)
      results.push({ kind: n.kind, items: n.items.length, status })
    }
    const summary = { run: req.query.run ?? 'morning', today, tomorrow, due: payments.length, notes: results }
    console.log('remind', JSON.stringify(summary))
    return res.status(200).json(summary)
  } catch (e) {
    // The details go to Vercel's logs only; the answer stays plain
    const hint = /permission denied/.test(e.message) ? ' A grant for service_role is missing (see migrations 007, 008, 020, 022).' : ''
    console.error('remind failed:', e.message + hint)
    return res.status(500).json({ error: 'Reminders could not be sent. Details are in the Vercel logs.' })
  }
}
