import { Backend } from '@quatrain/backend'
import {
   isSqlScriptSession,
   MigrationError,
   type MigrationContextInterface,
   type MigrationInterface,
   type MigrationLoggerInterface,
} from '@quatrain/backend-migrations'
import type { QueryResult } from 'pg'
import { PostgresAdapter, type PostgresSessionInterface } from '../PostgresAdapter'
import {
   PostgresMigrationTarget,
   type PostgresMigrationSessionInterface,
   type PostgresMigrationTargetOptionsInterface,
   type PostgresRecoverMode,
} from './PostgresMigrationTarget'

type FakeQueryHandler = (sql: string, params?: unknown[]) => Promise<QueryResult>

function emptyResult(
   rows?: Record<string, unknown>[],
   rowCount?: number
): QueryResult {
   const actualRows = rows ?? []
   return {
      command: '',
      rowCount: rowCount ?? actualRows.length,
      oid: 0,
      fields: [],
      rows: actualRows,
   }
}

function createFakeAdapter(handler: FakeQueryHandler): {
   adapter: PostgresAdapter
   calls: Array<{ sql: string; params?: unknown[] }>
   withSessionOptions: Array<{ discard?: boolean } | undefined>
} {
   const calls: Array<{ sql: string; params?: unknown[] }> = []
   const withSessionOptions: Array<{ discard?: boolean } | undefined> = []
   const adapter = new PostgresAdapter({ config: {} })
   jest.spyOn(adapter, 'withSession').mockImplementation(
      async <T>(
         fn: (session: PostgresSessionInterface) => Promise<T>,
         options?: { discard?: boolean }
      ): Promise<T> => {
         withSessionOptions.push(options)
         const fakeSession: PostgresSessionInterface = {
            async query(sql: string, params?: unknown[]): Promise<QueryResult> {
               calls.push({ sql, params })
               return handler(sql, params)
            },
         }
         return fn(fakeSession)
      }
   )
   return { adapter, calls, withSessionOptions }
}

const noopLogger: MigrationLoggerInterface = {
   debug() {},
   info() {},
   warn() {},
   error() {},
}

function makeSqlMigration(
   sql: string,
   overrides?: Partial<MigrationInterface>
): MigrationInterface {
   return {
      version: '20261224000001',
      name: 'create_widgets',
      kind: 'sql',
      checksum: 'a'.repeat(64),
      transactional: true,
      async up(context: MigrationContextInterface): Promise<void> {
         if (!isSqlScriptSession(context.session)) {
            throw new Error('no script session')
         }
         await context.session.runScript(sql)
      },
      ...overrides,
   }
}

function makeContext(
   session: PostgresMigrationSessionInterface,
   backend: PostgresAdapter,
   dryRun = false
): MigrationContextInterface {
   return {
      session,
      backend,
      logger: noopLogger,
      dryRun,
   }
}

describe('PostgresMigrationTarget (unit)', () => {
   describe('constructor validation', () => {
      it('rejects invalid tracking schema and table identifiers with M006', () => {
         const adapter = new PostgresAdapter({ config: {} })

         for (const badSchema of ['Public', '1bad', 'a-b', 'a;DROP', '', 'a'.repeat(64)]) {
            expect(() => {
               new PostgresMigrationTarget({
                  adapter,
                  tracking: { schema: badSchema },
               })
            }).toThrow(MigrationError)
            try {
               new PostgresMigrationTarget({
                  adapter,
                  tracking: { schema: badSchema },
               })
            } catch (err) {
               expect(err).toBeInstanceOf(MigrationError)
               expect((err as MigrationError).code).toBe('M006')
               expect((err as MigrationError).message).toContain('tracking.schema')
            }
         }

         for (const badTable of ['Schema_Migrations', 'bad table', '9tbl', '']) {
            try {
               new PostgresMigrationTarget({
                  adapter,
                  tracking: { table: badTable },
               })
               throw new Error('expected constructor to throw')
            } catch (err) {
               expect(err).toBeInstanceOf(MigrationError)
               expect((err as MigrationError).code).toBe('M006')
               expect((err as MigrationError).message).toContain('tracking.table')
            }
         }
      })

      it('rejects invalid recover option (including removed existing-rows) with M006', () => {
         const adapter = new PostgresAdapter({ config: {} })
         for (const badRecover of ['existing-rows', 'all', '']) {
            let caught: unknown
            try {
               new PostgresMigrationTarget({
                  adapter,
                  recover: badRecover as unknown as PostgresRecoverMode,
               })
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M006')
            expect((caught as MigrationError).message).toContain(
               'invalid recover option'
            )
         }
      })

      it('rejects invalid lockPollIntervalMs with M006', () => {
         const adapter = new PostgresAdapter({ config: {} })
         for (const badInterval of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
            try {
               new PostgresMigrationTarget({
                  adapter,
                  lockPollIntervalMs: badInterval,
               })
               throw new Error('expected constructor to throw')
            } catch (err) {
               expect(err).toBeInstanceOf(MigrationError)
               expect((err as MigrationError).code).toBe('M006')
               expect((err as MigrationError).message).toContain('lockPollIntervalMs')
            }
         }
      })
   })

   describe('session discard', () => {
      it('always passes { discard: true } to adapter.withSession', async () => {
         const { adapter, withSessionOptions } = createFakeAdapter(async () =>
            emptyResult()
         )
         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async () => 'ok')

         expect(withSessionOptions).toEqual([{ discard: true }])
      })
   })

   describe('lock and pooler detection', () => {
      it('acquires lock with fixed quatrain.migration:schema.table resource (ignoring key), checks pg_locks ownership, and unlocks', async () => {
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               return emptyResult([{ pid: 4242 }])
            }
            if (sql.includes('pg_locks')) {
               return emptyResult([{ count: '1' }])
            }
            if (sql.includes('pg_advisory_unlock')) {
               return emptyResult([{ unlocked: true }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            tracking: { schema: 'acme_mig', table: 'mig_log' },
            lockPollIntervalMs: 5,
         })

         await target.withSession(async (session) => {
            await session.lock('custom.ignored.key', 100)
            await session.unlock('another.ignored.key')
         })

         expect(calls[0].sql).toContain('pg_try_advisory_lock(hashtext($1))')
         expect(calls[0].params).toEqual(['quatrain.migration:acme_mig.mig_log'])
         expect(calls[1].sql).toContain('pg_backend_pid()')
         expect(calls[2].sql).toContain('pg_backend_pid()')
         expect(calls[3].sql).toContain('pg_locks')
         expect(calls[3].sql).toContain('objsubid = 1')
         expect(calls[3].sql).toContain(
            '((classid::bigint << 32) | objid::bigint) = hashtext($1)::bigint'
         )
         expect(calls[3].params).toEqual(['quatrain.migration:acme_mig.mig_log'])
         expect(calls[4].sql).toContain('pg_advisory_unlock(hashtext($1))')
         expect(calls[4].params).toEqual(['quatrain.migration:acme_mig.mig_log'])
      })

      it('throws M008 when advisory lock cannot be acquired within timeoutMs', async () => {
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: false }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            lockPollIntervalMs: 5,
         })

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.lock('acme.lock', 25)
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M008')
            expect((caught as MigrationError).message).toContain(
               'lock not acquired within 25 ms'
            )
         })
      })

      it('attempts best-effort unlock and throws M004 with stale-lock suffix when unlock throws on pid mismatch', async () => {
         let pidCall = 0
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               pidCall += 1
               return emptyResult([{ pid: pidCall === 1 ? 1001 : 1002 }])
            }
            if (sql.includes('pg_advisory_unlock')) {
               throw new Error('unlock failed on pooler')
            }
            if (sql.includes('pg_locks')) {
               return emptyResult([{ count: '1' }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.lock('acme.lock', 100)
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M004')
            expect((caught as MigrationError).message).toBe(
               '[MIG] connection goes through a transaction pooler: session lock impossible, use a direct connection; the advisory lock could not be released on the server backend (check for a stale lock)'
            )
         })

         const unlockCall = calls.find((c) =>
            c.sql.includes('pg_advisory_unlock(hashtext($1))')
         )
         expect(unlockCall).toBeDefined()
         expect(unlockCall?.params).toEqual([
            'quatrain.migration:public.schema_migrations',
         ])
      })

      it('keeps M004 message unchanged when best-effort unlock returns true', async () => {
         let pidCall = 0
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               pidCall += 1
               return emptyResult([{ pid: pidCall === 1 ? 1001 : 1002 }])
            }
            if (sql.includes('pg_advisory_unlock')) {
               return emptyResult([{ unlocked: true }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.lock('acme.lock', 100)
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M004')
            expect((caught as MigrationError).message).toBe(
               '[MIG] connection goes through a transaction pooler: session lock impossible, use a direct connection'
            )
         })
      })

      it('attempts best-effort unlock and appends stale-lock suffix to M004 when unlock returns false (matching lock count is 0)', async () => {
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               return emptyResult([{ pid: 1001 }])
            }
            if (sql.includes('pg_locks')) {
               return emptyResult([{ count: '0' }])
            }
            if (sql.includes('pg_advisory_unlock')) {
               return emptyResult([{ unlocked: false }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.lock('acme.lock', 100)
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M004')
            expect((caught as MigrationError).message).toBe(
               '[MIG] connection goes through a transaction pooler: session lock impossible, use a direct connection; the advisory lock could not be released on the server backend (check for a stale lock)'
            )
         })

         const pgLocksCall = calls.find((c) => c.sql.includes('pg_locks'))
         expect(pgLocksCall?.params).toEqual([
            'quatrain.migration:public.schema_migrations',
         ])
         const unlockCall = calls.find((c) =>
            c.sql.includes('pg_advisory_unlock(hashtext($1))')
         )
         expect(unlockCall).toBeDefined()
      })

      it('throws M015 when pg_advisory_unlock returns false', async () => {
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_advisory_unlock')) {
               return emptyResult([{ unlocked: false }])
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.unlock('ignored')
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M015')
            expect((caught as MigrationError).message).toContain(
               'advisory lock was not held at unlock'
            )
         })
      })
   })

   describe('applied()', () => {
      it('returns an empty array when tracking table does not exist (42P01)', async () => {
         const { adapter } = createFakeAdapter(async () => {
            throw Object.assign(new Error('relation does not exist'), {
               code: '42P01',
            })
         })

         const target = new PostgresMigrationTarget({ adapter })
         await target.withSession(async (session) => {
            const rows = await session.applied()
            expect(rows).toEqual([])
         })
      })

      it('rethrows non-42P01 errors from applied()', async () => {
         const driverErr = Object.assign(new Error('permission denied'), {
            code: '42501',
         })
         const { adapter } = createFakeAdapter(async () => {
            throw driverErr
         })

         const target = new PostgresMigrationTarget({ adapter })
         await target.withSession(async (session) => {
            await expect(session.applied()).rejects.toBe(driverErr)
         })
      })
   })

   describe('transaction control refusal', () => {
      it('rejects every forbidden transaction control statement in runScript before executing anything', async () => {
         const forbidden = [
            'BEGIN',
            '/* c */ -- l\n  start transaction',
            'COMMIT',
            '-- c\rCOMMIT',
            '-- c\r\nCOMMIT',
            'end',
            'ROLLBACK',
            'ABORT',
            'SAVEPOINT sp1',
            'RELEASE SAVEPOINT sp1',
            'PREPARE /* c */ TRANSACTION \'tx1\'',
            'COMMIT PREPARED \'tx1\'',
            'ROLLBACK PREPARED \'tx1\'',
         ]

         for (const stmt of forbidden) {
            const { adapter, calls } = createFakeAdapter(async (sql) => {
               if (sql.startsWith('INSERT INTO') || sql.startsWith('UPDATE ')) {
                  return emptyResult([], 1)
               }
               return emptyResult()
            })
            const target = new PostgresMigrationTarget({ adapter })
            const mig = makeSqlMigration(`SELECT 1; ${stmt}; SELECT 2;`)

            await target.withSession(async (session) => {
               let caught: unknown
               try {
                  await session.applyAndRecord(mig, {
                     dryRun: false,
                     context: makeContext(session, adapter),
                  })
               } catch (err) {
                  caught = err
               }
               expect(caught).toBeInstanceOf(MigrationError)
               expect((caught as MigrationError).code).toBe('M006')
               expect((caught as MigrationError).message).toContain(
                  'transaction control statement not allowed in a migration'
               )
            })

            expect(calls.map((c) => c.sql)).toEqual(['BEGIN', 'ROLLBACK'])
         }
      })

      it('allows PREPARE statements that are not PREPARE TRANSACTION', async () => {
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            return emptyResult()
         })
         const target = new PostgresMigrationTarget({ adapter })
         const mig = makeSqlMigration('PREPARE my_plan (int) AS SELECT $1;')

         await target.withSession(async (session) => {
            await session.applyAndRecord(mig, {
               dryRun: false,
               context: makeContext(session, adapter),
            })
         })

         expect(calls.map((c) => c.sql)).toContain(
            'PREPARE my_plan (int) AS SELECT $1'
         )
      })

      it('rejects transaction control statements passed to session.query before reaching pgSession', async () => {
         const { adapter, calls } = createFakeAdapter(async () => emptyResult())
         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            for (const badSql of [
               'COMMIT',
               'SELECT 1; ROLLBACK',
               '/* c */ BEGIN',
               'SELECT 1; -- c\rCOMMIT;',
            ]) {
               let caught: unknown
               try {
                  await session.query(badSql)
               } catch (err) {
                  caught = err
               }
               expect(caught).toBeInstanceOf(MigrationError)
               expect((caught as MigrationError).code).toBe('M006')
               expect((caught as MigrationError).message).toContain(
                  'transaction control statement not allowed in a migration'
               )
            }
         })

         expect(calls).toHaveLength(0)
      })
   })

   describe('runScript, applyAndRecord, failure path, and dryRun', () => {
      it('throws M006 when runScript is called outside applyAndRecord or dryRun', async () => {
         const { adapter } = createFakeAdapter(async () => emptyResult())
         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            expect(isSqlScriptSession(session)).toBe(true)
            let caught: unknown
            try {
               await session.runScript('SELECT 1;')
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M006')
            expect((caught as MigrationError).message).toContain(
               'runScript outside a migration'
            )
         })
      })

      it('accepts any migration kind whose up method works', async () => {
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            return emptyResult()
         })
         const target = new PostgresMigrationTarget({ adapter })
         const customMig: MigrationInterface = {
            version: '20261224000001',
            name: 'custom_step',
            kind: 'custom',
            checksum: 'a'.repeat(64),
            transactional: true,
            async up(ctx: MigrationContextInterface): Promise<void> {
               await (ctx.session as PostgresMigrationSessionInterface).query(
                  'SELECT 1'
               )
            },
         }

         await target.withSession(async (session) => {
            const report = await session.applyAndRecord(customMig, {
               dryRun: false,
               context: makeContext(session, adapter),
            })
            expect(report.recovered).toEqual([])
         })

         expect(calls.map((c) => c.sql)).toContain('BEGIN')
         expect(calls.map((c) => c.sql)).toContain('SELECT 1')
         expect(calls.map((c) => c.sql)).toContain('COMMIT')
      })

      it('attaches 1-based statementIndex across multiple runScript calls when transactional SQL fails', async () => {
         class FakePgError extends Error {
            public readonly code: string
            constructor(message: string, code: string) {
               super(message)
               this.name = 'DatabaseError'
               this.code = code
            }
         }

         const syntaxErr = new FakePgError('syntax error', '42601')
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('BAD SQL')) {
               throw syntaxErr
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({ adapter })
         const mig: MigrationInterface = {
            version: '20261224000001',
            name: 'multi_script',
            kind: 'sql',
            checksum: 'a'.repeat(64),
            transactional: true,
            async up(context: MigrationContextInterface): Promise<void> {
               if (!isSqlScriptSession(context.session)) {
                  throw new Error('no script session')
               }
               await context.session.runScript('SELECT 1;')
               await context.session.runScript('SELECT 2; BAD SQL; SELECT 4;')
            },
         }

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.applyAndRecord(mig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
            } catch (err) {
               caught = err
            }
            expect(caught).toBe(syntaxErr)
            expect((caught as { statementIndex?: number }).statementIndex).toBe(3)
         })

         expect(calls.map((c) => c.sql)).toContain('BEGIN')
         expect(calls.map((c) => c.sql)).toContain('ROLLBACK')
         expect(calls.map((c) => c.sql)).not.toContain('COMMIT')
      })

      it('marks session unusable after failed ROLLBACK, throws original error with no replay, and rejects later calls with M014', async () => {
         const originalErr = Object.assign(new Error('already exists'), {
            code: '42P07',
         })
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('CREATE TABLE')) {
               throw originalErr
            }
            if (sql === 'ROLLBACK') {
               throw new Error('rollback failed')
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            recover: 'existing-objects',
         })
         const mig = makeSqlMigration('CREATE TABLE acme_widgets (id int);')

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.applyAndRecord(mig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
            } catch (err) {
               caught = err
            }
            expect(caught).toBe(originalErr)

            // No replay happened
            expect(calls.filter((c) => c.sql === 'BEGIN')).toHaveLength(1)
            expect(calls.some((c) => c.sql.startsWith('SAVEPOINT'))).toBe(false)

            // Every later call throws M014
            for (const op of [
               () => session.query('SELECT 1'),
               () => session.applied(),
               () => session.ensureTracking(),
               () => session.unlock('k'),
               () =>
                  session.applyAndRecord(mig, {
                     dryRun: false,
                     context: makeContext(session, adapter),
                  }),
            ]) {
               let laterErr: unknown
               try {
                  await op()
               } catch (err) {
                  laterErr = err
               }
               expect(laterErr).toBeInstanceOf(MigrationError)
               expect((laterErr as MigrationError).code).toBe('M014')
               expect((laterErr as MigrationError).message).toContain(
                  'migration session is unusable after a failed rollback'
               )
            }
         })
      })

      it('does not replay when first failure SQLSTATE is not recoverable (including removed 42P16)', async () => {
         const err42P16 = Object.assign(new Error('invalid table definition'), {
            code: '42P16',
         })
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('ALTER TABLE')) {
               throw err42P16
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            recover: 'existing-objects',
         })
         let upCalls = 0
         const mig = makeSqlMigration('ALTER TABLE acme ADD PRIMARY KEY (id);', {
            async up(context: MigrationContextInterface): Promise<void> {
               upCalls += 1
               if (!isSqlScriptSession(context.session)) {
                  throw new Error('no script session')
               }
               await context.session.runScript(
                  'ALTER TABLE acme ADD PRIMARY KEY (id);'
               )
            },
         })

         await target.withSession(async (session) => {
            await expect(
               session.applyAndRecord(mig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
            ).rejects.toBe(err42P16)
         })

         expect(upCalls).toBe(1)
         expect(calls.filter((c) => c.sql === 'BEGIN')).toHaveLength(1)
         expect(calls.some((c) => c.sql.startsWith('SAVEPOINT'))).toBe(false)
      })

      it('never replays a code migration even when recover is enabled and error is a recoverable SQLSTATE', async () => {
         const existingTableErr = Object.assign(
            new Error('relation already exists'),
            { code: '42P07' }
         )
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.includes('CREATE TABLE')) {
               throw existingTableErr
            }
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            recover: 'existing-objects',
         })

         let upCalls = 0
         const codeMig: MigrationInterface = {
            version: '20261224000001',
            name: 'code_no_replay',
            kind: 'code',
            checksum: 'a'.repeat(64),
            transactional: true,
            async up(context: MigrationContextInterface): Promise<void> {
               upCalls += 1
               if (isSqlScriptSession(context.session)) {
                  await context.session.runScript(
                     'CREATE TABLE acme_widgets (id int);'
                  )
               }
            },
         }

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.applyAndRecord(codeMig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
            } catch (err) {
               caught = err
            }
            expect(caught).toBe(existingTableErr)
         })

         expect(upCalls).toBe(1)
         expect(calls.filter((c) => c.sql === 'BEGIN')).toHaveLength(1)
         expect(calls.filter((c) => c.sql === 'ROLLBACK')).toHaveLength(1)
         expect(calls.some((c) => c.sql.startsWith('SAVEPOINT'))).toBe(false)
      })

      it('throws M001 and rolls back when tracking INSERT or UPDATE affects other than 1 row', async () => {
         const { adapter, calls } = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 0)
            }
            return emptyResult()
         })
         const target = new PostgresMigrationTarget({ adapter })
         const mig = makeSqlMigration('SELECT 1;')

         await target.withSession(async (session) => {
            let caught: unknown
            try {
               await session.applyAndRecord(mig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            expect((caught as MigrationError).code).toBe('M001')
            expect((caught as MigrationError).message).toContain(
               'tracking write affected 0 rows'
            )
         })

         expect(calls.map((c) => c.sql)).toContain('ROLLBACK')
         expect(calls.map((c) => c.sql)).not.toContain('COMMIT')
      })

      it('stores empty statements array by default on supabase profile and redacts statements mentioning password when storeStatements is true', async () => {
         // Default (storeStatements omitted -> false)
         const defaultFake = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            return emptyResult()
         })
         const defaultTarget = new PostgresMigrationTarget({
            adapter: defaultFake.adapter,
            profile: 'supabase',
         })
         const mig = makeSqlMigration(
            "CREATE ROLE acme_r PASSWORD 'secret-1'; ALTER ROLE acme_r encrypted   password 'secret-2'; CREATE TABLE acme_b (id int);"
         )

         await defaultTarget.withSession(async (session) => {
            await session.applyAndRecord(mig, {
               dryRun: false,
               context: makeContext(session, defaultFake.adapter),
            })
         })

         const defaultInsert = defaultFake.calls.find((c) =>
            c.sql.startsWith('INSERT INTO')
         )
         expect(defaultInsert).toBeDefined()
         expect(defaultInsert?.sql).toContain(
            '"supabase_migrations"."schema_migrations"'
         )
         expect(defaultInsert?.params?.[1]).toEqual([])
         expect(defaultFake.calls[defaultFake.calls.length - 1].sql).toBe(
            "NOTIFY pgrst, 'reload schema'"
         )

         // storeStatements: true
         const storeFake = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            return emptyResult()
         })
         const storeOptions: PostgresMigrationTargetOptionsInterface = {
            adapter: storeFake.adapter,
            profile: 'supabase',
            storeStatements: true,
         }
         const storeTarget = new PostgresMigrationTarget(storeOptions)

         await storeTarget.withSession(async (session) => {
            await session.applyAndRecord(mig, {
               dryRun: false,
               context: makeContext(session, storeFake.adapter),
            })
         })

         const storeInsert = storeFake.calls.find((c) =>
            c.sql.startsWith('INSERT INTO')
         )
         expect(storeInsert?.params?.[1]).toEqual([
            '[redacted statement]',
            '[redacted statement]',
            'CREATE TABLE acme_b (id int)',
         ])
      })

      it('redacts any statement matching /password/i and leaves other statements unchanged when storeStatements is true', async () => {
         const fake = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            return emptyResult()
         })
         const target = new PostgresMigrationTarget({
            adapter: fake.adapter,
            profile: 'supabase',
            storeStatements: true,
         })
         const mig = makeSqlMigration(
            [
               "CREATE ROLE acme_r1 PASSWORD 'a';",
               "CREATE ROLE acme_r2 PASSWORD /* c */ 'x';",
               "CREATE ROLE acme_r3 PASSWORD 'a'\n'b';",
               "ALTER ROLE acme_r4 ENCRYPTED PASSWORD E'x';",
               "INSERT INTO acme_notes (body) VALUES ('password');",
               'SELECT /* password */ 1;',
               "SELECT /* PASSWORD 'b'\n'secret' */ 1;",
               "DO $$ BEGIN CREATE ROLE acme_x PASSWORD 'S3cr3t-acme-pw'; END $$;",
               "DO $tag$ BEGIN CREATE ROLE acme_x PASSWORD 'S3cr3t-acme-pw'; END $tag$;",
               'CREATE TABLE acme_plain (id int);',
            ].join('\n')
         )

         await target.withSession(async (session) => {
            await session.applyAndRecord(mig, {
               dryRun: false,
               context: makeContext(session, fake.adapter),
            })
         })

         const insertCall = fake.calls.find(
            (c) =>
               c.sql.startsWith(
                  'INSERT INTO "supabase_migrations"."schema_migrations"'
               ) && c.sql.includes('"statements"')
         )
         expect(insertCall).toBeDefined()
         expect(insertCall?.params?.[1]).toEqual([
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            '[redacted statement]',
            'CREATE TABLE acme_plain (id int)',
         ])
      })

      it('logs post-commit NOTIFY failure with Backend.warn and does not throw', async () => {
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.startsWith('INSERT INTO')) {
               return emptyResult([], 1)
            }
            if (sql.startsWith('NOTIFY ')) {
               throw Object.assign(new Error('notify failed'), { code: '42501' })
            }
            return emptyResult()
         })
         const warnSpy = jest
            .spyOn(Backend, 'warn')
            .mockImplementation(() => undefined)

         try {
            const target = new PostgresMigrationTarget({
               adapter,
               profile: 'supabase',
            })
            const mig = makeSqlMigration('SELECT 1;')

            await target.withSession(async (session) => {
               const report = await session.applyAndRecord(mig, {
                  dryRun: false,
                  context: makeContext(session, adapter),
               })
               expect(report.recovered).toEqual([])
            })

            expect(warnSpy).toHaveBeenCalledTimes(1)
         } finally {
            warnSpy.mockRestore()
         }
      })

      it('executes dryRun inside BEGIN/ROLLBACK only when supportsDryRun is true and transactional is not false', async () => {
         const { adapter, calls } = createFakeAdapter(async () => emptyResult())
         const target = new PostgresMigrationTarget({ adapter })

         await target.withSession(async (session) => {
            const nonDrySql = makeSqlMigration(
               'CREATE TABLE acme_x (id int); SELECT 1;'
            )
            const nonDryReport = await session.dryRun(nonDrySql, {
               dryRun: true,
               context: makeContext(session, adapter, true),
            })
            expect(nonDryReport.recovered).toEqual([])
            expect(calls).toHaveLength(0)

            let seenDryRun = false
            const drySql = makeSqlMigration(
               'CREATE TABLE acme_x (id int); SELECT 1;',
               {
                  version: '20261224000002',
                  name: 'sql_dry',
                  supportsDryRun: true,
                  async up(ctx: MigrationContextInterface): Promise<void> {
                     seenDryRun = ctx.dryRun
                     if (!isSqlScriptSession(ctx.session)) {
                        throw new Error('no script session')
                     }
                     await ctx.session.runScript(
                        'CREATE TABLE acme_x (id int); SELECT 1;'
                     )
                  },
               }
            )
            const dryReport = await session.dryRun(drySql, {
               dryRun: true,
               context: makeContext(session, adapter, true),
            })
            expect(dryReport.recovered).toEqual([])
            expect(seenDryRun).toBe(true)
            expect(calls.map((c) => c.sql)).toEqual([
               'BEGIN',
               'CREATE TABLE acme_x (id int)',
               'SELECT 1',
               'ROLLBACK',
            ])

            const nonTxDry: MigrationInterface = {
               version: '20261224000003',
               name: 'notx_dry',
               kind: 'sql',
               checksum: 'b'.repeat(64),
               transactional: false,
               supportsDryRun: true,
               async up(): Promise<void> {
                  throw new Error('should not be called for non-transactional dryRun')
               },
            }
            await session.dryRun(nonTxDry, {
               dryRun: true,
               context: makeContext(session, adapter, true),
            })
            expect(calls).toHaveLength(4)

            const nonDryCode: MigrationInterface = {
               version: '20261224000004',
               name: 'code_nodry',
               kind: 'code',
               checksum: 'c'.repeat(64),
               transactional: true,
               supportsDryRun: false,
               async up(): Promise<void> {
                  throw new Error('should not be called')
               },
            }
            await session.dryRun(nonDryCode, {
               dryRun: true,
               context: makeContext(session, adapter, true),
            })
            expect(calls).toHaveLength(4)
         })
      })
   })
})
