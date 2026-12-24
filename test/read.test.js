import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { readMigrations } from '../src/read.js'

async function read(t, files) {
  const folder = await mkdtemp(join(tmpdir(), 'putback-'))
  t.after(() => rm(folder, { recursive: true }))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    await writeFile(join(folder, name), text)
  }
  return readMigrations(folder)
}

test('reads up and down pairs in version order', async (t) => {
  const migrations = await read(t, {
    '10_b.up.sql': 'CREATE TABLE b ()',
    '10_b.down.sql': '-- cannot be undone',
    '9_a.up.sql': '\uFEFFCREATE TABLE a ()',
    '9_a.down.sql': 'DROP TABLE a',
    '11_c.sql': 'CREATE TABLE c ()',
    'notes.sql': 'SELECT 1',
  })
  assert.deepEqual(migrations, [
    { name: '9_a', version: '9', up: 'CREATE TABLE a ()', down: 'DROP TABLE a' },
    { name: '10_b', version: '10', up: 'CREATE TABLE b ()', down: null },
    { name: '11_c', version: '11', up: 'CREATE TABLE c ()', down: null },
  ])
})

test('reads diesel folders', async (t) => {
  const [migration] = await read(t, {
    '2026-01-02-000000_a/up.sql': 'CREATE TABLE a ()',
    '2026-01-02-000000_a/down.sql': 'DROP TABLE a',
  })
  assert.deepEqual(migration, {
    name: '2026-01-02-000000_a',
    version: '2026-01-02-000000',
    up: 'CREATE TABLE a ()',
    down: 'DROP TABLE a',
  })
})

for (const [tool, up, down] of [
  ['dbmate', '-- migrate:up transaction:false', '-- migrate:down'],
  ['goose', '-- +goose Up', '-- +goose Down'],
  ['sql-migrate', '-- +migrate Up', '-- +migrate Down'],
]) {
  test(`reads ${tool} files`, async (t) => {
    const [migration] = await read(t, { '1_a.sql': `${up}\r\nCREATE TABLE a ();\r\n${down}\r\nDROP TABLE a;` })
    assert.equal(migration.up, 'CREATE TABLE a ();\n')
    assert.equal(migration.down, 'DROP TABLE a;\n')
  })
}

test('explains a folder it cannot read', async (t) => {
  await assert.rejects(read(t, { 'schema.sql': 'CREATE TABLE a ()' }), /schema.sql has no/)
  await assert.rejects(read(t, {}), /No migrations found/)
  await assert.rejects(readMigrations('missing'), /missing is not a folder/)
})
