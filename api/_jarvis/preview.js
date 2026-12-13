import { formatCents } from '../../src/lib/rules/index.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const TYPE_WORD = { expense: 'expense', income: 'income', transfer: 'transfer', invest: 'invest', divest: 'take-out' }

function short(iso, withYear) {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`
}

function dayBefore(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

export function dayText(iso, today) {
  if (iso === today) return `today (${short(iso)})`
  if (iso === dayBefore(today)) return `yesterday (${short(iso)})`
  return short(iso, iso.slice(0, 4) !== today.slice(0, 4))
}

// The parts of line 1 after the verb and type word, in order: amount, name, middle, account, day.
function parts(t, names, today) {
  const n = names || {}
  let middle = ''
  if (t.type === 'transfer') middle = n.toAccount ? `to ${n.toAccount}` : ''
  else if (t.type === 'invest' || t.type === 'divest') middle = 'Investing'
  else middle = n.category || ''
  return [
    formatCents(t.amount_cents),
    t.note || '',
    middle,
    n.account || '',
    t.date ? dayText(t.date, today) : '',
  ]
}

export function previewText({ verb, t, names, balanceLines = [], goalName, was, today }) {
  const now = parts(t, names, today)
  const lines = [`${verb} ${TYPE_WORD[t.type] ?? t.type} ${now.filter(Boolean).join(' · ')}`]
  if (verb === 'Change' && was) {
    const old = parts(was.t, was.names, today)
    const differs = old.filter((p, i) => p && p !== now[i])
    const typeChanged = was.t.type !== t.type ? [TYPE_WORD[was.t.type] ?? was.t.type] : []
    const all = [...typeChanged, ...differs]
    if (all.length) lines.push(`Was: ${all.join(' · ')}`)
  }
  for (const b of balanceLines) {
    lines.push(`${b.name}: ${formatCents(b.before_cents)} → ${formatCents(b.after_cents)}`)
  }
  if (goalName) lines.push(`Goal: ${goalName}`)
  return lines.join('\n')
}
