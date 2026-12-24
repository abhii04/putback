import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

// Each reader returns [{ version, name, up, down }], where down is null if there is none.

export async function readMigrations(folder) {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error) => {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new Error(`${folder} is not a folder.`)
    throw error
  })
  const files = entries.filter((e) => e.isFile() && e.name.endsWith('.sql')).map((e) => e.name)
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name)

  const migrations = files.some((name) => name.endsWith('.up.sql'))
    ? await readPairs(folder, files)
    : files.length > 0
      ? await readSingleFiles(folder, files)
      : await readFolders(folder, folders)

  if (migrations.length === 0) {
    throw new Error(
      `No migrations found in ${folder}. Expected NAME.up.sql and NAME.down.sql files, ` +
        'NAME/up.sql and NAME/down.sql folders, or .sql files with dbmate or goose markers.',
    )
  }
  return migrations.sort(byVersion)
}

// golang-migrate, sqlx. In sqlx a numbered file with neither suffix is a migration without a down.
async function readPairs(folder, files) {
  const present = new Set(files)
  return Promise.all(
    files
      .filter((name) => name.endsWith('.up.sql') || (/^\d+_/.test(name) && !name.endsWith('.down.sql')))
      .map(async (file) => {
        const name = file.replace(/(\.up)?\.sql$/, '')
        const downFile = `${name}.down.sql`
        return migration(
          name,
          await read(join(folder, file)),
          present.has(downFile) ? await read(join(folder, downFile)) : '',
        )
      }),
  )
}

// diesel
async function readFolders(folder, names) {
  const found = await Promise.all(
    names.map(async (name) => {
      const up = await readIfPresent(join(folder, name, 'up.sql'))
      if (up === null) return null
      return migration(name, up, (await readIfPresent(join(folder, name, 'down.sql'))) ?? '')
    }),
  )
  return found.filter(Boolean)
}

// dbmate, goose, sql-migrate
async function readSingleFiles(folder, files) {
  return Promise.all(
    files.map(async (file) => {
      const sections = splitSections(await read(join(folder, file)))
      if (!sections) {
        throw new Error(
          `${file} has no "-- migrate:up" or "-- +goose Up" marker, so putback cannot tell up from down.`,
        )
      }
      return migration(basename(file, '.sql'), sections.up, sections.down)
    }),
  )
}

export function splitSections(text) {
  const sections = { up: '', down: '' }
  let current = null
  for (const line of text.split('\n')) {
    const marker = line.match(/^\s*--\s*(?:migrate:|\+goose\s+|\+migrate\s+)(up|down)\b/i)
    if (marker) current = marker[1].toLowerCase()
    else if (current) sections[current] += `${line}\n`
  }
  return current && sections
}

function migration(name, up, down) {
  return { name, version: name.match(/^[\d-]+/)?.[0] ?? name, up, down: hasSql(down) ? down : null }
}

export function hasSql(text) {
  const statements = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
  return statements.some((s) => s && !/^(begin|commit|select 1)$/i.test(s))
}

// 9_x comes before 10_x, as it does for tools that read the version as a number.
function byVersion(a, b) {
  return a.name.localeCompare(b.name, 'en', { numeric: true })
}

async function read(path) {
  return (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
}

async function readIfPresent(path) {
  try {
    return await read(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
