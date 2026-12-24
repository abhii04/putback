import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatResult, formatSummary, trimToDifference } from '../src/report.js'

test('cuts long definitions to the part that differs', () => {
  const [was, now] = trimToDifference(`${'x'.repeat(200)}A${'y'.repeat(200)}`, `${'x'.repeat(200)}B${'y'.repeat(200)}`)
  assert.match(was, /^…x{30}Ay+…$/)
  assert.match(now, /^…x{30}By+…$/)
})

test('formats a failure with its differences', () => {
  const changes = [
    { type: 'missing', kind: 'index', name: 'public.i' },
    { type: 'changed', kind: 'column', name: 'public.t.c', was: 'integer default 3', now: 'integer' },
  ]
  assert.equal(
    formatResult({ name: '2_x', status: 'broken', changes }),
    [
      'FAIL  2_x  the schema did not come back',
      '      missing    index public.i',
      '      changed    column public.t.c',
      '                 was  integer default 3',
      '                 now  integer',
    ].join('\n'),
  )
})

test('counts results', () => {
  const results = ['ok', 'ok', 'broken', 'down failed', 'no down'].map((status) => ({ status }))
  assert.equal(formatSummary(results), '5 checked: 2 put back, 2 not, 1 without a down migration')
})
