import { useEffect, useRef } from 'react'
import Icon from './Icon'
import { sheetExit, useExit } from '../lib/exit'

// Bottom sheet that slides up over the current screen: the dark background fades in, closing slides it away
// (src/lib/exit.js), and its top (handle and title) can be dragged down to close it.
// Optional: onBack shows a back arrow before the title; action is shown before the close button.
export default function Sheet({ title, onClose, onBack, action, tall = false, children }) {
  const root = useExit(sheetExit)
  const panel = useRef(null)
  const backdrop = useRef(null)

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [onClose])

  const drag = useDragToClose(panel, backdrop, onClose)

  return (
    <div ref={root} className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <div ref={backdrop} data-backdrop className="fade-in absolute inset-0 bg-navy/50" onClick={onClose} />
      <div
        ref={panel}
        data-panel
        className={`sheet-panel relative flex max-h-[92dvh] ${tall ? 'h-[92dvh]' : ''} w-full max-w-lg flex-col rounded-t-[28px] bg-paper pb-[env(safe-area-inset-bottom)]`}
      >
        <div {...drag} className={`relative flex touch-none items-center gap-2 pt-6 pb-2 ${onBack ? 'pr-4 pl-3' : 'pr-4 pl-5'}`}>
          <span aria-hidden="true" className="absolute top-2 left-1/2 h-[5px] w-10 -translate-x-1/2 rounded-full bg-line" />
          {onBack && (
            <button onClick={onBack} className="grid size-11 place-items-center rounded-full text-ink" aria-label="Back">
              <span className="grid size-9 place-items-center rounded-full bg-card shadow-card">
                <Icon name="chevronLeft" size={20} />
              </span>
            </button>
          )}
          <h2 className="h-section flex-1">{title}</h2>
          {action}
          <button onClick={onClose} className="grid size-11 place-items-center rounded-full text-muted" aria-label="Close">
            <span className="grid size-8 place-items-center rounded-full bg-line/70">
              <Icon name="close" size={17} strokeWidth={2.4} />
            </span>
          </button>
        </div>
        <div className="overflow-y-auto px-5 pb-5">{children}</div>
      </div>
    </div>
  )
}

// Drag the sheet's top down: it follows the finger; let go far enough (or fast enough) and it closes,
// otherwise it springs back. Taps on the buttons in the top still work (a drag only starts after 6px).
export function useDragToClose(panel, backdrop, onClose) {
  const s = useRef(null)
  const dragged = useRef(false)
  const end = (close) => {
    const el = panel.current
    const bd = backdrop.current
    s.current = null
    if (!el) return
    if (close) {
      // Leave it where the finger let go: the leaving copy carries on from there
      onClose()
      setTimeout(() => panel.current && reset(el, bd), 60)
    } else reset(el, bd, true)
  }
  return {
    onPointerDown: (e) => {
      if (e.button) return
      dragged.current = false
      s.current = { y: e.clientY, t: performance.now(), dy: 0, on: false }
    },
    onPointerMove: (e) => {
      const d = s.current
      if (!d || !panel.current) return
      d.dy = e.clientY - d.y
      if (!d.on && Math.abs(d.dy) < 6) return
      if (!d.on) {
        d.on = true
        dragged.current = true
        e.currentTarget.setPointerCapture?.(e.pointerId)
        panel.current.style.transition = 'none'
        panel.current.style.animation = 'none'
      }
      // Upwards it resists
      panel.current.style.transform = `translateY(${d.dy > 0 ? d.dy : d.dy / 8}px)`
      if (backdrop.current) backdrop.current.style.opacity = String(Math.max(0.15, 1 - Math.max(d.dy, 0) / 420))
    },
    onPointerUp: () => {
      const d = s.current
      if (!d) return
      if (!d.on) return (s.current = null)
      const speed = d.dy / Math.max(performance.now() - d.t, 1)
      end(d.dy > 110 || (d.dy > 24 && speed > 0.5))
    },
    onPointerCancel: () => s.current?.on && end(false),
    // A drag must not also count as a tap on the title row's buttons
    onClickCapture: (e) => {
      if (!dragged.current) return
      dragged.current = false
      e.stopPropagation()
      e.preventDefault()
    },
  }
}

function reset(el, bd, animated = false) {
  el.style.transition = animated ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
  el.style.transform = ''
  if (bd) {
    bd.style.transition = animated ? 'opacity 320ms' : 'none'
    bd.style.opacity = ''
  }
}
