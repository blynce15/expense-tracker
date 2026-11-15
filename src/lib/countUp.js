import { useEffect, useRef, useState } from 'react'
import { reducedMotion } from './exit'

// A big amount rolls up to its value the first time its page is opened (once per visit to the app, per `key`),
// and rolls from the old value to the new one when fresher numbers arrive. Later visits show it at once.
const seen = new Set()

export function useCountUp(value, key) {
  const start = () => (value == null || seen.has(key) || reducedMotion() ? value : Math.round(value * 0.82))
  const [shown, setShown] = useState(start)
  const from = useRef(shown)

  useEffect(() => {
    if (value == null) return
    const begin = from.current ?? Math.round(value * 0.82)
    if (begin === value || reducedMotion()) {
      from.current = value
      setShown(value)
      seen.add(key)
      return
    }
    let frame
    const t0 = performance.now()
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / 650)
      const v = Math.round(begin + (value - begin) * (1 - (1 - k) ** 4))
      from.current = v
      setShown(v)
      if (k < 1) frame = requestAnimationFrame(tick)
      else seen.add(key)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, key])

  return value == null ? value : (shown ?? value)
}
