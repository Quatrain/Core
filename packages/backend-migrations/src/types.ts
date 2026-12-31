/**
 * Diagnostic finding codes emitted by the migration engine.
 *
 * - `M011`: migrations directory or file cannot be read
 * - `M012`: a loader failed to accept or load a file
 * - `M013`: an applied migration started but did not complete
 * - `M014`: a target session could not be opened
 * - `M015`: releasing a migration lock failed
 * - `M016`: a pending migration is older than the highest applied version on its target
 * - `M017`: a pending migration was skipped during dry-run mode
 * - `M018`: an applied migration row has no recorded checksum
 */
export type FindingCode =
   | 'M001'
   | 'M002'
   | 'M003'
   | 'M004'
   | 'M005'
   | 'M006'
   | 'M007'
   | 'M008'
   | 'M009'
   | 'M010'
   | 'M011'
   | 'M012'
   | 'M013'
   | 'M014'
   | 'M015'
   | 'M016'
   | 'M017'
   | 'M018'

/**
 * Logger interface exposed to migration execution contexts.
 */
export interface MigrationLoggerInterface {
   /** Log a debug message. */
   debug(...a: unknown[]): void
   /** Log an informational message. */
   info(...a: unknown[]): void
   /** Log a warning message. */
   warn(...a: unknown[]): void
   /** Log an error message. */
   error(...a: unknown[]): void
}

/**
 * Execution context passed to a migration's `up` method.
 */
export interface MigrationContextInterface {
   /** Active session on the target backend. */
   session: MigrationSessionInterface
   /** Opaque backend handle exposed by the target. */
   backend: unknown
   /** Scoped migration logger. */
   logger: MigrationLoggerInterface
   /** Whether the runner is executing in dry-run mode. */
   dryRun: boolean
}

/**
 * Backend-agnostic migration unit loaded from a migration file.
 */
export interface MigrationInterface {
   /** 14-digit migration version identifier. */
   version: string
   /** Human-readable migration name. */
   name: string
   /** Migration kind determined by its loader. */
   kind: string
   /** Optional target alias override; defaults to the registered default target. */
   target?: string
   /** Normalized SHA-256 hex checksum of the migration source. */
   checksum: string
   /** Whether the target should execute this migration inside a transaction. */
   transactional: boolean
   /** Whether the migration supports execution in dry-run mode. */
   supportsDryRun?: boolean
   /**
    * Executes the migration against the provided context.
    *
    * @param context - Execution context for the target session.
    */
   up(context: MigrationContextInterface): Promise<void>
}

/**
 * Pluggable loader capable of recognizing and parsing migration files.
 */
export interface MigrationLoaderInterface {
   /**
    * Determines whether this loader handles the given migration file name.
    *
    * @param path - File name relative to the migrations directory.
    * @returns True if this loader accepts the file.
    */
   accepts(path: string): boolean
   /**
    * Loads and parses a migration file into a `MigrationInterface`.
    *
    * @param path - File name relative to the migrations directory.
    * @param content - Raw file bytes.
    * @returns Parsed migration definition.
    */
   load(path: string, content: Uint8Array): Promise<MigrationInterface>
}

/**
 * Record of a migration previously applied on a target.
 */
export interface AppliedMigrationInterface {
   /** 14-digit migration version identifier. */
   version: string
   /** Optional recorded migration name. */
   name?: string
   /** Optional recorded migration kind. */
   kind?: string
   /** Optional recorded checksum; omitted rows never trigger a mismatch. */
   checksum?: string
   /** Optional ISO-8601 timestamp when the migration was recorded. */
   appliedAt?: string
   /** Optional execution status; missing means `'done'` for rows written by older runners. */
   status?: 'started' | 'done'
}

/**
 * Options passed to `MigrationSessionInterface.applyAndRecord` and `MigrationSessionInterface.dryRun`.
 */
export interface ApplyOptionsInterface {
   /** Whether the migration is being applied in dry-run mode. */
   dryRun: boolean
   /** Execution context passed to `migration.up`. */
   context: MigrationContextInterface
}

/**
 * Outcome returned by `MigrationSessionInterface.applyAndRecord` and `MigrationSessionInterface.dryRun`.
 */
export interface ApplyReportInterface {
   /** Execution duration in milliseconds. */
   durationMs: number
   /** List of recovered identifiers or notes produced during application. */
   recovered: string[]
}

/**
 * Active session opened on a migration target for locking, tracking, and applying migrations.
 */
export interface MigrationSessionInterface {
   /**
    * Acquires an exclusive migration lock.
    *
    * @param key - Lock identifier.
    * @param timeoutMs - Maximum time in milliseconds to wait for the lock.
    */
   lock(key: string, timeoutMs: number): Promise<void>
   /**
    * Releases a previously acquired migration lock.
    *
    * @param key - Lock identifier.
    */
   unlock(key: string): Promise<void>
   /**
    * Ensures the tracking store exists on the target.
    */
   ensureTracking(): Promise<void>
   /**
    * Retrieves all migrations already recorded on this target.
    *
    * @returns List of applied migration records.
    */
   applied(): Promise<AppliedMigrationInterface[]>
   /**
    * Applies a migration and records it.
    * - transactional migration: the target runs `up()` and writes the tracking record in the SAME
    *   transaction; if either fails, nothing is applied and nothing is recorded;
    * - non-transactional migration: the target first records the migration with status 'started',
    *   runs `up()`, then marks the record 'done'. A failure leaves the 'started' record.
    *
    * @param migration - Migration to execute and record.
    * @param options - Application options and context.
    * @returns Application report including duration and recovery details.
    */
   applyAndRecord(
      migration: MigrationInterface,
      options: ApplyOptionsInterface
   ): Promise<ApplyReportInterface>
   /**
    * Exercises a migration in dry-run mode without recording it.
    * Used only for migrations with `supportsDryRun === true`.
    *
    * @param migration - Migration to exercise in dry-run mode.
    * @param options - Application options and context.
    * @returns Application report including duration and recovery details.
    */
   dryRun(
      migration: MigrationInterface,
      options: ApplyOptionsInterface
   ): Promise<ApplyReportInterface>
}

/**
 * Session able to run a whole SQL script (split and executed by the target).
 */
export interface SqlScriptSessionInterface {
   /**
    * Splits and executes a SQL script on the active session.
    *
    * @param sql - Raw SQL script text.
    */
   runScript(sql: string): Promise<void>
}

/**
 * Type guard identifying a session implementing {@link SqlScriptSessionInterface}.
 *
 * @param session - Unknown value to inspect.
 * @returns True when `session` is a non-null object with a `runScript` method.
 */
export function isSqlScriptSession(
   session: unknown
): session is SqlScriptSessionInterface {
   return (
      typeof session === 'object' &&
      session !== null &&
      typeof Reflect.get(session, 'runScript') === 'function'
   )
}

/**
 * Backend-agnostic migration target capable of opening sessions.
 */
export interface MigrationTargetInterface {
   /** Optional opaque backend instance forwarded to migration contexts. */
   readonly backend?: unknown
   /**
    * Opens a session, executes `fn`, and releases session resources upon completion.
    *
    * @param fn - Callback receiving the opened session.
    * @returns Result returned by `fn`.
    */
   withSession<T>(
      fn: (session: MigrationSessionInterface) => Promise<T>
   ): Promise<T>
}

/**
 * Diagnostic finding emitted during discovery, planning, or execution.
 */
export interface FindingInterface {
   /** Finding diagnostic code. */
   code: FindingCode
   /** Severity level of the finding. */
   level: 'error' | 'warning' | 'info'
   /** Human-readable description of the finding. */
   message: string
   /** Optional migration version associated with the finding. */
   version?: string
   /** Optional file name associated with the finding. */
   file?: string
}

/**
 * Configuration options for `MigrationRunner.run`.
 */
export interface RunOptionsInterface {
   /** Directory containing migration files. */
   directory: string
   /** When true, plans without recording and only runs dry-run-capable migrations. */
   dryRun?: boolean
   /** When true, checksum mismatches on applied migrations become warnings instead of errors. */
   allowChanged?: boolean
   /** Maximum time in milliseconds to wait for each target lock. */
   lockTimeoutMs?: number
   /** Exclusive lock key used across target sessions. */
   lockKey?: string
}

/**
 * Structured report returned by `MigrationRunner.run`.
 */
export interface RunReportInterface {
   /** Exit status code: 0 on success, 1 on runtime/validation error, 2 on discovery/config error. */
   exitCode: 0 | 1 | 2
   /** Diagnostic findings collected during the run. */
   findings: FindingInterface[]
   /** Pending migration versions identified at plan time, in execution order. */
   planned: string[]
   /** Migration versions applied and recorded during this run. */
   applied: string[]
}
