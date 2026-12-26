import { Backend } from '@quatrain/backend'
import {
   describeError,
   MigrationError,
   type AppliedMigrationInterface,
   type ApplyOptionsInterface,
   type ApplyReportInterface,
   type MigrationInterface,
   type MigrationSessionInterface,
   type MigrationTargetInterface,
   type SqlScriptSessionInterface,
} from '@quatrain/backend-migrations'
import type { QueryResult } from 'pg'
import { PostgresAdapter, type PostgresSessionInterface } from '../PostgresAdapter'
import {
   getPostgresTrackingProfile,
   type PostgresTrackingProfileInterface,
   type PostgresTrackingProfileName,
} from './profiles'
import {
   findUnquotedKeywordEndOffsets,
   isTransactionControlStatement,
   skipLeadingTrivia,
   splitSqlStatements,
} from './splitSqlStatements'

const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const DEFAULT_LOCK_POLL_INTERVAL_MS = 250
const UNDEFINED_TABLE_CODE = '42P01'
const EXISTING_OBJECT_CODES = new Set<string>([
   '42P07',
   '42701',
   '42710',
   '42P06',
   '42723',
])

const PASSWORD_RAW_PATTERN = /password/i
const PASSWORD_LITERAL_PATTERN =
   /\b((?:ENCRYPTED\s+)?PASSWORD\s+)(?:[Ee]'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|\$([A-Za-z_][A-Za-z0-9_]*|)\$[\s\S]*?\$\2\$)/gi
const REDACTED_LITERAL = "'[redacted]'"
const REDACTED_STATEMENT = '[redacted statement]'
const POOLER_M004_MESSAGE =
   'connection goes through a transaction pooler: session lock impossible, use a direct connection'
const STALE_LOCK_SUFFIX =
   '; the advisory lock could not be released on the server backend (check for a stale lock)'

const sleepMs = (ms: number): Promise<void> =>
   new Promise((resolve) => setTimeout(resolve, ms))

type ScriptExecutionMode = 'normal' | 'recovery' | 'autocommit'

interface ActiveScriptStateInterface {
   mode: ScriptExecutionMode
   statementCount: number
   recovered: string[]
   statements: string[]
}

/**
 * Recovery mode controlling which PostgreSQL SQLSTATE errors may be skipped during statement replay.
 */
export type PostgresRecoverMode = 'none' | 'existing-objects'

/**
 * Configuration options for {@link PostgresMigrationTarget}.
 */
export interface PostgresMigrationTargetOptionsInterface {
   /** PostgreSQL adapter used to open dedicated migration sessions. */
   adapter: PostgresAdapter
   /** Tracking profile (`'default'` or `'supabase'`). Defaults to `'default'`. */
   profile?: PostgresTrackingProfileName
   /** Optional override for the tracking schema and/or table name. */
   tracking?: { schema?: string; table?: string }
   /** Recovery strategy for pre-existing objects. Defaults to `'none'`. */
   recover?: PostgresRecoverMode
   /** Polling interval in milliseconds while waiting for the advisory lock. Defaults to `250`. */
   lockPollIntervalMs?: number
   /**
    * Whether to store split SQL statements in the tracking table's `statements` column
    * (applicable to profiles that have one, such as `'supabase'`). Defaults to `false`.
    * When `true`, string literals after `PASSWORD` / `ENCRYPTED PASSWORD` are replaced with `'[redacted]'`.
    */
   storeStatements?: boolean
}

/**
 * Migration session backed by a pinned PostgreSQL connection.
 */
export interface PostgresMigrationSessionInterface
   extends MigrationSessionInterface,
      SqlScriptSessionInterface {
   /**
    * Runs a statement on the pinned connection (for code migrations).
    *
    * @param sql - SQL statement to execute.
    * @param params - Optional positional parameter values.
    * @returns PostgreSQL query result.
    */
   query(sql: string, params?: unknown[]): Promise<QueryResult>
}

function getSqlState(err: unknown): string | undefined {
   if (typeof err !== 'object' || err === null) {
      return undefined
   }
   const code = Reflect.get(err, 'code')
   return typeof code === 'string' ? code : undefined
}

function attachStatementIndex(err: unknown, statementIndex: number): unknown {
   if (typeof err === 'object' && err !== null) {
      return Object.assign(err, { statementIndex })
   }
   return err
}

function readRowValue(row: unknown, key: string): unknown {
   if (typeof row !== 'object' || row === null) {
      return undefined
   }
   return Reflect.get(row, key)
}

function startsWithStringLiteral(sql: string, index: number): boolean {
   if (index >= sql.length) {
      return false
   }
   const ch = sql[index]
   if (ch === "'") {
      return true
   }
   if (
      (ch === 'E' ||
         ch === 'e' ||
         ch === 'N' ||
         ch === 'n' ||
         ch === 'B' ||
         ch === 'b' ||
         ch === 'X' ||
         ch === 'x') &&
      index + 1 < sql.length &&
      sql[index + 1] === "'"
   ) {
      return true
   }
   if (
      (ch === 'U' || ch === 'u') &&
      index + 2 < sql.length &&
      sql[index + 1] === '&' &&
      sql[index + 2] === "'"
   ) {
      return true
   }
   return false
}

function isRedactedPasswordValid(redacted: string): boolean {
   try {
      const offsets = findUnquotedKeywordEndOffsets(redacted, 'PASSWORD')
      for (const endOffset of offsets) {
         let i = endOffset
         while (i < redacted.length && /\s/.test(redacted[i])) {
            i++
         }
         if (!redacted.startsWith(REDACTED_LITERAL, i)) {
            return false
         }
         const afterLiteral = skipLeadingTrivia(
            redacted,
            i + REDACTED_LITERAL.length
         )
         if (startsWithStringLiteral(redacted, afterLiteral)) {
            return false
         }
      }
      return true
   } catch {
      return false
   }
}

function hasOnlyRedactedPasswords(redacted: string): boolean {
   const regex = /password/gi
   let match = regex.exec(redacted)
   while (match !== null) {
      let i = match.index + match[0].length
      const wsStart = i
      while (i < redacted.length && /\s/.test(redacted[i])) {
         i++
      }
      if (i === wsStart || !redacted.startsWith(REDACTED_LITERAL, i)) {
         return false
      }
      match = regex.exec(redacted)
   }
   return true
}

function redactStatementPasswords(statement: string): string {
   if (!PASSWORD_RAW_PATTERN.test(statement)) {
      return statement
   }

   let initialOffsets: number[]
   try {
      initialOffsets = findUnquotedKeywordEndOffsets(statement, 'PASSWORD')
   } catch {
      return REDACTED_STATEMENT
   }
   if (initialOffsets.length === 0) {
      return REDACTED_STATEMENT
   }

   const redacted = statement.replace(PASSWORD_LITERAL_PATTERN, "$1'[redacted]'")
   if (
      redacted === statement ||
      !isRedactedPasswordValid(redacted) ||
      !hasOnlyRedactedPasswords(redacted)
   ) {
      return REDACTED_STATEMENT
   }
   return redacted
}

function assertNoTransactionControl(statements: readonly string[]): void {
   for (const statement of statements) {
      if (isTransactionControlStatement(statement)) {
         throw new MigrationError(
            'M006',
            'transaction control statement not allowed in a migration'
         )
      }
   }
}

/**
 * PostgreSQL implementation of `MigrationTargetInterface` built on {@link PostgresAdapter.withSession}.
 * Supports advisory locking with transaction-pooler detection, configurable tracking profiles,
 * transactional and non-transactional migrations, SQL script execution via `runScript`, and
 * savepoint-based recovery.
 */
export class PostgresMigrationTarget implements MigrationTargetInterface {
   /** Underlying PostgreSQL adapter exposed to migration contexts. */
   public readonly backend: PostgresAdapter

   private readonly _profile: PostgresTrackingProfileInterface
   private readonly _schema: string
   private readonly _table: string
   private readonly _recover: PostgresRecoverMode
   private readonly _lockPollIntervalMs: number
   private readonly _storeStatements: boolean

   /**
    * Creates a new PostgreSQL migration target.
    *
    * @param options - Adapter, tracking profile/location, recovery mode, and lock polling options.
    * @throws {MigrationError} With code `M006` when any option or identifier is invalid.
    */
   constructor(options: PostgresMigrationTargetOptionsInterface) {
      const profileName = options.profile ?? 'default'
      if (profileName !== 'default' && profileName !== 'supabase') {
         throw new MigrationError('M006', 'invalid profile option')
      }

      const profile = getPostgresTrackingProfile(profileName)
      const schema = options.tracking?.schema ?? profile.defaultSchema
      const table = options.tracking?.table ?? profile.defaultTable
      const recover = options.recover ?? 'none'
      const lockPollIntervalMs =
         options.lockPollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS
      const storeStatements = options.storeStatements ?? false

      if (typeof schema !== 'string' || !SQL_IDENTIFIER.test(schema)) {
         throw new MigrationError('M006', 'invalid tracking.schema identifier')
      }
      if (typeof table !== 'string' || !SQL_IDENTIFIER.test(table)) {
         throw new MigrationError('M006', 'invalid tracking.table identifier')
      }
      if (recover !== 'none' && recover !== 'existing-objects') {
         throw new MigrationError('M006', 'invalid recover option')
      }
      if (
         typeof lockPollIntervalMs !== 'number' ||
         !Number.isFinite(lockPollIntervalMs) ||
         lockPollIntervalMs <= 0
      ) {
         throw new MigrationError('M006', 'invalid lockPollIntervalMs option')
      }
      if (typeof storeStatements !== 'boolean') {
         throw new MigrationError('M006', 'invalid storeStatements option')
      }

      this.backend = options.adapter
      this._profile = profile
      this._schema = schema
      this._table = table
      this._recover = recover
      this._lockPollIntervalMs = lockPollIntervalMs
      this._storeStatements = storeStatements
   }

   /**
    * Opens a dedicated PostgreSQL migration session, executes `fn`, and discards the connection.
    *
    * @param fn - Callback receiving the opened PostgreSQL migration session.
    * @returns Value returned by `fn`.
    */
   async withSession<T>(
      fn: (session: PostgresMigrationSessionInterface) => Promise<T>
   ): Promise<T> {
      return this.backend.withSession(
         async (pgSession) => {
            const migrationSession = this._createSession(pgSession)
            return fn(migrationSession)
         },
         { discard: true }
      )
   }

   private _isRecoverable(sqlState: string): boolean {
      return (
         this._recover === 'existing-objects' &&
         EXISTING_OBJECT_CODES.has(sqlState)
      )
   }

   private _lockResource(): string {
      return `quatrain.migration:${this._schema}.${this._table}`
   }

   private _prepareStoredStatements(statements: readonly string[]): string[] {
      if (!this._storeStatements) {
         return []
      }
      return statements.map(redactStatementPasswords)
   }

   private _createSession(
      pgSession: PostgresSessionInterface
   ): PostgresMigrationSessionInterface {
      const qSchema = `"${this._schema}"`
      const qTable = `"${this._table}"`
      const qFullTable = `${qSchema}.${qTable}`
      const profile = this._profile
      const self = this
      let activeScriptState: ActiveScriptStateInterface | undefined
      let unusable = false

      const assertUsable = (): void => {
         if (unusable) {
            throw new MigrationError(
               'M014',
               'migration session is unusable after a failed rollback'
            )
         }
      }

      const assertOneRowAffected = (res: QueryResult): void => {
         const affected = res.rowCount ?? 0
         if (affected !== 1) {
            throw new MigrationError(
               'M001',
               `tracking write affected ${affected} rows`
            )
         }
      }

      const releaseLockBestEffort = async (
         lockResource: string
      ): Promise<boolean> => {
         try {
            const res = await pgSession.query(
               'SELECT pg_advisory_unlock(hashtext($1)) AS unlocked',
               [lockResource]
            )
            const firstRow: unknown = res.rows[0]
            return (
               readRowValue(firstRow, 'unlocked') === true ||
               readRowValue(firstRow, 'pg_advisory_unlock') === true
            )
         } catch {
            return false
         }
      }

      const throwPoolerError = async (
         lockResource: string
      ): Promise<never> => {
         const released = await releaseLockBestEffort(lockResource)
         const message = released
            ? POOLER_M004_MESSAGE
            : `${POOLER_M004_MESSAGE}${STALE_LOCK_SUFFIX}`
         throw new MigrationError('M004', message)
      }

      const insertRecord = async (
         migration: MigrationInterface,
         status: 'started' | 'done',
         durationMs: number,
         recovered: string[],
         statements: string[]
      ): Promise<void> => {
         if (profile.storeStatements) {
            const stored = self._prepareStoredStatements(statements)
            const res = await pgSession.query(
               `INSERT INTO ${qFullTable} ("version", "statements", "name", "kind", "checksum", "status", "duration_ms", "recovered") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
               [
                  migration.version,
                  stored,
                  migration.name,
                  migration.kind,
                  migration.checksum,
                  status,
                  durationMs,
                  recovered,
               ]
            )
            assertOneRowAffected(res)
         } else {
            const res = await pgSession.query(
               `INSERT INTO ${qFullTable} ("version", "name", "kind", "checksum", "status", "duration_ms", "recovered") VALUES ($1, $2, $3, $4, $5, $6, $7)`,
               [
                  migration.version,
                  migration.name,
                  migration.kind,
                  migration.checksum,
                  status,
                  durationMs,
                  recovered,
               ]
            )
            assertOneRowAffected(res)
         }
      }

      const updateRecordDone = async (
         version: string,
         durationMs: number,
         recovered: string[],
         statements: string[]
      ): Promise<void> => {
         if (profile.storeStatements) {
            const stored = self._prepareStoredStatements(statements)
            const res = await pgSession.query(
               `UPDATE ${qFullTable} SET "status" = $1, "duration_ms" = $2, "recovered" = $3, "statements" = $4 WHERE "version" = $5`,
               ['done', durationMs, recovered, stored, version]
            )
            assertOneRowAffected(res)
         } else {
            const res = await pgSession.query(
               `UPDATE ${qFullTable} SET "status" = $1, "duration_ms" = $2, "recovered" = $3 WHERE "version" = $4`,
               ['done', durationMs, recovered, version]
            )
            assertOneRowAffected(res)
         }
      }

      const runPostMigrationHook = async (): Promise<void> => {
         if (profile.postMigrationSql) {
            try {
               await pgSession.query(profile.postMigrationSql)
            } catch (err) {
               Backend.warn(
                  `[PGA] Post-migration hook failed: ${describeError(err)}`
               )
            }
         }
      }

      const session: PostgresMigrationSessionInterface = {
         async query(sql: string, params?: unknown[]): Promise<QueryResult> {
            assertUsable()
            const parts = splitSqlStatements(sql)
            assertNoTransactionControl(parts)
            return pgSession.query(sql, params)
         },

         async runScript(sql: string): Promise<void> {
            assertUsable()
            const state = activeScriptState
            if (!state) {
               throw new MigrationError(
                  'M006',
                  'runScript outside a migration'
               )
            }
            const statements = splitSqlStatements(sql)
            assertNoTransactionControl(statements)

            for (const statement of statements) {
               state.statementCount += 1
               const index = state.statementCount
               state.statements.push(statement)

               if (state.mode === 'normal') {
                  try {
                     await pgSession.query(statement)
                  } catch (stmtErr) {
                     throw attachStatementIndex(stmtErr, index)
                  }
               } else if (state.mode === 'recovery') {
                  await pgSession.query('SAVEPOINT s')
                  try {
                     await pgSession.query(statement)
                     await pgSession.query('RELEASE SAVEPOINT s')
                  } catch (stmtErr) {
                     const sqlState = getSqlState(stmtErr)
                     if (sqlState && self._isRecoverable(sqlState)) {
                        await pgSession.query('ROLLBACK TO SAVEPOINT s')
                        await pgSession.query('RELEASE SAVEPOINT s')
                        state.recovered.push(
                           `statement ${index} skipped (${sqlState})`
                        )
                     } else {
                        throw attachStatementIndex(stmtErr, index)
                     }
                  }
               } else {
                  try {
                     await pgSession.query(statement)
                  } catch (stmtErr) {
                     const sqlState = getSqlState(stmtErr)
                     if (sqlState && self._isRecoverable(sqlState)) {
                        state.recovered.push(
                           `statement ${index} skipped (${sqlState})`
                        )
                     } else {
                        throw attachStatementIndex(stmtErr, index)
                     }
                  }
               }
            }
         },

         async lock(_key: string, timeoutMs: number): Promise<void> {
            assertUsable()
            const lockResource = self._lockResource()
            const deadline = Date.now() + timeoutMs

            while (true) {
               const res = await pgSession.query(
                  'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
                  [lockResource]
               )
               const firstRow: unknown = res.rows[0]
               const acquired =
                  readRowValue(firstRow, 'acquired') === true ||
                  readRowValue(firstRow, 'pg_try_advisory_lock') === true
               if (acquired) {
                  break
               }
               const remaining = deadline - Date.now()
               if (remaining <= 0) {
                  throw new MigrationError(
                     'M008',
                     `lock not acquired within ${timeoutMs} ms`
                  )
               }
               await sleepMs(Math.min(self._lockPollIntervalMs, remaining))
            }

            const pid1Res = await pgSession.query(
               'SELECT pg_backend_pid() AS pid'
            )
            const pid2Res = await pgSession.query(
               'SELECT pg_backend_pid() AS pid'
            )
            const pid1 =
               readRowValue(pid1Res.rows[0], 'pid') ??
               readRowValue(pid1Res.rows[0], 'pg_backend_pid')
            const pid2 =
               readRowValue(pid2Res.rows[0], 'pid') ??
               readRowValue(pid2Res.rows[0], 'pg_backend_pid')
            if (pid1 === undefined || pid1 === null || pid1 !== pid2) {
               await throwPoolerError(lockResource)
            }

            const lockRes = await pgSession.query(
               "SELECT count(*) AS count FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid() AND objsubid = 1 AND ((classid::bigint << 32) | objid::bigint) = hashtext($1)::bigint",
               [lockResource]
            )
            const rawCount = readRowValue(lockRes.rows[0], 'count')
            const lockCount =
               typeof rawCount === 'number'
                  ? rawCount
                  : Number.parseInt(String(rawCount ?? '0'), 10)
            if (Number.isNaN(lockCount) || lockCount !== 1) {
               await throwPoolerError(lockResource)
            }
         },

         async unlock(_key: string): Promise<void> {
            assertUsable()
            const lockResource = self._lockResource()
            const res = await pgSession.query(
               'SELECT pg_advisory_unlock(hashtext($1)) AS unlocked',
               [lockResource]
            )
            const firstRow: unknown = res.rows[0]
            const unlocked =
               readRowValue(firstRow, 'unlocked') === true ||
               readRowValue(firstRow, 'pg_advisory_unlock') === true
            if (!unlocked) {
               throw new MigrationError(
                  'M015',
                  'advisory lock was not held at unlock'
               )
            }
         },

         async ensureTracking(): Promise<void> {
            assertUsable()
            await pgSession.query(`CREATE SCHEMA IF NOT EXISTS ${qSchema}`)
            const createDefs = profile.createColumns
               .map((col) => `"${col.name}" ${col.definition}`)
               .join(', ')
            await pgSession.query(
               `CREATE TABLE IF NOT EXISTS ${qFullTable} (${createDefs})`
            )
            for (const col of profile.ensureColumns) {
               await pgSession.query(
                  `ALTER TABLE ${qFullTable} ADD COLUMN IF NOT EXISTS "${col.name}" ${col.definition}`
               )
            }
         },

         async applied(): Promise<AppliedMigrationInterface[]> {
            assertUsable()
            try {
               const res = await pgSession.query(
                  `SELECT "version", "name", "kind", "checksum", "applied_at", "status" FROM ${qFullTable} ORDER BY "version" ASC`
               )
               return res.rows.map((row: unknown): AppliedMigrationInterface => {
                  const version = String(readRowValue(row, 'version') ?? '')
                  const record: AppliedMigrationInterface = { version }
                  const name = readRowValue(row, 'name')
                  if (typeof name === 'string') {
                     record.name = name
                  }
                  const kind = readRowValue(row, 'kind')
                  if (typeof kind === 'string') {
                     record.kind = kind
                  }
                  const checksum = readRowValue(row, 'checksum')
                  if (typeof checksum === 'string') {
                     record.checksum = checksum
                  }
                  const appliedAt = readRowValue(row, 'applied_at')
                  if (appliedAt instanceof Date) {
                     record.appliedAt = appliedAt.toISOString()
                  } else if (typeof appliedAt === 'string') {
                     record.appliedAt = appliedAt
                  }
                  const status = readRowValue(row, 'status')
                  if (status === 'started' || status === 'done') {
                     record.status = status
                  }
                  return record
               })
            } catch (err) {
               if (getSqlState(err) === UNDEFINED_TABLE_CODE) {
                  return []
               }
               throw err
            }
         },

         async applyAndRecord(
            migration: MigrationInterface,
            options: ApplyOptionsInterface
         ): Promise<ApplyReportInterface> {
            assertUsable()
            const startedAt = Date.now()

            if (migration.transactional === false) {
               const autocommitState: ActiveScriptStateInterface = {
                  mode: 'autocommit',
                  statementCount: 0,
                  recovered: [],
                  statements: [],
               }
               await insertRecord(migration, 'started', 0, [], [])
               activeScriptState = autocommitState
               try {
                  await migration.up(options.context)
               } finally {
                  activeScriptState = undefined
               }
               const durationMs = Date.now() - startedAt
               await updateRecordDone(
                  migration.version,
                  durationMs,
                  autocommitState.recovered,
                  autocommitState.statements
               )
               await runPostMigrationHook()
               return { durationMs, recovered: autocommitState.recovered }
            }

            const normalState: ActiveScriptStateInterface = {
               mode: 'normal',
               statementCount: 0,
               recovered: [],
               statements: [],
            }
            let upFailed = false
            await pgSession.query('BEGIN')
            try {
               activeScriptState = normalState
               try {
                  await migration.up(options.context)
               } catch (upErr) {
                  upFailed = true
                  throw upErr
               } finally {
                  activeScriptState = undefined
               }
               const durationMs = Date.now() - startedAt
               await insertRecord(
                  migration,
                  'done',
                  durationMs,
                  [],
                  normalState.statements
               )
               await pgSession.query('COMMIT')
               await runPostMigrationHook()
               return { durationMs, recovered: [] }
            } catch (err) {
               let rollbackFailed = false
               try {
                  await pgSession.query('ROLLBACK')
               } catch {
                  rollbackFailed = true
                  unusable = true
               }
               const sqlState = getSqlState(err)
               if (
                  rollbackFailed ||
                  !upFailed ||
                  self._recover === 'none' ||
                  migration.kind !== 'sql' ||
                  !sqlState ||
                  !self._isRecoverable(sqlState)
               ) {
                  throw err
               }
            }

            const replayState: ActiveScriptStateInterface = {
               mode: 'recovery',
               statementCount: 0,
               recovered: [],
               statements: [],
            }
            await pgSession.query('BEGIN')
            try {
               activeScriptState = replayState
               try {
                  await migration.up(options.context)
               } finally {
                  activeScriptState = undefined
               }
               const durationMs = Date.now() - startedAt
               await insertRecord(
                  migration,
                  'done',
                  durationMs,
                  replayState.recovered,
                  replayState.statements
               )
               await pgSession.query('COMMIT')
               await runPostMigrationHook()
               return { durationMs, recovered: replayState.recovered }
            } catch (replayErr) {
               try {
                  await pgSession.query('ROLLBACK')
               } catch {
                  unusable = true
               }
               throw replayErr
            }
         },

         async dryRun(
            migration: MigrationInterface,
            options: ApplyOptionsInterface
         ): Promise<ApplyReportInterface> {
            assertUsable()
            const startedAt = Date.now()
            if (
               migration.supportsDryRun !== true ||
               migration.transactional === false
            ) {
               return {
                  durationMs: Date.now() - startedAt,
                  recovered: [],
               }
            }
            const dryRunState: ActiveScriptStateInterface = {
               mode: 'normal',
               statementCount: 0,
               recovered: [],
               statements: [],
            }
            await pgSession.query('BEGIN')
            let upFailed = false
            try {
               activeScriptState = dryRunState
               try {
                  await migration.up({ ...options.context, dryRun: true })
               } finally {
                  activeScriptState = undefined
               }
            } catch (err) {
               upFailed = true
               throw err
            } finally {
               try {
                  await pgSession.query('ROLLBACK')
               } catch (rollbackErr) {
                  unusable = true
                  if (!upFailed) {
                     throw rollbackErr
                  }
               }
            }
            return {
               durationMs: Date.now() - startedAt,
               recovered: [],
            }
         },
      }

      return session
   }
}
