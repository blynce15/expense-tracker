import { useEffect, useState } from 'react'
import Segmented from '../components/Segmented'
import { fetchPension, isPensionDue } from '../lib/pension'
import Pension from './Pension'
import Portfolio from './Portfolio'

export { InvestmentsRefresh, LinkSheet } from './Portfolio'

// Investments tab: Portfolio (getquin, #/investments) and Pension (by hand, #/investments/pension), switched
// at the top. An orange dot on Pension = this month's update is due.
export default function Investments({ part = 'portfolio' }) {
  const [due, setDue] = useState(false)

  useEffect(() => {
    const check = () =>
      fetchPension()
        .then((d) => setDue(isPensionDue(d.entries)))
        .catch(() => {})
    check()
    window.addEventListener('pension:changed', check)
    return () => window.removeEventListener('pension:changed', check)
  }, [])

  const go = (path) => window.location.replace(`#${path}`)
  const tabs = [
    { value: 'portfolio', label: 'Portfolio', path: '/investments' },
    { value: 'pension', label: 'Pension', path: '/investments/pension' },
  ]
  return (
    <div className="space-y-3.5 px-4 pt-1 pb-6">
      <Segmented
        options={tabs.map((t) => ({
          ...t,
          extra: t.value === 'pension' && due && <span className="size-[7px] rounded-full bg-[#f0a020]" aria-label="Update due" />,
        }))}
        value={part}
        onChange={(v) => go(tabs.find((t) => t.value === v).path)}
      />
      {part === 'pension' ? <Pension /> : <Portfolio />}
    </div>
  )
}
