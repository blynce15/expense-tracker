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
