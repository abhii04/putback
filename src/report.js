const INDENT = '      '
const FAILURES = {
  broken: 'the schema did not come back',
  'down failed': 'down does not run',
  'second up failed': 'up does not run again after down',
  'second up differs': 'up gives a different schema the second time',
}

export const isFailure = (result) => result.status in FAILURES

export function formatResult(result) {
  if (result.status === 'ok') return `ok    ${result.name}`
  if (result.status === 'no down') return `--    ${result.name}  no down migration`
  const lines = result.changes?.map(formatChange) ?? [result.error.message]
  return [`FAIL  ${result.name}  ${FAILURES[result.status]}`, ...lines.map((line) => INDENT + line)].join('\n')
}

function formatChange({ type, kind, name, was, now }) {
  const line = `${type.padEnd(9)}  ${kind} ${name}`
  if (type !== 'changed') return line
  const [from, to] = trimToDifference(was, now)
  return `${line}\n${INDENT}${' '.repeat(11)}was  ${from}\n${INDENT}${' '.repeat(11)}now  ${to}`
}

// Function bodies can run to hundreds of lines, so long text is cut to the part that differs.
export function trimToDifference(a, b, width = 90) {
  let same = 0
  while (a[same] === b[same]) same++
  const start = Math.max(a.length, b.length) <= width ? 0 : Math.max(0, same - 30)
  return [a, b].map((text) => {
    const part = text.slice(start, start + width)
    return `${start > 0 ? '…' : ''}${part}${start + width < text.length ? '…' : ''}` || '(nothing)'
  })
}

export function formatSummary(results) {
  const count = (test) => results.filter(test).length
  const parts = [`${count((r) => r.status === 'ok')} put back`, `${count(isFailure)} not`]
  const without = count((r) => r.status === 'no down')
  if (without > 0) parts.push(`${without} without a down migration`)
  return `${results.length} checked: ${parts.join(', ')}`
}
