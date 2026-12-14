import { todayISO } from './dates.js'

// Pension fund (Investments → Pension): not an account, no money moves. Once a month the owner types in what
// the fund is worth, how much went in since the last time and how many units they bought since the last time.
// Table pension_entries (migrations 020, 021): { id, date, value_cents, put_in_cents, company_put_in_cents, units },
// one per calendar month. put_in_cents = your money added since the previous entry, company_put_in_cents = your
// employer's. units = units bought since the previous entry (0 allowed). The first entry is the starting point:
// everything put in and every unit held before LynxOS. Units held = all entries' units added up.
// Gain = market growth only: value − everything put in (yours and the company's).
// The fund's name and provider: user_settings.answers.pension = { name, provider }.

const byDate = (entries) => [...entries].sort((a, b) => (a.date < b.date ? -1 : 1))
const units = (e) => Number(e.units) || 0
const company = (e) => e.company_put_in_cents ?? 0
// All money added with an entry (yours + the company's)
const added = (e) => e.put_in_cents + company(e)

// Everything the Pension page shows, worked out from the entries (oldest first or not)
export function pensionSummary(entries, today = todayISO()) {
  const list = byDate(entries ?? [])
  if (!list.length) return null
  const last = list.at(-1)
  const first = list[0]
  const you = list.reduce((s, e) => s + e.put_in_cents, 0)
  const fromCompany = list.reduce((s, e) => s + company(e), 0)
  const putIn = you + fromCompany
  const gain = last.value_cents - putIn
  // Units held after each entry (running total)
  const held = new Map()
  list.reduce((sum, e) => (held.set(e, sum + units(e)), sum + units(e)), 0)
  const perUnit = (e) => (held.get(e) > 0 ? e.value_cents / held.get(e) : null) // cents per unit

  // This year: from the last entry before 1 January (else the first entry this year) to the latest one,
  // leaving out the money added in between
  const year = today.slice(0, 4)
  const base = list.filter((e) => e.date < `${year}-01-01`).at(-1) ?? first
  const addedSince = list.filter((e) => e.date > base.date).reduce((s, e) => s + added(e), 0)
  const yearCents = last.value_cents - base.value_cents - addedSince
  const yearBase = base.value_cents + addedSince

  // History, newest first: each month's growth = change in value − money added that month (yours + company's)
  let running = 0
  const history = list
    .map((e, i) => {
      running += added(e)
      const prev = list[i - 1]
      return { ...e, start: i === 0, putInTotal: running, unitsTotal: held.get(e), company: company(e), growth: prev ? e.value_cents - prev.value_cents - added(e) : null }
    })
    .reverse()

  const unitNow = perUnit(last)
  const unitFirst = perUnit(first)
  return {
    last,
    first,
    value: last.value_cents,
    putIn,
    you,
    company: fromCompany,
    gain,
    rate: putIn > 0 ? gain / putIn : 0,
    year: { cents: yearCents, rate: yearBase > 0 ? yearCents / yearBase : 0, since: base.date },
    perUnit: unitNow,
    perUnitChange: unitNow != null && unitFirst ? unitNow / unitFirst - 1 : null,
    units: held.get(last),
    unitsAdded: held.get(last) - held.get(base),
    history,
  }
}

// Due when the fund exists and this calendar month has no entry yet
export function isPensionDue(entries, today = todayISO()) {
  if (!entries?.length) return false
  return !entries.some((e) => e.date.slice(0, 7) === today.slice(0, 7))
}

// The pension's value at the end of a day: the latest entry on or before it (0 before the first one)
export function pensionValueOn(entries, iso) {
  return byDate(entries ?? []).filter((e) => e.date <= iso).at(-1)?.value_cents ?? 0
}

// The entry for the month of `iso`, if there is one (saving again in the same month changes it)
export const entryForMonth = (entries, iso) => (entries ?? []).find((e) => e.date.slice(0, 7) === iso.slice(0, 7)) ?? null
