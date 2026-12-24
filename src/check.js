import { PGlite } from '@electric-sql/pglite'
import { compareSchemas, describeSchema } from './schema.js'

// Yields one result per migration:
//   { name, status: 'ok' }
//   { name, status: 'no down' }
//   { name, status: 'broken', changes }          the schema did not come back
//   { name, status: 'down failed', error }
//   { name, status: 'second up failed', error }
//   { name, status: 'second up differs', changes }
// Throws MigrationError if an up migration does not run, because nothing after it can be checked.
export async function* checkMigrations(migrations, { setup = '', from = null } = {}) {
  const start = from === null ? 0 : migrations.findIndex((m) => m.version === from || m.name === from)
  if (start === -1) throw new Error(`No migration has the version ${from}.`)

  const allSql = [setup, ...migrations.map((m) => m.up)].join('\n')
  const db = await PGlite.create({ extensions: await loadExtensions(allSql) })
  try {
    if (setup) await runUp(db, 'the setup file', setup)
    let before = null
    for (const [index, migration] of migrations.entries()) {
      if (index < start) {
        await runUp(db, migration.name, migration.up)
        continue
      }
      before ??= await describeSchema(db)
      await runUp(db, migration.name, migration.up)
      const after = await describeSchema(db)
      yield { name: migration.name, ...(await checkDown(db, migration, before, after)) }
      before = after
    }
  } finally {
    await db.close()
  }
}

// Works on a copy, so a broken down migration cannot disturb the migrations after it.
async function checkDown(db, migration, before, after) {
  if (!migration.down) return { status: 'no down' }
  const copy = await db.clone()
  try {
    try {
      await run(copy, migration.down)
    } catch (error) {
      return { status: 'down failed', error }
    }
    const allowed = allowedChanges(migration.down)
    const changes = compareSchemas(before, await describeSchema(copy)).filter(
      (change) => !allowed.has(`${change.kind} ${change.name}`),
    )
    if (changes.length > 0) return { status: 'broken', changes }
    try {
      await run(copy, migration.up)
    } catch (error) {
      return { status: 'second up failed', error }
    }
    const differences = compareSchemas(after, await describeSchema(copy))
    return differences.length > 0 ? { status: 'second up differs', changes: differences } : { status: 'ok' }
  } finally {
    await copy.close()
  }
}

// "-- putback: allow enum public.status" in a down migration accepts that one difference.
function allowedChanges(down) {
  return new Set([...down.matchAll(/^\s*--\s*putback:\s*allow\s+(.+?)\s*$/gim)].map((match) => match[1]))
}

export class MigrationError extends Error {
  constructor(name, cause) {
    super(`${name} does not run: ${cause.message}`, { cause })
  }
}

async function runUp(db, name, sql) {
  try {
    await run(db, sql)
  } catch (error) {
    throw new MigrationError(name, error)
  }
}

async function run(db, sql) {
  // CONCURRENTLY is not allowed when several statements are sent together, and the result is the same without it.
  await db.exec(sql.replace(/\bCONCURRENTLY\b/gi, ''))
  // A migration may change settings such as search_path; migration tools give each one a clean session.
  await db.exec('RESET ALL')
}

async function loadExtensions(sql) {
  const names = [...sql.matchAll(/CREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w-]+)"?/gi)]
  const extensions = {}
  for (const name of new Set(names.map((match) => match[1].toLowerCase().replaceAll('-', '_')))) {
    try {
      extensions[name] = (await import(`@electric-sql/pglite/contrib/${name}`))[name]
    } catch (error) {
      // Not bundled with PGlite. Postgres reports it by name when the migration runs.
      if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
    }
  }
  return extensions
}
