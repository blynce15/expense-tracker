import { todayISO } from './dates'
import { fetchProfile, savePensionFund } from './profile'
import { supabase } from './supabase'

export { pensionSummary, isPensionDue, pensionValueOn, entryForMonth } from './rules/pension.js'

// ───────── database ─────────

// { fund: { name, provider } | null, entries: [...] oldest first }
export async function fetchPension() {
  const [profile, res] = await Promise.all([fetchProfile(), supabase.from('pension_entries').select('*').order('date')])
  if (res.error) throw res.error
  return { fund: profile?.answers?.pension ?? null, entries: res.data ?? [] }
}

// Adds or changes an entry ({ id? , date, value_cents, put_in_cents, company_put_in_cents, units })
export async function savePensionEntry(entry) {
  const row = { date: entry.date, value_cents: entry.value_cents, put_in_cents: entry.put_in_cents, company_put_in_cents: entry.company_put_in_cents ?? 0, units: entry.units }
  const { error } = entry.id ? await supabase.from('pension_entries').update(row).eq('id', entry.id) : await supabase.from('pension_entries').insert(row)
  if (error) throw error.code === '23505' ? new Error('This month already has an update.') : error
}

export async function deletePensionEntry(id) {
  const { error } = await supabase.from('pension_entries').delete().eq('id', id)
  if (error) throw error
}

// Setup: the fund and its starting point
export async function createPension({ name, provider, value_cents, put_in_cents, company_put_in_cents, units: u }) {
  await savePensionEntry({ date: todayISO(), value_cents, put_in_cents, company_put_in_cents, units: u })
  await savePensionFund({ name: name.trim(), provider: provider.trim() })
}

// Removes the fund and every entry
export async function removePension() {
  const { error } = await supabase.from('pension_entries').delete().not('id', 'is', null)
  if (error) throw error
  await savePensionFund(null)
}
