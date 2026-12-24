import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkMigrations, MigrationError } from '../src/check.js'

const migration = (name, up, down = null) => ({ name, version: name.split('_')[0], up, down })

async function check(migrations, options) {
  const results = []
  for await (const result of checkMigrations(migrations, options)) results.push(result)
  return results
}

const summary = (result) => result.changes.map((c) => `${c.type} ${c.kind} ${c.name}`)

const users = migration(
  '1_users',
  'CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL UNIQUE, old int DEFAULT 3); CREATE INDEX users_old ON users (old)',
  'DROP TABLE users',
)

test('accepts a down migration that restores everything', async () => {
  const [first, second] = await check([
    users,
    migration('2_name', 'ALTER TABLE users ADD COLUMN name text', 'ALTER TABLE users DROP COLUMN name'),
  ])
  assert.equal(first.status, 'ok')
  assert.equal(second.status, 'ok')
})

test('reports an index and a default that did not come back', async () => {
  const [, result] = await check([
    users,
    migration('2_drop_old', 'ALTER TABLE users DROP COLUMN old', 'ALTER TABLE users ADD COLUMN old int'),
  ])
  assert.equal(result.status, 'broken')
  assert.deepEqual(summary(result).sort(), ['changed column public.users.old', 'missing index public.users_old'])
  const column = result.changes.find((c) => c.kind === 'column')
  assert.equal(column.was, 'integer default 3')
  assert.equal(column.now, 'integer')
})

test('reports a left over table once, without its columns and constraints', async () => {
  const [result] = await check([migration('1_a', users.up + '; CREATE TABLE b (id int)', 'DROP TABLE b')])
  assert.deepEqual(summary(result), ['left over table public.users'])
})

test('sees every kind of object a down migration can forget', async () => {
  const up = `
    CREATE TYPE mood AS ENUM ('sad', 'ok');
    CREATE DOMAIN positive AS int CHECK (VALUE > 0);
    CREATE TYPE pair AS (a int, b int);
    CREATE SEQUENCE counter;
    CREATE SCHEMA extra;
    CREATE EXTENSION pg_trgm;
    CREATE VIEW emails AS SELECT email FROM users;
    CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER touch_users BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch();
    CREATE POLICY mine ON users USING (id = 1);
    CREATE ROLE reader;
    GRANT SELECT ON users TO reader;`
  const [, result] = await check([users, migration('2_all', up, 'CREATE TABLE unrelated (id int)')])
  assert.deepEqual(summary(result).sort(), [
    'changed table public.users',
    'left over domain public.positive',
    'left over enum public.mood',
    'left over extension pg_trgm',
    'left over function public.touch()',
    'left over policy public.users.mine',
    'left over schema extra',
    'left over sequence public.counter',
    'left over table public.unrelated',
    'left over trigger public.users.touch_users',
    'left over type public.pair',
    'left over view public.emails',
  ])
})

test('keeps long names apart instead of cutting them at 63 characters', async () => {
  const table = 'a_table_name_that_is_long_enough_to_fill_most_of_the_space'
  const [result] = await check([
    migration('1_long', `CREATE TABLE ${table} (id int PRIMARY KEY, n int CHECK (n > 0), m int CHECK (m > 0))`, `DROP TABLE ${table}`),
  ])
  assert.equal(result.status, 'ok')
  const [, partial] = await check([
    migration('1_long', `CREATE TABLE ${table} (id int, CONSTRAINT one CHECK (id > 0), CONSTRAINT two CHECK (id > 1))`),
    migration('2_drop', `ALTER TABLE ${table} DROP CONSTRAINT two`, 'SELECT 2'),
  ])
  assert.deepEqual(summary(partial), [`missing constraint public.${table}.two`])
})

test('does not mind GRANT followed by REVOKE, or a different column order', async () => {
  const results = await check([
    migration('1_role', 'CREATE ROLE writer; CREATE TABLE t (a int, b int)'),
    migration('2_grant', 'GRANT INSERT ON t TO writer', 'REVOKE INSERT ON t FROM writer'),
    migration('3_drop', 'ALTER TABLE t DROP COLUMN a', 'ALTER TABLE t ADD COLUMN a int'),
  ])
  assert.deepEqual(results.map((r) => r.status), ['no down', 'ok', 'ok'])
})

test('a comment in the down migration accepts one named difference', async () => {
  const down = '-- putback: allow extension citext\nDROP TABLE a;'
  const up = 'CREATE EXTENSION citext; CREATE TABLE a (id int); CREATE TABLE b (id int)'
  const [result] = await check([migration('1_a', up, down)])
  assert.deepEqual(summary(result), ['left over table public.b'])
})

test('reports a down that fails, and still checks the migrations after it', async () => {
  const [, broken, next] = await check([
    users,
    migration('2_x', 'ALTER TABLE users ADD x int', 'ALTER TABLE users DROP COLUMN y'),
    migration('3_z', 'ALTER TABLE users ADD z int', 'ALTER TABLE users DROP COLUMN z'),
  ])
  assert.equal(broken.status, 'down failed')
  assert.match(broken.error.message, /column "y".* does not exist/)
  assert.equal(next.status, 'ok')
})

test('reports rows left behind that stop the up migration from running again', async () => {
  const [, result] = await check([
    migration('1_plans', 'CREATE TABLE plans (name text PRIMARY KEY)'),
    migration('2_free', "INSERT INTO plans VALUES ('free'); ALTER TABLE plans ADD n int", 'ALTER TABLE plans DROP COLUMN n'),
  ])
  assert.equal(result.status, 'second up failed')
})

test('runs indexes built CONCURRENTLY and files with their own transaction', async () => {
  const results = await check([
    migration('1_a', 'BEGIN; CREATE TABLE a (id int); COMMIT;', 'BEGIN; DROP TABLE a; COMMIT;'),
    migration('2_i', 'CREATE INDEX CONCURRENTLY i ON a (id); CREATE INDEX CONCURRENTLY j ON a (id)', 'DROP INDEX CONCURRENTLY i; DROP INDEX j'),
  ])
  assert.deepEqual(results.map((r) => r.status), ['ok', 'ok'])
})

test('from skips the check of earlier migrations but still applies them', async () => {
  const bad = migration('2_bad', 'ALTER TABLE users ADD x int', 'ALTER TABLE users DROP COLUMN y')
  const good = migration('3_good', 'ALTER TABLE users DROP COLUMN x', 'ALTER TABLE users ADD x int')
  const results = await check([users, bad, good], { from: '3' })
  assert.deepEqual(results.map((r) => [r.name, r.status]), [['3_good', 'ok']])
  await assert.rejects(check([users], { from: '7' }), /No migration has the version 7/)
})

test('stops when an up migration does not run, unless setup provides what it needs', async () => {
  const grant = migration('1_grant', 'CREATE TABLE a (id int); GRANT SELECT ON a TO app', 'DROP TABLE a')
  await assert.rejects(check([grant]), (error) => error instanceof MigrationError && /1_grant.*role "app"/.test(error.message))
  const [result] = await check([grant], { setup: 'CREATE ROLE app' })
  assert.equal(result.status, 'ok')
})
