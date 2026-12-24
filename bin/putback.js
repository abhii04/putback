#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { checkMigrations } from '../src/check.js'
import { readMigrations } from '../src/read.js'
import { formatResult, formatSummary, isFailure } from '../src/report.js'

const HELP = `Usage: putback [options] <migrations folder>

Runs every Postgres migration up, down and up again in a throwaway in-process
database, and reports each down migration that does not put the schema back.

Options:
  --from <version>   check this migration and later ones; earlier ones are only applied
  --setup <file>     SQL to run first, for roles or tables the migrations expect
  -h, --help         show this help

Reads golang-migrate, sqlx, diesel, dbmate, goose and sql-migrate SQL migrations.

Exit code: 0 if every down migration works, 1 if any does not, 2 if the check could not finish.`

// Output piped to a command that stops reading, such as head, is not a failure of the check.
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error
  process.exit()
})

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      setup: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(HELP)
    return 0
  }
  if (positionals.length !== 1) throw new Error('Give one migrations folder. See putback --help.')

  const migrations = await readMigrations(positionals[0])
  const setup = values.setup ? await readFile(values.setup, 'utf8') : ''
  const results = []
  try {
    for await (const result of checkMigrations(migrations, { setup, from: values.from })) {
      results.push(result)
      console.log(formatResult(result))
    }
  } finally {
    if (results.length > 0) console.log(`\n${formatSummary(results)}`)
  }
  return results.some(isFailure) ? 1 : 0
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`putback: ${error.message}`)
  process.exitCode = 2
}
