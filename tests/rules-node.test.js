import { execFileSync } from 'node:child_process'
import { test, expect } from 'vitest'

test('rules load in plain Node (no Vite)', () => {
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "const r = await import('./src/lib/rules/index.js'); console.log(typeof r.overdraftProblem, typeof r.goalProblem, typeof r.computeBudget, typeof r.suggestCategory, typeof r.parseToCents)",
    ],
    { encoding: 'utf8' },
  )
  expect(out.trim()).toBe('function function function function function')
})

test('analytics, net worth, pension, cash and portfolio rules load in plain Node', () => {
  const script = `
    const r = await import('./src/lib/rules/index.js')
    const names = ['todayISO','shiftDays','shiftMonth','monthShort','currentPeriod','shiftPeriod','periodLabel','prevLabel','isCurrentPeriod','buildAnalytics','placesFrom','verdictOf','noticings','creepOf','incomeSources','worthHistory','netWorthOf','pensionSummary','isPensionDue','pensionValueOn','entryForMonth','formatIn','cashEntries','toEuroCents','cashTotal','cashOn','withAmount','updatedText','seriesFor','periodChange','todayMoves','allocation','putInMonths','positionView','lisbonDay']
    const bad = names.filter((n) => typeof r[n] !== 'function')
    if (typeof r.CURRENCIES !== 'object') bad.push('CURRENCIES')
    if (!Array.isArray(r.PERIODS)) bad.push('PERIODS')
    if (typeof r.KIND_LABELS !== 'object') bad.push('KIND_LABELS')
    console.log(bad.length ? 'MISSING ' + bad.join(',') : 'ok')
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
  expect(out.trim()).toBe('ok')
})
