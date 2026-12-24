# @quatrain/backend-postgres

A backend adapter for PostgreSQL. This package is optimized for use with Supabase but works with any standard PostgreSQL database.

## Features

- Implements the `@quatrain/backend` abstract adapter.
- Full SQL support for complex queries, transactions, and joins.
- Uses the `pg` (node-postgres) library for high performance.
- Includes scripts and guidance for setting up the required database schema.

## Installation

```bash
npm install @quatrain/backend-postgres pg
```

## Usage

```typescript
import { Backend } from '@quatrain/backend'
import { PostgresAdapter } from '@quatrain/backend-postgres'

const adapter = new PostgresAdapter({ config: { connectionString: '...' } })
Backend.addAdapter(adapter, 'default', true)
```

## Timezone Handling

All `TIMESTAMP WITHOUT TIME ZONE` values are interpreted as UTC. The adapter configures the `pg` driver's type parsers to return timestamps as ISO8601 strings with the `Z` suffix, ensuring consistent timezone handling regardless of the server's local timezone.

This means:

- Timestamps stored in the database (e.g., `2026-02-06 08:24:06.034`) are treated as UTC
- The adapter returns them as `2026-02-06T08:24:06.034Z` for proper parsing
- Frontend applications can then convert to the user's local timezone for display

## Dedicated Sessions (`withSession`)

Use `adapter.withSession(fn)` when a unit of work needs a single pinned PostgreSQL connection across multiple statements (such as explicit multi-step transactions, temporary tables, or session-level advisory locks):

```typescript
const count = await adapter.withSession(async (session) => {
   await session.query('BEGIN')
   await session.query('INSERT INTO widgets (name) VALUES ($1)', ['acme-widget'])
   await session.query('COMMIT')
   const res = await session.query('SELECT COUNT(*)::int AS count FROM widgets')
   return res.rows[0].count
})
```

- If `config.sessionSettings` is configured, its settings are applied once at session start.
- Session settings are a snapshot taken at session start; a query rejects if the provider's result changes during the session (open a new session per owner).
- After the callback finishes (whether it resolves or throws), the adapter runs `ROLLBACK` and `DISCARD ALL` before returning the connection to the pool (or destroys the connection if cleanup fails).
- `DISCARD ALL` at the end releases session advisory locks, so an abandoned lock never stays in the pool.
- Await every `session.query`: a query not awaited before the callback returns can race the cleanup.
- Nested `withSession` calls take another pool connection: with a small `max`, nesting can exhaust the pool until acquisition times out.
- A connection error during the session marks it broken; the connection is destroyed, never returned to the pool.
- Calling `session.query` after the callback has settled rejects with a `BackendError`.

## Row isolation (multi-tenant data)

The adapter can restrict each statement to the rows of one owner — typically a tenant — with
PostgreSQL row-level security, so a forgotten filter cannot leak another owner's data.

- `config.sessionSettings`: a function called before each statement and returning settings such as
  `{ 'app.tenant': '…' }`, or `undefined`. They are applied for one transaction only, so pooled
  connections never keep them.
- `rowIsolationSql(table, options?)`: DDL that enables and forces row-level security on a table and
  compares its owner column (default `tenant`) with the setting (default `app.tenant`).
- `assertRowSecurityRole(adapter)`: start-up check that the role does not bypass policies.

Without an owner, protected tables look empty and refuse writes. Limits to know:

- superusers and roles with `BYPASSRLS` ignore every policy: connect the application with an
  ordinary role and keep the owner role for migrations;
- such a role cannot create tables, so the adapter's automatic table creation does not apply:
  create the tables (and those their object properties refer to, e.g. the users table) with
  migrations, and grant the role `SELECT` on the referred tables;
- each statement then costs a transaction (three extra round trips).

See the [How-To Guide](HOWTO.md#row-isolation).

## Migration target

`PostgresMigrationTarget` implements `MigrationTargetInterface` from `@quatrain/backend-migrations` on top of `adapter.withSession(..., { discard: true })`:

```typescript
import { Migration, MigrationRunner } from '@quatrain/backend-migrations'
import { PostgresAdapter, PostgresMigrationTarget } from '@quatrain/backend-postgres'

const adapter = new PostgresAdapter({ config: { connectionString: '...' } })
const target = new PostgresMigrationTarget({
   adapter,
   profile: 'default', // or 'supabase'
   recover: 'none', // 'none' | 'existing-objects'
   storeStatements: false, // supabase profile only
})

Migration.addTarget(target, 'primary')
const report = await new MigrationRunner().run({ directory: './migrations' })
```

- **Discarded session connections**: `PostgresMigrationTarget.withSession` always passes `{ discard: true }` to `PostgresAdapter.withSession`, so the underlying PostgreSQL client is destroyed on release (whether the run succeeds or fails) and no session-level state (advisory locks, `SET` parameters, temp tables) can survive a run.
- **Tracking profiles**:
  - `default` uses `public.schema_migrations` (`version`, `name`, `kind`, `checksum`, `status`, `applied_at`, `duration_ms`, `recovered`).
  - `supabase` uses `supabase_migrations.schema_migrations`, preserves existing columns, adds only missing ones, writes an empty `statements` array by default (`storeStatements: false`), and emits `NOTIFY pgrst, 'reload schema'` after each committed migration (post-commit `NOTIFY` failures are logged as warnings and do not fail the migration). When `storeStatements: true`, split SQL statements are stored with literals after `PASSWORD` / `ENCRYPTED PASSWORD` replaced by `'[redacted]'` (falling back to `'[redacted statement]'` if a `PASSWORD` keyword cannot be cleanly redacted).
  - Override the schema or table with `tracking: { schema, table }` (validated lowercase SQL identifiers).
- **Advisory lock & pooler detection**: the lock follows the tracking table using the fixed resource `'quatrain.migration:' + schema + '.' + table` (ignoring the runner's `key` argument). After acquiring `pg_try_advisory_lock(hashtext($1))`, the target verifies that `pg_backend_pid()` stays stable across queries and that the exact advisory lock is visible in `pg_locks` (`objsubid = 1` and `((classid::bigint << 32) | objid::bigint) = hashtext($1)::bigint`). Connections routed through a transaction pooler attempt a best-effort unlock and fail with `M004` (exit code 2); use a direct connection for migrations. `unlock` checks the boolean return value of `pg_advisory_unlock` and throws `M015` if the lock was not held.
- **SQL and code migrations**: every migration runs through `up(context)`. `PostgresMigrationSessionInterface` implements both `SqlScriptSessionInterface` (`runScript(sql)`) and `query(sql, params)`. A SQL loader passes the raw script to the target from `up(context)`:
  ```typescript
  import { isSqlScriptSession, type MigrationContextInterface } from '@quatrain/backend-migrations'

  async function up(context: MigrationContextInterface): Promise<void> {
     if (!isSqlScriptSession(context.session)) {
        throw new Error('no script session')
     }
     await context.session.runScript(sql)
  }
  ```
  The target splits the script with a PostgreSQL-aware lexer (`splitSqlStatements`) and executes statements in the active mode (`normal`, `recovery`, or `autocommit`). Code migrations can use `(context.session as PostgresMigrationSessionInterface).query` directly. Transaction control statements (`BEGIN`, `START`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE TRANSACTION`, `COMMIT PREPARED`, `ROLLBACK PREPARED`) are refused with `M006` before any statement runs in both `runScript` and `session.query`. Transactional migrations wrap execution and tracking in one transaction; non-transactional migrations (e.g. `CREATE INDEX CONCURRENTLY`) record `started` before running, update to `done` on completion, and are skipped in `dryRun` even if `supportsDryRun` is set.
- **Recovery mode**: when `recover` is `'existing-objects'`, a failed transactional SQL migration (`kind === 'sql'`) whose first failure SQLSTATE is one of `42P07`, `42701`, `42710`, `42P06`, or `42723` replays once statement by statement using savepoints and records `statement <n> skipped (<SQLSTATE>)` without ever logging statement text. Non-recoverable SQLSTATEs and code migrations are never replayed.
- **Limits**: the pooler check is a best-effort probe (a pooler that happens to keep the same
  server connection passes it); configure migrations with a direct connection anyway. Even with
  `storeStatements: true` redacting `PASSWORD` / `ENCRYPTED PASSWORD` literals, keep secrets out
  of migration SQL or leave `storeStatements` at its default (`false`).

## Documentation

For concrete examples and usage guides, please refer to the [How-To Guide](HOWTO.md).

## License

AGPL-3.0-only
