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
- File names are `<14-digit version>_<name>.<ext>`; the extension selects the loader.
- `MigrationRunner.run()` discovers, locks every target, plans, applies in version order, records
  and unlocks. It returns a report (`exitCode` 0/1/2, `findings`, `planned`, `applied`) instead of
  throwing.
- A tracking store that cannot be read stops the run (`M010`): it is never treated as empty.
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

| Code | Meaning |
|---|---|
| M001 | migration failed; later migrations are not applied |
| M002 | applied migration changed (error, or warning with `allowChanged`) |
| M003 | applied version has no file (warning) |
| M006 | unknown target |
| M007 | no loader for a file |
| M008 | lock not acquired within `lockTimeoutMs` |
| M009 | version is not 14 digits, or duplicated |
| M010 | tracking store cannot be read |
| M011 | migrations directory cannot be read |
| M012 | a loader failed to load a file |

### Migrating from v1

v1 had no lock, logged through `console`, and `executed()` returned `[]` on any read error, which
could replay every migration. v2 removes `MigrationManager`, `QuatrainMigrationStorage`,
`MigrationRecord`, rollbacks and the schema snapshot and diff. Write forward migrations only;
SQL and code loaders (#121) and the Postgres target (#122) follow.

## HOWTO / Usage Examples

```typescript
import { MigrationManager } from '@quatrain/backend-migrations'

const manager = new MigrationManager('./migrations')
await manager.run()
```

## Conventions & Technical Details

- Follows the standard Quatrain architecture patterns.
- Ensure proper configuration before usage.
- See the root monorepo documentation for more details on building and testing this package.
