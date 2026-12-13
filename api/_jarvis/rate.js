// The dollar rate for the connector: the latest ECB rate USD → EUR (api.frankfurter.dev, free, no key).
// Returns { rate, date } or null if it can't be had; never throws.
export async function usdRate() {
  try {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR')
    if (!res.ok) return null
    const body = await res.json()
    const rate = body?.rates?.EUR
    if (!(rate > 0)) return null
    return { rate, date: body.date ?? null }
  } catch {
    return null
  }
}
