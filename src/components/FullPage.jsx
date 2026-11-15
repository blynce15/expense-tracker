import { useEffect } from 'react'
import Icon from './Icon'
import { slideRight, useExit } from '../lib/exit'

// A page that slides in over the current screen (back arrow + title), e.g. Investments → See all, a position,
// the pension setup. `top` replaces the title row's right side (e.g. step dots).
export default function FullPage({ title, onClose, top, children }) {
  const root = useExit((ghost) => slideRight(ghost))
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  return (
    <div ref={root} className="nav-push fixed inset-0 z-40 flex flex-col bg-paper shadow-[-20px_0_40px_-24px_rgba(11,27,69,0.5)]" role="dialog" aria-modal="true" aria-label={title}>
      <div className="mx-auto flex w-full max-w-lg items-center gap-2.5 px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-2">
        <button onClick={onClose} className="grid size-10 shrink-0 place-items-center rounded-full bg-card shadow-card" aria-label="Back">
          <Icon name="chevronLeft" size={20} />
        </button>
        {top ?? <h2 className="truncate font-display text-[22px] font-bold tracking-tight">{title}</h2>}
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-lg space-y-3 px-4 pt-1 pb-[calc(env(safe-area-inset-bottom)+2rem)]">{children}</div>
      </div>
    </div>
  )
}
