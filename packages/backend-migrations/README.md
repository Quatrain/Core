# @quatrain/backend-migrations

Database migration management tool for Quatrain backends.

## Purpose

This package is part of the Quatrain Core monorepo. It provides a system to generate, manage, and run database migrations across different backend adapters supported by Quatrain.

## Version 2 engine (RFC-002, in progress)

Version 2 replaces the umzug-based `MigrationManager` with a backend-agnostic engine
([RFC-002](https://git.qtrn.io/quatrain/core/wiki/RFC-002-migration)). The v1 API below is still
exported until the next major release removes it.

- **Loaders** turn files into migrations (`Migration.addLoader(loader)`); **targets** are the
  backends that track, lock and apply them (`Migration.addTarget(target, alias, setDefault)`).
- File names are `<14-digit version>_<name>.<ext>`; the extension selects the loader, and the
  returned migration's `version` and `name` must match the file name.
- `MigrationRunner.run()` discovers, opens and locks targets in sorted alias order, plans, applies
  and records in version order via `session.applyAndRecord()`, and unlocks. It returns a report
  (`exitCode` 0/1/2, `findings`, `planned`, `applied`) instead of throwing.
- `applyAndRecord()` executes transactional migrations atomically with their tracking record (if
  either fails, neither takes effect); for non-transactional migrations, it writes a `'started'`
  record first and marks it `'done'` on completion. Dry runs use `session.dryRun()` for migrations
  with `supportsDryRun` and never record.
- A tracking store that cannot be read stops the run (`M010`, exit 2): it is never treated as empty.
- Error messages from external targets, loaders, and migrations are sanitized via `sanitizeMessage`
  before appearing in findings or logs.
- `MemoryMigrationTarget` is an in-memory target for tests and examples.

```typescript
import { Migration, MigrationRunner, MemoryMigrationTarget } from '@quatrain/backend-migrations'

Migration.addLoader(myLoader)
Migration.addTarget(new MemoryMigrationTarget(), 'default')

const report = await new MigrationRunner().run({ directory: './migrations', dryRun: true })
if (report.exitCode !== 0) {
   // report.findings: [{ code: 'M002', level: 'error', version: '20261216000000', message: '…' }]
}
```

### Loaders

Register the built-in SQL and code loaders before running `MigrationRunner`:

```typescript
import * as path from 'node:path'
import {
   CodeMigrationLoader,
   Migration,
   MigrationRunner,
   SqlMigrationLoader,
} from '@quatrain/backend-migrations'

const migrationsDir = path.resolve('./migrations')

Migration.addLoader(new SqlMigrationLoader())
Migration.addLoader(new CodeMigrationLoader({ directory: migrationsDir }))

const report = await new MigrationRunner().run({ directory: migrationsDir })
```

- **File naming**: `<14-digit version>_<name>.<ext>`, for example `20261216000001_create_widgets.sql`,
  `20261216000002_index_widgets.notx.sql`, or `20261216000003_seed_widgets.mjs`. `SqlMigrationLoader`
  accepts lowercase `.sql` files (including `.notx.sql`); `CodeMigrationLoader` accepts `.js`, `.cjs`,
  and `.mjs` by default and always rejects `.d.ts` declaration files.
- **No-transaction marker (SQL)**: SQL migrations run inside a transaction by default. To opt out
  (e.g. for `CREATE INDEX CONCURRENTLY`), either use the `.notx.sql` suffix or put
  `-- migration: no-transaction` on the first line of the file (optional UTF-8 BOM, leading/trailing
  whitespace, and case are ignored). Both forms are equivalent.
- **Code module shape**: A code migration exports either a default object or named exports with an
  `up(context)` function and optional `transactional` (boolean, default `true`), `target` (string),
  and `supportsDryRun` (boolean):

```typescript
import type { MigrationContextInterface } from '@quatrain/backend-migrations'

export const transactional = true
export const supportsDryRun = true

export async function up(context: MigrationContextInterface): Promise<void> {
   if (context.dryRun) {
      context.logger.info('Would backfill acme widgets')
      return
   }
   // apply changes using context.backend or context.session
}
```

- **Dry-run rule**: During `dryRun: true`, code migrations execute only when `supportsDryRun` is
  `true` (otherwise they are skipped with `M017`). SQL migrations never set `supportsDryRun` and
  are never executed in dry-run mode.
- **TypeScript (`.ts`) files**: `.ts` is not included in `CodeMigrationLoader`'s default extensions
  because standard Node.js cannot dynamically `import()` raw `.ts` files without a loader. When
  running under a TypeScript-capable runtime such as `bun` or `tsx`, opt in explicitly via
  `new CodeMigrationLoader({ directory: migrationsDir, extensions: ['.ts', '.js', '.cjs', '.mjs'] })`
  (`.d.ts` files remain excluded).

### Findings and exit codes

Exit codes: `0` on success (including warnings and info findings), `1` on runtime or validation
error, `2` on discovery, configuration, target availability, or tracking-store error.

Only messages created by the engine are shown in findings and logs; external errors show only their
class and code.

| Code | Level | Exit code | Meaning |
|---|---|---|---|
| M001 | error | 1 | migration failed; later migrations are not applied |
| M002 | error / warning | 1 / 0 | applied migration changed (error, or warning with `allowChanged`) |
| M003 | warning | 0 | applied version has no file |
| M006 | error | 2 | unknown target |
| M007 | error | 2 | no loader for a file |
| M008 | error | 1 | lock not acquired within `lockTimeoutMs` |
| M009 | error | 2 | invalid version/name, metadata mismatch, or duplicated version |
| M010 | error | 2 | tracking store cannot be read |
| M011 | error | 2 | migrations directory or file cannot be read |
| M012 | error | 2 | a loader failed to accept or load a file |
| M013 | error | 1 | migration started but did not complete; nothing applied |
| M014 | error | 2 | target is unavailable (`withSession` failed) |
| M015 | warning | 0 | releasing a migration lock failed |
| M016 | warning | 0 | pending migration is older than the highest applied version on its target |
| M017 | info | 0 | pending migration skipped in dry-run mode (no `supportsDryRun`) |
| M018 | info | 0 | applied migration row has no recorded checksum |

### Migrating from v1

v1 had no lock, logged through `console`, and `executed()` returned `[]` on any read error, which
could replay every migration. v2 removes `MigrationManager`, `QuatrainMigrationStorage`,
`MigrationRecord`, rollbacks and the schema snapshot and diff. Write forward migrations only;
SQL and code loaders (#121) and the Postgres target (#122) follow.

## HOWTO / Usage Examples — v1 (deprecated, kept while the Core Studio generator uses it)

```typescript
import { MigrationManager } from '@quatrain/backend-migrations'

const manager = new MigrationManager('./migrations')
await manager.run()
```

## Conventions & Technical Details

- Follows the standard Quatrain architecture patterns.
- Ensure proper configuration before usage.
- See the root monorepo documentation for more details on building and testing this package.
