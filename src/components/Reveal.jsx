import { useEffect, useRef, useState } from 'react'

// Charts draw themselves once, when they first come on screen. A Reveal marks its box "pre" (charts held at
// their empty start) and then "go" (they play): see the draw-* and grow-* classes in src/index.css. Anything
// with those classes outside a Reveal simply shows.
export function useReveal() {
  const ref = useRef(null)
  const [state, setState] = useState('pre')
  useEffect(() => {
    const el = ref.current
    if (!el || !('IntersectionObserver' in window)) return setState('go')
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        setState('go')
        io.disconnect()
      },
      { rootMargin: '0px 0px -8% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return [ref, state]
}

export default function Reveal({ as: Tag = 'div', className = '', children, ...rest }) {
  const [ref, state] = useReveal()
  return (
    <Tag ref={ref} className={`${state} ${className}`} {...rest}>
      {children}
    </Tag>
  )
}
