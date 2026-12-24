# putback

Fails your pull request when a Postgres down migration would not put the schema back.

It is for teams that keep up and down migrations as SQL files. Run it in CI and you find out about a
bad rollback when the migration is written, not on the day you need it.

A common check is to run up, down and up again. That proves the SQL runs. It does not notice a
down migration that brings a column back without its index or its default. putback compares the
whole schema before and after.

There is no database to set up. Migrations run in [PGlite](https://pglite.dev), which is Postgres
compiled to WebAssembly, inside the Node process.

## Example

[CMSgov/bcda-app](https://github.com/CMSgov/bcda-app) has a migration that removes the `deleted_at`
columns. Its down migration adds the columns again and runs without an error, but the columns had
indexes. This is the first result:

```
$ putback db/migrations/bcda --from 000007
FAIL  000007_remove_deleted_at_columns  the schema did not come back
      missing    index public.idx_suppressions_deleted_at
      missing    index public.idx_suppression_files_deleted_at
      missing    index public.idx_jobs_deleted_at
      missing    index public.idx_cclf_files_deleted_at
      missing    index public.idx_acos_deleted_at
      missing    index public.idx_cclf_beneficiaries_deleted_at
      missing    index public.idx_job_keys_deleted_at
```

## Use

Needs Node 22 or newer. It is not on npm, so run it from GitHub:

```
npx --allow-git=root github:abhii04/putback db/migrations
```

npm 12 refuses to run packages from Git unless you pass `--allow-git=root`.

As a check on pull requests, in GitHub Actions:

```yaml
name: migrations
on:
  pull_request:
    paths: ['db/migrations/**']
jobs:
  putback:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npx --yes --allow-git=root github:abhii04/putback db/migrations --from 0042
```

`--from` is for projects with a history. Earlier migrations are applied but not checked, so old
mistakes do not block new work.

```
--from <version>   check this migration and later ones; earlier ones are only applied
--setup <file>     SQL to run first, for roles or tables the migrations expect
```

The exit code is 0 if every down migration works, 1 if any does not, and 2 if the check could not
finish. A migration with no down, or with only comments in it, is listed but does not fail the check.

It reads these layouts:

| Tool | Files |
|------|-------|
| golang-migrate, sqlx | `NAME.up.sql` and `NAME.down.sql` |
| diesel | `NAME/up.sql` and `NAME/down.sql` |
| dbmate, goose, sql-migrate | one `.sql` file with up and down markers |

### Differences you accept

Some things are left behind on purpose. Postgres cannot drop a value from an enum, and you may not
want a rollback to drop an extension. Say so in the down migration, using the name from the report:

```sql
-- putback: allow enum public.order_status
```

## How it works

For each migration, putback describes the schema from the Postgres catalogs, applies the up
migration, and copies the database. On the copy it runs the down migration, compares the schema with
the first description, then runs the up migration again and compares once more. Working on a copy
means that one broken down migration does not affect the check of the next.

It compares tables, columns, constraints, indexes, views, sequences, functions, triggers, policies,
rules, types, extensions, schemas and grants.

## Tried on

The Postgres migrations of eight public projects, on 24 December 2026:

| Project | Commit | Migrations | Put back | Down ran, schema differs | Down failed |
|---|---|---|---|---|---|
| CMSgov/bcda-app | `d624041` | 22 | 15 | 5 | 1 |
| hoophq/hoop | `67eb547` | 157 | 129 | 5 | 9 |
| instill-ai/model-backend | `1490240` | 16 | 6 | 4 | 3 |
| instill-ai/pipeline-backend | `bd2948d` | 50 | 24 | 6 | 1 |
| mattermost/mattermost | `2b8ad74` | 247 | 217 | 3 | 0 |
| poki/netlib | `ccf763e` | 20 | 19 | 1 | 0 |
| thoth-pub/thoth | `8681906` | 43 | 41 | 0 | 0 |
| woogles-io/liwords | `755c7ff` | 130 | 108 | 7 | 2 |

The rest have no down migration. Of the 685, 31 have a down migration that runs without an error and
leaves a different schema. Some of those are deliberate, such as an extension or an enum value left in
place. The largest folder, 247 migrations, took 77 seconds on a laptop with others running beside it.

A ninth project could not be checked: its first migration expects tables that are created elsewhere.
That is what `--setup` is for.

## Limits

- It compares the schema, not the data. A down migration that restores a dropped column cannot
  restore what was in it, and putback does not warn about that.
- SQL files only. Migrations written in Go, Python, Ruby or TypeScript are not run.
- PGlite is Postgres 19. SQL that only works on an older version will fail here, and so will
  extensions PGlite does not bundle, such as PostGIS, TimescaleDB and pgvector.
- Every migration starts with a clean session. If one file relies on a `SET search_path` in an
  earlier file, it is reported as failing.
- Column order, comments and object owners are not compared.
- `CONCURRENTLY` is removed before running, because the copy has nobody to block.

## Development

```
git clone https://github.com/abhii04/putback
cd putback
npm install
npm test
```

MIT licence.
