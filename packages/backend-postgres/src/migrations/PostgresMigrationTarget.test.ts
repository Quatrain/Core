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
} from './PostgresMigrationTarget'

type FakeQueryHandler = (sql: string, params?: unknown[]) => Promise<QueryResult>

function emptyResult(rows?: Record<string, unknown>[]): QueryResult {
   const actualRows = rows ?? []
   return {
      command: '',
      rowCount: actualRows.length,
      oid: 0,
      fields: [],
      rows: actualRows,
   }
}

function createFakeAdapter(handler: FakeQueryHandler): {
   adapter: PostgresAdapter
   calls: Array<{ sql: string; params?: unknown[] }>
} {
   const calls: Array<{ sql: string; params?: unknown[] }> = []
   const adapter = new PostgresAdapter({ config: {} })
   jest.spyOn(adapter, 'withSession').mockImplementation(
      async <T>(fn: (session: PostgresSessionInterface) => Promise<T>): Promise<T> => {
         const fakeSession: PostgresSessionInterface = {
            async query(sql: string, params?: unknown[]): Promise<QueryResult> {
               calls.push({ sql, params })
               return handler(sql, params)
            },
         }
         return fn(fakeSession)
      }
   )
   return { adapter, calls }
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

   describe('lock and pooler detection', () => {
      it('acquires lock with hashtext(key:schema.table), verifies pid and pg_locks, and unlocks', async () => {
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
            return emptyResult()
         })

         const target = new PostgresMigrationTarget({
            adapter,
            tracking: { schema: 'acme_mig', table: 'mig_log' },
            lockPollIntervalMs: 5,
         })

         await target.withSession(async (session) => {
            await session.lock('acme.lock', 100)
            await session.unlock('acme.lock')
         })

         expect(calls[0].sql).toContain('pg_try_advisory_lock(hashtext($1))')
         expect(calls[0].params).toEqual(['acme.lock:acme_mig.mig_log'])
         expect(calls[1].sql).toContain('pg_backend_pid()')
         expect(calls[2].sql).toContain('pg_backend_pid()')
         expect(calls[3].sql).toContain('pg_locks')
         expect(calls[4].sql).toContain('pg_advisory_unlock(hashtext($1))')
         expect(calls[4].params).toEqual(['acme.lock:acme_mig.mig_log'])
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

      it('throws M004 when pg_backend_pid changes between separate statements (transaction pooler)', async () => {
         let pidCall = 0
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               pidCall += 1
               return emptyResult([{ pid: pidCall === 1 ? 1001 : 1002 }])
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
            expect((caught as MigrationError).message).toContain(
               'connection goes through a transaction pooler'
            )
         })
      })

      it('throws M004 when advisory lock is not visible in pg_locks for current backend pid', async () => {
         const { adapter } = createFakeAdapter(async (sql) => {
            if (sql.includes('pg_try_advisory_lock')) {
               return emptyResult([{ acquired: true }])
            }
            if (sql.includes('pg_backend_pid() AS pid')) {
               return emptyResult([{ pid: 1001 }])
            }
            if (sql.includes('pg_locks')) {
               return emptyResult([{ count: '0' }])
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
            expect((caught as MigrationError).message).toContain(
               'connection goes through a transaction pooler'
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

   describe('runScript, applyAndRecord, and dryRun', () => {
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
         const { adapter, calls } = createFakeAdapter(async () => emptyResult())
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

      it('runs post-migration NOTIFY hook and stores split statements on supabase profile', async () => {
         const { adapter, calls } = createFakeAdapter(async () => emptyResult())
         const options: PostgresMigrationTargetOptionsInterface = {
            adapter,
            profile: 'supabase',
         }
         const target = new PostgresMigrationTarget(options)
         const mig = makeSqlMigration(
            'CREATE TABLE acme_a (id int); CREATE TABLE acme_b (id int);'
         )

         await target.withSession(async (session) => {
            await session.applyAndRecord(mig, {
               dryRun: false,
               context: makeContext(session, adapter),
            })
         })

         const insertCall = calls.find((c) => c.sql.startsWith('INSERT INTO'))
         expect(insertCall).toBeDefined()
         expect(insertCall?.sql).toContain('"supabase_migrations"."schema_migrations"')
         expect(insertCall?.sql).toContain('statements')
         expect(insertCall?.params?.[1]).toEqual([
            'CREATE TABLE acme_a (id int)',
            'CREATE TABLE acme_b (id int)',
         ])
         expect(calls[calls.length - 1].sql).toBe("NOTIFY pgrst, 'reload schema'")
      })

      it('executes dryRun inside BEGIN/ROLLBACK only when supportsDryRun is true', async () => {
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

            const nonDryCode: MigrationInterface = {
               version: '20261224000003',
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
