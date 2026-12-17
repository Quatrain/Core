import { discoverMigrations } from './discover'
import { Migration } from './Migration'
import { MigrationError } from './MigrationError'
import type {
   AppliedMigrationInterface,
   FindingInterface,
   MigrationContextInterface,
   MigrationInterface,
   MigrationLoggerInterface,
   MigrationSessionInterface,
   MigrationTargetInterface,
   RunOptionsInterface,
   RunReportInterface,
} from './types'

const DEFAULT_LOCK_TIMEOUT_MS = 300000
const DEFAULT_LOCK_KEY = 'quatrain.migration'

const extractErrorDetails = (
   err: unknown
): { code?: string; message: string } => {
   let code: string | undefined
   if (typeof err === 'object' && err !== null && 'code' in err) {
      const candidate = (err as { code?: unknown }).code
      if (typeof candidate === 'string' && candidate.length > 0) {
         code = candidate
      }
   }
   const message = err instanceof Error ? err.message : String(err)
   return { code, message }
}

const createContextLogger = (): MigrationLoggerInterface => ({
   debug(...args: unknown[]): void {
      Migration.debug(...args)
   },
   info(...args: unknown[]): void {
      Migration.info(...args)
   },
   warn(...args: unknown[]): void {
      Migration.warn(...args)
   },
   error(...args: unknown[]): void {
      Migration.error(...args)
   },
})

const openSessions = async <T>(
   targets: MigrationTargetInterface[],
   fn: (sessions: Map<MigrationTargetInterface, MigrationSessionInterface>) => Promise<T>
): Promise<T> => {
   const sessions = new Map<MigrationTargetInterface, MigrationSessionInterface>()

   const openNext = async (index: number): Promise<T> => {
      if (index >= targets.length) {
         return fn(sessions)
      }
      const target = targets[index]
      return target.withSession(async (session) => {
         sessions.set(target, session)
         return openNext(index + 1)
      })
   }

   return openNext(0)
}

/**
 * Backend-agnostic migration runner that discovers, plans, locks, and applies migrations
 * across one or more registered targets.
 */
export class MigrationRunner {
   /**
    * Executes a migration run against the configured directory and targets.
    * Never throws for handled discovery, locking, tracking, or execution failures;
    * instead returns a structured `RunReportInterface`.
    *
    * @param options - Runner options including directory, dry-run, and locking settings.
    * @returns Structured run report with exit code, findings, planned versions, and applied versions.
    */
   async run(options: RunOptionsInterface): Promise<RunReportInterface> {
      const dryRun = options.dryRun ?? false
      const allowChanged = options.allowChanged ?? false
      const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
      const lockKey = options.lockKey ?? DEFAULT_LOCK_KEY

      const { migrations, findings } = await discoverMigrations(
         options.directory
      )
      if (findings.some((finding) => finding.level === 'error')) {
         return { exitCode: 2, findings, planned: [], applied: [] }
      }

      const targetOf = new Map<MigrationInterface, MigrationTargetInterface>()
      const distinctTargets: MigrationTargetInterface[] = []

      for (const migration of migrations) {
         try {
            const target = Migration.getTarget(migration.target)
            targetOf.set(migration, target)
            if (!distinctTargets.includes(target)) {
               distinctTargets.push(target)
            }
         } catch (err) {
            if (err instanceof MigrationError && err.code === 'M006') {
               findings.push({
                  code: 'M006',
                  level: 'error',
                  version: migration.version,
                  message: err.message,
               })
               return { exitCode: 2, findings, planned: [], applied: [] }
            }
            const details = extractErrorDetails(err)
            findings.push({
               code: 'M006',
               level: 'error',
               version: migration.version,
               message: details.message,
            })
            return { exitCode: 2, findings, planned: [], applied: [] }
         }
      }

      if (distinctTargets.length === 0 && Migration.defaultTarget !== '') {
         try {
            distinctTargets.push(Migration.getTarget())
         } catch (err) {
            const details = extractErrorDetails(err)
            findings.push({
               code: 'M006',
               level: 'error',
               message: details.message,
            })
            return { exitCode: 2, findings, planned: [], applied: [] }
         }
      }

      if (distinctTargets.length === 0) {
         return { exitCode: 0, findings, planned: [], applied: [] }
      }

      return openSessions(distinctTargets, async (sessions) => {
         const lockedSessions: MigrationSessionInterface[] = []

         try {
            for (const target of distinctTargets) {
               const session = sessions.get(target)
               if (!session) {
                  continue
               }
               try {
                  await session.lock(lockKey, lockTimeoutMs)
                  lockedSessions.push(session)
               } catch (err) {
                  const details = extractErrorDetails(err)
                  findings.push({
                     code: 'M008',
                     level: 'error',
                     message: details.message,
                  })
                  return { exitCode: 1, findings, planned: [], applied: [] }
               }
            }

            const appliedByTarget = new Map<
               MigrationTargetInterface,
               AppliedMigrationInterface[]
            >()

            for (const target of distinctTargets) {
               const session = sessions.get(target)
               if (!session) {
                  continue
               }
               try {
                  await session.ensureTracking()
                  const appliedRows = await session.applied()
                  appliedByTarget.set(target, appliedRows)
               } catch (err) {
                  const details = extractErrorDetails(err)
                  findings.push({
                     code: 'M010',
                     level: 'error',
                     message: details.message,
                  })
                  return { exitCode: 1, findings, planned: [], applied: [] }
               }
            }

            const appliedVersionsByTarget = new Map<
               MigrationTargetInterface,
               Set<string>
            >()

            for (const target of distinctTargets) {
               const targetMigrations = migrations.filter(
                  (m) => targetOf.get(m) === target
               )
               const fileByVersion = new Map<string, MigrationInterface>()
               for (const migration of targetMigrations) {
                  fileByVersion.set(migration.version, migration)
               }

               const appliedRows = appliedByTarget.get(target) ?? []
               const appliedVersions = new Set<string>()

               for (const row of appliedRows) {
                  appliedVersions.add(row.version)
                  const fileMigration = fileByVersion.get(row.version)
                  if (!fileMigration) {
                     findings.push({
                        code: 'M003',
                        level: 'warning',
                        version: row.version,
                        message: `Applied migration '${row.version}' is missing from directory`,
                     })
                     continue
                  }
                  if (
                     row.checksum !== undefined &&
                     row.checksum !== '' &&
                     row.checksum !== fileMigration.checksum
                  ) {
                     findings.push({
                        code: 'M002',
                        level: allowChanged ? 'warning' : 'error',
                        version: row.version,
                        message: `Checksum mismatch for applied migration '${row.version}' (${fileMigration.name})`,
                     })
                  }
               }

               appliedVersionsByTarget.set(target, appliedVersions)
            }

            const pending = migrations.filter((migration) => {
               const target = targetOf.get(migration)
               if (!target) {
                  return false
               }
               const appliedVersions = appliedVersionsByTarget.get(target)
               return !appliedVersions || !appliedVersions.has(migration.version)
            })
            const planned = pending.map((migration) => migration.version)

            if (findings.some((finding) => finding.level === 'error')) {
               return { exitCode: 1, findings, planned, applied: [] }
            }

            const contextLogger = createContextLogger()

            if (dryRun) {
               for (const migration of pending) {
                  if (migration.supportsDryRun !== true) {
                     continue
                  }
                  const target = targetOf.get(migration)
                  const session = target ? sessions.get(target) : undefined
                  if (!target || !session) {
                     continue
                  }
                  const context: MigrationContextInterface = {
                     session,
                     backend: target.backend,
                     logger: contextLogger,
                     dryRun: true,
                  }
                  try {
                     await session.apply(migration, { dryRun: true, context })
                  } catch (err) {
                     const details = extractErrorDetails(err)
                     const message = details.code
                        ? `${details.code}: ${details.message}`
                        : details.message
                     findings.push({
                        code: 'M001',
                        level: 'error',
                        version: migration.version,
                        message,
                     })
                     Migration.error(
                        `Migration ${migration.version} (${migration.name}) dry-run failed${details.code ? ` (${details.code})` : ''}`
                     )
                     return { exitCode: 1, findings, planned, applied: [] }
                  }
               }
               const hasError = findings.some(
                  (finding) => finding.level === 'error'
               )
               return {
                  exitCode: hasError ? 1 : 0,
                  findings,
                  planned,
                  applied: [],
               }
            }

            const applied: string[] = []
            for (const migration of pending) {
               const target = targetOf.get(migration)
               const session = target ? sessions.get(target) : undefined
               if (!target || !session) {
                  continue
               }
               const context: MigrationContextInterface = {
                  session,
                  backend: target.backend,
                  logger: contextLogger,
                  dryRun: false,
               }
               try {
                  const report = await session.apply(migration, {
                     dryRun: false,
                     context,
                  })
                  await session.record(migration, report)
                  applied.push(migration.version)
                  Migration.info(
                     `Migration ${migration.version} (${migration.name}) applied in ${report.durationMs}ms (recovered: ${report.recovered.length})`
                  )
               } catch (err) {
                  const details = extractErrorDetails(err)
                  const message = details.code
                     ? `${details.code}: ${details.message}`
                     : details.message
                  findings.push({
                     code: 'M001',
                     level: 'error',
                     version: migration.version,
                     message,
                  })
                  Migration.error(
                     `Migration ${migration.version} (${migration.name}) failed${details.code ? ` (${details.code})` : ''}`
                  )
                  return { exitCode: 1, findings, planned, applied }
               }
            }

            return { exitCode: 0, findings, planned, applied }
         } finally {
            for (const session of lockedSessions) {
               try {
                  await session.unlock(lockKey)
               } catch (unlockErr) {
                  const details = extractErrorDetails(unlockErr)
                  Migration.warn(
                     `Failed to unlock migration lock '${lockKey}': ${details.message}`
                  )
               }
            }
         }
      })
   }
}
