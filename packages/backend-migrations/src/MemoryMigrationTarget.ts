import { MigrationError } from './MigrationError'
import type {
   AppliedMigrationInterface,
   ApplyOptionsInterface,
   ApplyReportInterface,
   MigrationInterface,
   MigrationSessionInterface,
   MigrationTargetInterface,
} from './types'

/**
 * Options for instantiating `MemoryMigrationTarget`.
 */
export interface MemoryMigrationTargetOptionsInterface {
   /** Optional opaque backend handle exposed on the target. */
   backend?: unknown
}

const sleepMs = (ms: number): Promise<void> =>
   new Promise((resolve) => setTimeout(resolve, ms))

/**
 * In-memory migration target for unit tests and examples.
 * Tracks mutable state, recorded migrations, lock counters, and injectable failure hooks.
 */
export class MemoryMigrationTarget implements MigrationTargetInterface {
   /** Optional opaque backend handle forwarded to migration contexts. */
   public readonly backend?: unknown
   /** Mutable in-memory state manipulated by test migrations. */
   public state: Record<string, unknown> = {}
   /** Recorded applied migrations. */
   public records: AppliedMigrationInterface[] = []
   /** Optional error thrown by `applied()` when set. */
   public failApplied?: Error
   /** Optional lock key currently held by another owner, causing `lock()` to wait and time out. */
   public lockHeldBy?: string
   /** Number of successful `lock()` acquisitions. */
   public lockCalls = 0
   /** Number of `unlock()` calls. */
   public unlockCalls = 0

   /**
    * Creates a new in-memory migration target.
    *
    * @param options - Optional configuration containing a backend handle.
    */
   constructor(options?: MemoryMigrationTargetOptionsInterface) {
      this.backend = options?.backend
   }

   /**
    * Opens an in-memory migration session and passes it to `fn`.
    *
    * @param fn - Callback receiving the session.
    * @returns Value returned by `fn`.
    */
   async withSession<T>(
      fn: (session: MigrationSessionInterface) => Promise<T>
   ): Promise<T> {
      const target = this
      const session: MigrationSessionInterface = {
         async lock(key: string, timeoutMs: number): Promise<void> {
            const deadline = Date.now() + timeoutMs
            while (target.lockHeldBy === key) {
               if (Date.now() >= deadline) {
                  throw new MigrationError(
                     'M008',
                     `Migration lock '${key}' could not be acquired within ${timeoutMs}ms`
                  )
               }
               await sleepMs(10)
            }
            target.lockCalls += 1
         },
         async unlock(_key: string): Promise<void> {
            target.unlockCalls += 1
         },
         async ensureTracking(): Promise<void> {
            return undefined
         },
         async applied(): Promise<AppliedMigrationInterface[]> {
            if (target.failApplied) {
               throw target.failApplied
            }
            return [...target.records]
         },
         async apply(
            migration: MigrationInterface,
            options: ApplyOptionsInterface
         ): Promise<ApplyReportInterface> {
            const startedAt = Date.now()
            const snapshot = migration.transactional
               ? structuredClone(target.state)
               : undefined
            try {
               await migration.up(options.context)
            } catch (err) {
               if (migration.transactional && snapshot !== undefined) {
                  target.state = snapshot
               }
               throw err
            }
            return {
               durationMs: Date.now() - startedAt,
               recovered: [],
            }
         },
         async record(
            migration: MigrationInterface,
            _report: ApplyReportInterface
         ): Promise<void> {
            target.records.push({
               version: migration.version,
               name: migration.name,
               kind: migration.kind,
               checksum: migration.checksum,
               appliedAt: new Date().toISOString(),
            })
         },
      }

      return fn(session)
   }
}
