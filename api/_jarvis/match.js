import { parseToCents, MAX_CENTS } from '../../src/lib/rules/index.js'

export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

// Finds one item ({ id, name }) from what Claude typed: id, exact name, or a unique partial name.
export function resolve(list, input, label) {
  const raw = String(input ?? '').trim()
  const byId = list.find((x) => x.id === raw)
  if (byId) return { item: byId }
  const q = normalize(raw)
  const exact = list.filter((x) => normalize(x.name) === q)
  if (exact.length === 1) return { item: exact[0] }
  const pool = exact.length > 1 ? exact : q ? list.filter((x) => normalize(x.name).includes(q)) : []
  if (pool.length === 1) return { item: pool[0] }
  if (pool.length > 1) {
    const choices = pool.map((x) => x.name)
    return { error: `More than one ${label} matches "${raw}": ${choices.join(', ')}`, choices }
  }
  const choices = list.map((x) => x.name)
  return {
    error: `No ${label} matches "${raw}". Available: ${choices.length ? choices.join(', ') : 'none'}`,
    choices,
  }
}

const AMOUNT_ERROR = 'Amount must be between €0,01 and €9.999.999,99.'

// "12,50" / "€1.234,56" / 12.5 → cents, the same way the app's number pad reads them.
export function toCents(amount) {
  if (amount === null || amount === undefined) return { error: AMOUNT_ERROR }
  let cents
  if (typeof amount === 'number') {
    // A real number: the dot is always a decimal point.
    if (!Number.isFinite(amount)) return { error: AMOUNT_ERROR }
    const whole = Math.round(amount * 100)
    if (Math.abs(amount * 100 - whole) > 1e-6) return { error: AMOUNT_ERROR }
    cents = whole
  } else {
    cents = parseToCents(amount)
  }
  if (!cents || cents < 1 || cents > MAX_CENTS) return { error: AMOUNT_ERROR }
  return { cents }
}
