import { useLayoutEffect, useRef } from 'react'

// Leaving animations. React removes a closed sheet or an old page at once, so there is nothing left to animate.
// useExit keeps a frozen copy of it on screen for a moment and animates that copy away: no screen has to know
// about it, and whatever closes a sheet (its X, the backdrop, a finished save) gets the same goodbye.

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export const EASE_LEAVE = 'cubic-bezier(0.4, 0, 1, 1)'
export const EASE_SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)'

// `animate(ghost)` starts the animation(s) on the copy and returns them; the copy is removed when they end.
// `flow`: the element sits in the page (not fixed), so the copy is pinned where the original was.
// `when()`: checked as it is removed; false = no goodbye this time.
export function useExit(animate, { flow = false, when } = {}) {
  const ref = useRef(null)
  const run = useRef(animate)
  run.current = animate
  const check = useRef(when)
  check.current = when

  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    return () => {
      if (reducedMotion() || (check.current && !check.current())) return
      // Still on screen here: note where it is and how far its lists are scrolled
      const rect = node.getBoundingClientRect()
      const all = [node, ...node.querySelectorAll('*')]
      const scrolls = []
      all.forEach((el, i) => el.scrollTop > 0 && scrolls.push([i, el.scrollTop]))
      queueMicrotask(() => {
        // Not removed after all (React's development double-check of effects): nothing to do
        if (node.isConnected) return
        const ghost = node.cloneNode(true)
        ghost.classList.add('ghost')
        ghost.setAttribute('aria-hidden', 'true')
        ghost.removeAttribute('role')
        ghost.inert = true
        ghost.style.pointerEvents = 'none'
        if (flow) {
          Object.assign(ghost.style, {
            position: 'fixed',
            top: `${rect.top}px`,
            left: `${rect.left}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            margin: '0',
          })
        }
        document.body.append(ghost)
        const copies = [ghost, ...ghost.querySelectorAll('*')]
        scrolls.forEach(([i, top]) => copies[i] && (copies[i].scrollTop = top))
        let done = false
        const remove = () => {
          if (done) return
          done = true
          ghost.remove()
        }
        try {
          const animations = [].concat(run.current(ghost) ?? [])
          Promise.allSettled(animations.map((a) => a.finished)).then(remove)
        } catch {
          remove()
        }
        setTimeout(remove, 900)
      })
    }
  }, [])

  return ref
}

// The usual goodbyes
export const slideDown = (el, ms = 240) => el.animate([{ transform: 'translateY(100%)' }], { duration: ms, easing: EASE_LEAVE, fill: 'forwards' })
export const slideRight = (el, ms = 280) => el.animate([{ transform: 'translateX(100%)' }], { duration: ms, easing: EASE_LEAVE, fill: 'forwards' })
export const fadeOut = (el, ms = 220) => el.animate([{ opacity: 0 }], { duration: ms, easing: EASE_LEAVE, fill: 'forwards' })

// A sheet's goodbye: the dark background fades, the panel slides down
export function sheetExit(ghost) {
  const backdrop = ghost.querySelector('[data-backdrop]')
  const panel = ghost.querySelector('[data-panel]')
  return [backdrop && fadeOut(backdrop), panel && slideDown(panel)].filter(Boolean)
}
