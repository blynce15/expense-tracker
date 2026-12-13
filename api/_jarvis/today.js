// "Today" for the owner = the Europe/Lisbon date (Vercel runs in UTC).
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function lisbonToday(now = new Date()) {
  return fmt.format(now) // en-CA gives YYYY-MM-DD
}
