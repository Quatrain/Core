/**
 * Diagnostic finding codes emitted by the migration engine.
 *
 * - `M011`: migrations directory cannot be read
 * - `M012`: a loader failed to load a file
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
}

/**
 * Options passed to `MigrationSessionInterface.apply`.
 */
export interface ApplyOptionsInterface {
   /** Whether the migration is being applied in dry-run mode. */
   dryRun: boolean
   /** Execution context passed to `migration.up`. */
   context: MigrationContextInterface
}

/**
 * Outcome returned by `MigrationSessionInterface.apply`.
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
    * Applies a single migration within this session.
    *
    * @param migration - Migration to execute.
    * @param options - Application options and context.
    * @returns Application report including duration and recovery details.
    */
   apply(
      migration: MigrationInterface,
      options: ApplyOptionsInterface
   ): Promise<ApplyReportInterface>
   /**
    * Records a successfully applied migration in the tracking store.
    *
    * @param migration - Applied migration definition.
    * @param report - Report returned by `apply`.
    */
   record(
      migration: MigrationInterface,
      report: ApplyReportInterface
   ): Promise<void>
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
