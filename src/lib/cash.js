export { CURRENCIES, formatIn, cashEntries, toEuroCents, cashTotal, cashOn, withAmount, updatedText } from './rules/cash.js'

// ---------- The dollar rate (api.frankfurter.dev: free ECB rates, no key) ----------

const RATE_KEY = 'usdRate'

// The last rate seen on this phone: { rate, date } or null
export function cachedUsdRate() {
  try {
    return JSON.parse(localStorage.getItem(RATE_KEY)) ?? null
  } catch {
    return null
  }
}

let asking = null
export function fetchUsdRate() {
  asking ??= fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR')
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error('No exchange rate right now.'))))
    .then((body) => {
      const value = { rate: body.rates.EUR, date: body.date }
      try {
        localStorage.setItem(RATE_KEY, JSON.stringify(value))
      } catch {}
      return value
    })
    .finally(() => (asking = null))
  return asking
}
