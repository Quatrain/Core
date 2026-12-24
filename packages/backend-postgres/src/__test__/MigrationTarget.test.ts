import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Backend } from '@quatrain/backend'
import {
   isSqlScriptSession,
   Migration,
   migrationChecksum,
   MigrationError,
   MigrationRunner,
   type MigrationInterface,
   type MigrationLoaderInterface,
} from '@quatrain/backend-migrations'
import { PostgresAdapter } from '../PostgresAdapter'
import {
   PostgresMigrationTarget,
   type PostgresMigrationSessionInterface,
} from '../migrations'

const connection = {
   host: process.env.POSTGRES_HOST || 'localhost',
   port: Number.parseInt(process.env.POSTGRES_PORT || '5432', 10),
   database: process.env.POSTGRES_DB || 'quatrain_test',
   user: process.env.POSTGRES_USER || 'postgres',
   password: process.env.POSTGRES_PASSWORD || 'password',
}

function randomSchema(prefix: string): string {
   return `${prefix}_${randomBytes(4).toString('hex')}`
}

function createSqlLoader(): MigrationLoaderInterface {
   return {
      accepts(filePath: string): boolean {
         return filePath.endsWith('.sql')
      },
      async load(
         filePath: string,
         content: Uint8Array
      ): Promise<MigrationInterface> {
         const match = /^(\d+)_([^.]+)(?:\.(notx))?\.sql$/.exec(filePath)
         const version = match ? match[1] : ''
         const name = match ? match[2] : filePath
         const transactional = !(match && match[3] === 'notx')
         const sql = new TextDecoder('utf-8').decode(content)
         return {
            version,
            name,
            kind: 'sql',
            checksum: migrationChecksum(content),
            transactional,
            async up(context): Promise<void> {
               if (!isSqlScriptSession(context.session)) {
                  throw new Error('no script session')
               }
               await context.session.runScript(sql)
            },
         }
      },
   }
}

describe('PostgresMigrationTarget (real Postgres)', () => {
   const adapter = new PostgresAdapter({
      config: { ...connection, max: 4 },
   })

   let tempDir: string
   let trackingSchema: string
   let objectSchema: string

   beforeEach(async () => {
      Migration.clearLoaders()
      Migration.clearTargets()
      Migration.addLoader(createSqlLoader())

      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quatrain-pg-mig-'))
      trackingSchema = randomSchema('mig')
      objectSchema = randomSchema('obj')
      await adapter.rawQuery(`CREATE SCHEMA "${objectSchema}"`)
   })

   afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true })
      await adapter.rawQuery(`DROP SCHEMA IF EXISTS "${trackingSchema}" CASCADE`)
      await adapter.rawQuery(`DROP SCHEMA IF EXISTS "${objectSchema}" CASCADE`)
   })

   afterAll(async () => {
      await adapter.disconnect()
   })

   test('creates tracking table, applies 2 migrations, and second run applies nothing', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })
      Migration.addTarget(target, 'primary')

      await fs.writeFile(
         path.join(tempDir, '20261224000001_create_widgets.sql'),
         `CREATE TABLE "${objectSchema}"."widgets" (id serial PRIMARY KEY, name text NOT NULL);`
      )
      await fs.writeFile(
         path.join(tempDir, '20261224000002_seed_widgets.sql'),
         `INSERT INTO "${objectSchema}"."widgets" (name) VALUES ('acme-one'), ('acme-two');`
      )

      const runner = new MigrationRunner()
      const first = await runner.run({ directory: tempDir })

      expect(first.exitCode).toBe(0)
      expect(first.findings).toEqual([])
      expect(first.planned).toEqual(['20261224000001', '20261224000002'])
      expect(first.applied).toEqual(['20261224000001', '20261224000002'])

      const countRes = await adapter.rawQuery(
         `SELECT COUNT(*)::int AS count FROM "${objectSchema}"."widgets"`
      )
      expect(countRes.rows[0].count).toBe(2)

      const second = await runner.run({ directory: tempDir })
      expect(second.exitCode).toBe(0)
      expect(second.planned).toEqual([])
      expect(second.applied).toEqual([])
   })

   test('rolls back the entire file on a failing statement and reports statement index and SQLSTATE', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })
      Migration.addTarget(target, 'primary')

      await fs.writeFile(
         path.join(tempDir, '20261224000001_broken_widgets.sql'),
         [
            `CREATE TABLE "${objectSchema}"."rolled_back" (id int);`,
            `SELECT * FROMM "${objectSchema}"."rolled_back";`,
         ].join('\n')
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual([])
      const failure = report.findings.find((f) => f.code === 'M001')
      expect(failure).toBeDefined()
      expect(failure?.message).toContain('42601')
      expect(failure?.message).toContain('at statement 2')

      const tableCheck = await adapter.rawQuery(
         `SELECT to_regclass($1) AS rel`,
         [`"${objectSchema}"."rolled_back"`]
      )
      expect(tableCheck.rows[0].rel).toBeNull()

      const trackingRows = await adapter.rawQuery(
         `SELECT version FROM "${trackingSchema}"."schema_migrations"`
      )
      expect(trackingRows.rows).toEqual([])
   })

   test('recovers pre-existing objects with existing-objects, emits M005, fills recovered column, and fails on syntax error', async () => {
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY)`
      )

      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         recover: 'existing-objects',
      })
      Migration.addTarget(target, 'primary')

      await fs.writeFile(
         path.join(tempDir, '20261224000001_recover_widgets.sql'),
         [
            `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY);`,
            `CREATE TABLE "${objectSchema}"."gadgets" (id int PRIMARY KEY);`,
         ].join('\n')
      )

      const runner = new MigrationRunner()
      const first = await runner.run({ directory: tempDir })

      expect(first.exitCode).toBe(0)
      expect(first.applied).toEqual(['20261224000001'])
      const m005 = first.findings.filter((f) => f.code === 'M005')
      expect(m005).toEqual([
         {
            code: 'M005',
            level: 'info',
            version: '20261224000001',
            message: 'statement 1 skipped (42P07)',
         },
      ])

      const trackingRes = await adapter.rawQuery(
         `SELECT recovered FROM "${trackingSchema}"."schema_migrations" WHERE version = $1`,
         ['20261224000001']
      )
      expect(trackingRes.rows[0].recovered).toEqual([
         'statement 1 skipped (42P07)',
      ])

      await fs.writeFile(
         path.join(tempDir, '20261224000002_syntax_fail.sql'),
         [
            `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY);`,
            `CREAT TABL broken;`,
         ].join('\n')
      )

      const second = await runner.run({ directory: tempDir })
      expect(second.exitCode).toBe(1)
      expect(second.applied).toEqual([])
      const m001 = second.findings.find((f) => f.code === 'M001')
      expect(m001?.message).toContain('42601')
      expect(m001?.message).toContain('at statement 2')
   })

   test('does not skip unique violation 23505 under existing-objects', async () => {
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY, name text)`
      )
      await adapter.rawQuery(
         `INSERT INTO "${objectSchema}"."widgets" (id, name) VALUES (1, 'acme')`
      )

      await fs.writeFile(
         path.join(tempDir, '20261224000001_seed_dup.sql'),
         [
            `INSERT INTO "${objectSchema}"."widgets" (id, name) VALUES (1, 'acme');`,
            `INSERT INTO "${objectSchema}"."widgets" (id, name) VALUES (2, 'widget');`,
         ].join('\n')
      )

      const runner = new MigrationRunner()

      const objectsTarget = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         recover: 'existing-objects',
      })
      Migration.addTarget(objectsTarget, 'primary', true)
      const failed = await runner.run({ directory: tempDir })
      expect(failed.exitCode).toBe(1)
      expect(failed.applied).toEqual([])
      const m001 = failed.findings.find((f) => f.code === 'M001')
      expect(m001?.message).toContain('23505')
      expect(m001?.message).toContain('at statement 1')

      const countRes = await adapter.rawQuery(
         `SELECT COUNT(*)::int AS count FROM "${objectSchema}"."widgets"`
      )
      expect(countRes.rows[0].count).toBe(1)
   })

   test('supports non-transactional CREATE INDEX CONCURRENTLY and leaves started row on failure for M013', async () => {
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."widgets" (id serial PRIMARY KEY, name text)`
      )

      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })
      Migration.addTarget(target, 'primary')

      await fs.writeFile(
         path.join(tempDir, '20261224000001_idx_widgets.notx.sql'),
         `CREATE INDEX CONCURRENTLY idx_widgets_name ON "${objectSchema}"."widgets" (name);`
      )

      const runner = new MigrationRunner()
      const ok = await runner.run({ directory: tempDir })
      expect(ok.exitCode).toBe(0)
      expect(ok.applied).toEqual(['20261224000001'])

      await fs.writeFile(
         path.join(tempDir, '20261224000002_fail_notx.notx.sql'),
         [
            `CREATE INDEX CONCURRENTLY idx_widgets_id ON "${objectSchema}"."widgets" (id);`,
            `SELECT * FROMM "${objectSchema}"."widgets";`,
         ].join('\n')
      )

      const failed = await runner.run({ directory: tempDir })
      expect(failed.exitCode).toBe(1)
      expect(failed.applied).toEqual([])
      expect(
         failed.findings.some(
            (f) =>
               f.code === 'M001' &&
               f.message.includes('42601') &&
               f.message.includes('at statement 2')
         )
      ).toBe(true)

      const rowRes = await adapter.rawQuery(
         `SELECT status FROM "${trackingSchema}"."schema_migrations" WHERE version = $1`,
         ['20261224000002']
      )
      expect(rowRes.rows[0].status).toBe('started')

      const nextRun = await runner.run({ directory: tempDir })
      expect(nextRun.exitCode).toBe(1)
      expect(
         nextRun.findings.some(
            (f) =>
               f.code === 'M013' &&
               f.level === 'error' &&
               f.version === '20261224000002'
         )
      ).toBe(true)
   })

   test('times out with M008 when another target holds the lock on the same tracking table', async () => {
      const firstTarget = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         lockPollIntervalMs: 10,
      })
      const secondTarget = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         lockPollIntervalMs: 10,
      })

      await firstTarget.withSession(async (session) => {
         await session.lock('quatrain.migration', 1000)
         try {
            Migration.addTarget(secondTarget, 'primary', true)
            await fs.writeFile(
               path.join(tempDir, '20261224000001_locked.sql'),
               `SELECT 1;`
            )

            const runner = new MigrationRunner()
            const report = await runner.run({
               directory: tempDir,
               lockTimeoutMs: 60,
            })

            expect(report.exitCode).toBe(1)
            expect(report.applied).toEqual([])
            expect(
               report.findings.some(
                  (f) => f.code === 'M008' && f.level === 'error'
               )
            ).toBe(true)
         } finally {
            await session.unlock('quatrain.migration')
         }
      })
   })

   test('supabase profile creates columns, preserves existing extra columns, defaults statements to empty, and redacts passwords when storeStatements is true', async () => {
      // 1. Fresh schema with supabase profile (default storeStatements: false)
      const freshTarget = new PostgresMigrationTarget({
         adapter,
         profile: 'supabase',
         tracking: { schema: trackingSchema },
      })
      Migration.addTarget(freshTarget, 'primary', true)

      await fs.writeFile(
         path.join(tempDir, '20261224000001_supa_widgets.sql'),
         [
            `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY);`,
            `INSERT INTO "${objectSchema}"."widgets" (id) VALUES (1);`,
         ].join('\n')
      )

      const runner = new MigrationRunner()
      const freshReport = await runner.run({ directory: tempDir })
      expect(freshReport.exitCode).toBe(0)
      expect(freshReport.applied).toEqual(['20261224000001'])

      const freshRow = await adapter.rawQuery(
         `SELECT version, statements, name, kind, status, duration_ms, recovered FROM "${trackingSchema}"."schema_migrations" WHERE version = $1`,
         ['20261224000001']
      )
      expect(freshRow.rows[0].statements).toEqual([])
      expect(freshRow.rows[0].status).toBe('done')

      // 2. With storeStatements: true, statements are stored and passwords redacted
      const roleName = `acme_s_${randomBytes(3).toString('hex')}`
      try {
         const storingTarget = new PostgresMigrationTarget({
            adapter,
            profile: 'supabase',
            tracking: { schema: trackingSchema },
            storeStatements: true,
         })
         Migration.addTarget(storingTarget, 'primary', true)

         await fs.writeFile(
            path.join(tempDir, '20261224000002_supa_store.sql'),
            [
               `CREATE ROLE "${roleName}" PASSWORD 'S3cr3t-acme-pw';`,
               `ALTER ROLE "${roleName}" ENCRYPTED PASSWORD 'S3cr3t-acme-pw-2';`,
            ].join('\n')
         )

         const storeReport = await runner.run({ directory: tempDir })
         expect(storeReport.exitCode).toBe(0)
         expect(storeReport.applied).toEqual(['20261224000002'])

         const storedRow = await adapter.rawQuery(
            `SELECT statements FROM "${trackingSchema}"."schema_migrations" WHERE version = $1`,
            ['20261224000002']
         )
         expect(storedRow.rows[0].statements).toEqual([
            `CREATE ROLE "${roleName}" PASSWORD '[redacted]'`,
            `ALTER ROLE "${roleName}" ENCRYPTED PASSWORD '[redacted]'`,
         ])
      } finally {
         await adapter.rawQuery(`DROP ROLE IF EXISTS "${roleName}"`)
      }

      // 3. Existing supabase-style table with extra custom column
      const existingSchema = randomSchema('supa')
      try {
         await adapter.rawQuery(`CREATE SCHEMA "${existingSchema}"`)
         await adapter.rawQuery(`
            CREATE TABLE "${existingSchema}"."schema_migrations" (
               version text primary key,
               statements text[],
               name text,
               custom_note text default 'keep-me'
            )
         `)

         const existingTarget = new PostgresMigrationTarget({
            adapter,
            profile: 'supabase',
            tracking: { schema: existingSchema },
         })
         await existingTarget.withSession(async (session) => {
            await session.ensureTracking()
         })

         const colsRes = await adapter.rawQuery(
            `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'schema_migrations'`,
            [existingSchema]
         )
         const colNames = colsRes.rows.map((r: { column_name: string }) => r.column_name)
         expect(colNames).toContain('custom_note')
         expect(colNames).toContain('kind')
         expect(colNames).toContain('checksum')
         expect(colNames).toContain('status')
         expect(colNames).toContain('applied_at')
         expect(colNames).toContain('duration_ms')
         expect(colNames).toContain('recovered')
      } finally {
         await adapter.rawQuery(`DROP SCHEMA IF EXISTS "${existingSchema}" CASCADE`)
      }
   })

   test('applied() returns empty array when tracking table does not exist yet', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })

      await target.withSession(async (session) => {
         const rows = await session.applied()
         expect(rows).toEqual([])
      })
   })

   test('never leaks SQL statement passwords or connection password in findings, recovered entries, or logs', async () => {
      const secretPw = 'S3cr3t-acme-pw'
      const roleName = `acme_x_${randomBytes(3).toString('hex')}`
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         recover: 'existing-objects',
      })
      Migration.addTarget(target, 'primary', true)

      await fs.writeFile(
         path.join(tempDir, '20261224000001_secret_role.sql'),
         [
            `CREATE ROLE "${roleName}" PASSWORD '${secretPw}';`,
            `SELECT * FROMM "${objectSchema}"."nonexistent";`,
         ].join('\n')
      )

      const capturedLogs: string[] = []
      const capture = (...args: unknown[]): void => {
         capturedLogs.push(args.map((a) => String(a)).join(' '))
      }

      const spies = [
         jest.spyOn(Migration, 'debug').mockImplementation(capture),
         jest.spyOn(Migration, 'info').mockImplementation(capture),
         jest.spyOn(Migration, 'warn').mockImplementation(capture),
         jest.spyOn(Migration, 'error').mockImplementation(capture),
         jest.spyOn(Backend, 'debug').mockImplementation(capture),
         jest.spyOn(Backend, 'info').mockImplementation(capture),
         jest.spyOn(Backend, 'warn').mockImplementation(capture),
         jest.spyOn(Backend, 'error').mockImplementation(capture),
      ]

      try {
         const runner = new MigrationRunner()
         const report = await runner.run({ directory: tempDir })

         expect(report.exitCode).toBe(1)
         expect(report.findings.some((f) => f.code === 'M001')).toBe(true)

         for (const finding of report.findings) {
            expect(finding.message).not.toContain(secretPw)
            if (connection.password) {
               expect(finding.message).not.toContain(connection.password)
            }
         }
         for (const line of capturedLogs) {
            expect(line).not.toContain(secretPw)
            if (connection.password) {
               expect(line).not.toContain(connection.password)
            }
         }

         const trackingRows = await adapter.rawQuery(
            `SELECT recovered FROM "${trackingSchema}"."schema_migrations"`
         )
         for (const row of trackingRows.rows) {
            const entries: string[] = Array.isArray(row.recovered) ? row.recovered : []
            for (const entry of entries) {
               expect(entry).not.toContain(secretPw)
               if (connection.password) {
                  expect(entry).not.toContain(connection.password)
               }
            }
         }
      } finally {
         for (const spy of spies) {
            spy.mockRestore()
         }
         await adapter.rawQuery(`DROP ROLE IF EXISTS "${roleName}"`)
      }
   })

   test('supports transactional code migrations using PostgresMigrationSessionInterface.query', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })

      await target.withSession(async (session) => {
         await session.ensureTracking()
         await session.applyAndRecord(
            {
               version: '20261224000001',
               name: 'code_widgets',
               kind: 'code',
               checksum: 'd'.repeat(64),
               transactional: true,
               async up(context): Promise<void> {
                  const pgSession =
                     context.session as PostgresMigrationSessionInterface
                  await pgSession.query(
                     `CREATE TABLE "${objectSchema}"."code_widgets" (id int PRIMARY KEY, label text)`
                  )
                  await pgSession.query(
                     `INSERT INTO "${objectSchema}"."code_widgets" (id, label) VALUES ($1, $2)`,
                     [1, 'acme-code']
                  )
               },
            },
            {
               dryRun: false,
               context: {
                  session,
                  backend: adapter,
                  logger: {
                     debug() {},
                     info() {},
                     warn() {},
                     error() {},
                  },
                  dryRun: false,
               },
            }
         )

         const applied = await session.applied()
         expect(applied.map((r) => r.version)).toEqual(['20261224000001'])
      })

      const res = await adapter.rawQuery(
         `SELECT label FROM "${objectSchema}"."code_widgets" WHERE id = 1`
      )
      expect(res.rows[0].label).toBe('acme-code')
   })

   test('discards the session connection so a subsequent session acquires the lock immediately even when unlock fails', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         lockPollIntervalMs: 10,
      })
      const realWithSession = target.withSession.bind(target)
      jest.spyOn(target, 'withSession').mockImplementationOnce(
         async <T>(
            fn: (session: PostgresMigrationSessionInterface) => Promise<T>
         ): Promise<T> => {
            return realWithSession(async (session) => {
               jest.spyOn(session, 'unlock').mockRejectedValueOnce(
                  new Error('forced unlock failure')
               )
               return fn(session)
            })
         }
      )

      Migration.addTarget(target, 'primary', true)
      await fs.writeFile(
         path.join(tempDir, '20261224000001_discard_lock.sql'),
         `SELECT 1;`
      )

      const runner = new MigrationRunner()
      const first = await runner.run({ directory: tempDir })
      expect(first.exitCode).toBe(0)
      expect(first.findings.some((f) => f.code === 'M015')).toBe(true)

      await target.withSession(async (session) => {
         await session.lock('ignored', 500)
         await session.unlock('ignored')
      })
   })

   test('verifies advisory lock ownership for both positive and negative hashtext resources', async () => {
      let positiveSchema: string | undefined
      let negativeSchema: string | undefined

      for (let i = 0; i < 100 && (!positiveSchema || !negativeSchema); i++) {
         const candidate = `hash_chk_${i}`
         const res = await adapter.rawQuery('SELECT hashtext($1) AS h', [
            `quatrain.migration:${candidate}.schema_migrations`,
         ])
         const hash = Number(res.rows[0].h)
         if (hash > 0 && !positiveSchema) {
            positiveSchema = candidate
         } else if (hash < 0 && !negativeSchema) {
            negativeSchema = candidate
         }
      }

      expect(positiveSchema).toBeDefined()
      expect(negativeSchema).toBeDefined()

      for (const schema of [positiveSchema!, negativeSchema!]) {
         const target = new PostgresMigrationTarget({
            adapter,
            tracking: { schema },
         })
         await target.withSession(async (session) => {
            await session.lock('ignored', 1000)
            await session.unlock('ignored')
         })
      }
   })

   test('rejects script with COMMIT in the middle before executing any statement and leaves no row', async () => {
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY)`
      )
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })
      Migration.addTarget(target, 'primary', true)

      await fs.writeFile(
         path.join(tempDir, '20261224000001_mid_commit.sql'),
         [
            `INSERT INTO "${objectSchema}"."widgets" (id) VALUES (1);`,
            `COMMIT;`,
            `INSERT INTO "${objectSchema}"."widgets" (id) VALUES (2);`,
         ].join('\n')
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })
      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual([])

      const countRes = await adapter.rawQuery(
         `SELECT COUNT(*)::int AS count FROM "${objectSchema}"."widgets"`
      )
      expect(countRes.rows[0].count).toBe(0)
   })

   test('rejects dryRun of a code migration calling query(COMMIT) and persists nothing', async () => {
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY)`
      )
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })

      await target.withSession(async (session) => {
         let caught: unknown
         try {
            await session.dryRun(
               {
                  version: '20261224000001',
                  name: 'code_commit_dry',
                  kind: 'code',
                  checksum: 'e'.repeat(64),
                  transactional: true,
                  supportsDryRun: true,
                  async up(context): Promise<void> {
                     const pgSession =
                        context.session as PostgresMigrationSessionInterface
                     await pgSession.query(
                        `INSERT INTO "${objectSchema}"."widgets" (id) VALUES (1)`
                     )
                     await pgSession.query('COMMIT')
                  },
               },
               {
                  dryRun: true,
                  context: {
                     session,
                     backend: adapter,
                     logger: {
                        debug() {},
                        info() {},
                        warn() {},
                        error() {},
                     },
                     dryRun: true,
                  },
               }
            )
         } catch (err) {
            caught = err
         }
         expect(caught).toBeInstanceOf(MigrationError)
         expect((caught as MigrationError).code).toBe('M006')
      })

      const countRes = await adapter.rawQuery(
         `SELECT COUNT(*)::int AS count FROM "${objectSchema}"."widgets"`
      )
      expect(countRes.rows[0].count).toBe(0)
   })

   test('does not replay a transactional SQL migration on a non-recoverable SQLSTATE (sequence nextval side effect)', async () => {
      await adapter.rawQuery(
         `CREATE SEQUENCE "${objectSchema}"."replay_check_seq"`
      )
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         recover: 'existing-objects',
      })
      Migration.addTarget(target, 'primary', true)

      await fs.writeFile(
         path.join(tempDir, '20261224000001_no_replay.sql'),
         [
            `SELECT nextval('"${objectSchema}"."replay_check_seq"');`,
            `SELECT * FROMM "${objectSchema}"."nonexistent";`,
         ].join('\n')
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })
      expect(report.exitCode).toBe(1)

      const seqRes = await adapter.rawQuery(
         `SELECT last_value::int AS val FROM "${objectSchema}"."replay_check_seq"`
      )
      expect(seqRes.rows[0].val).toBe(1)
   })

   test('rolls back transactional migration when tracking table BEFORE INSERT trigger returns NULL (rowCount 0)', async () => {
      const target = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
      })

      await target.withSession(async (session) => {
         await session.ensureTracking()
      })

      await adapter.rawQuery(`
         CREATE OR REPLACE FUNCTION "${trackingSchema}"."skip_insert"()
         RETURNS trigger AS $$
         BEGIN
            RETURN NULL;
         END;
         $$ LANGUAGE plpgsql
      `)
      await adapter.rawQuery(`
         CREATE TRIGGER trg_skip_insert
         BEFORE INSERT ON "${trackingSchema}"."schema_migrations"
         FOR EACH ROW EXECUTE FUNCTION "${trackingSchema}"."skip_insert"()
      `)

      Migration.addTarget(target, 'primary', true)
      await fs.writeFile(
         path.join(tempDir, '20261224000001_trigger_skip.sql'),
         `CREATE TABLE "${objectSchema}"."should_rollback" (id int PRIMARY KEY);`
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })
      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual([])

      const tableCheck = await adapter.rawQuery(
         `SELECT to_regclass($1) AS rel`,
         [`"${objectSchema}"."should_rollback"`]
      )
      expect(tableCheck.rows[0].rel).toBeNull()
   })

   test('never leaks secrets from real pg error message, detail, where, or internalQuery', async () => {
      const secretPw = 'S3cr3t-acme-pw'
      await adapter.rawQuery(
         `CREATE TABLE "${objectSchema}"."secrets" (val text UNIQUE NOT NULL)`
      )
      await adapter.rawQuery(
         `INSERT INTO "${objectSchema}"."secrets" (val) VALUES ($1)`,
         [secretPw]
      )

      const scenarios: Array<{
         name: string
         field: 'message' | 'detail' | 'where' | 'internalQuery'
         sql: string
      }> = [
         {
            name: 'message',
            field: 'message',
            sql: `SELECT '${secretPw}'::int;`,
         },
         {
            name: 'detail',
            field: 'detail',
            sql: `INSERT INTO "${objectSchema}"."secrets" (val) VALUES ('${secretPw}');`,
         },
         {
            name: 'where',
            field: 'where',
            sql: `DO $$ BEGIN EXECUTE 'SELECT 1 / 0 -- ${secretPw}'; END; $$;`,
         },
         {
            name: 'internal_query',
            field: 'internalQuery',
            sql: `DO $$ BEGIN EXECUTE 'SELECT ${secretPw} FROM'; END; $$;`,
         },
      ]

      const assertNoSecret = (
         value: unknown,
         secret: string,
         seen: Set<unknown> = new Set()
      ): void => {
         if (typeof value === 'string') {
            expect(value).not.toContain(secret)
            return
         }
         if (value === null || value === undefined || typeof value !== 'object') {
            return
         }
         if (seen.has(value)) {
            return
         }
         seen.add(value)

         if (Array.isArray(value)) {
            for (const item of value) {
               assertNoSecret(item, secret, seen)
            }
            return
         }
         if (value instanceof Map) {
            for (const [k, v] of value.entries()) {
               assertNoSecret(k, secret, seen)
               assertNoSecret(v, secret, seen)
            }
            return
         }
         if (value instanceof Set) {
            for (const item of value.values()) {
               assertNoSecret(item, secret, seen)
            }
            return
         }
         if (value instanceof Error) {
            assertNoSecret(value.name, secret, seen)
            assertNoSecret(value.message, secret, seen)
            assertNoSecret(value.stack, secret, seen)
         }
         for (const key of Reflect.ownKeys(value)) {
            if (typeof key === 'string') {
               expect(key).not.toContain(secret)
            }
            assertNoSecret(Reflect.get(value, key), secret, seen)
         }
      }

      const capturedLogArgs: unknown[][] = []
      const capture = (...args: unknown[]): void => {
         capturedLogArgs.push(args)
      }

      const spies = [
         jest.spyOn(Migration, 'debug').mockImplementation(capture),
         jest.spyOn(Migration, 'info').mockImplementation(capture),
         jest.spyOn(Migration, 'warn').mockImplementation(capture),
         jest.spyOn(Migration, 'error').mockImplementation(capture),
         jest.spyOn(Backend, 'debug').mockImplementation(capture),
         jest.spyOn(Backend, 'info').mockImplementation(capture),
         jest.spyOn(Backend, 'warn').mockImplementation(capture),
         jest.spyOn(Backend, 'error').mockImplementation(capture),
      ]

      try {
         const target = new PostgresMigrationTarget({
            adapter,
            tracking: { schema: trackingSchema },
            recover: 'existing-objects',
         })
         Migration.addTarget(target, 'primary', true)
         const runner = new MigrationRunner()

         for (const scenario of scenarios) {
            // 1. Verify the raw pg error actually carries the secret in the named field
            let rawErr: unknown
            try {
               await adapter.withSession(async (pgSession) => {
                  await pgSession.query(scenario.sql)
               })
            } catch (err) {
               rawErr = err
            }
            expect(rawErr).toBeDefined()
            expect(typeof rawErr).toBe('object')
            expect(rawErr).not.toBeNull()
            const fieldValue = Reflect.get(rawErr as object, scenario.field)
            expect(typeof fieldValue).toBe('string')
            expect(fieldValue).toContain(secretPw)

            // 2. Run through MigrationRunner and assert no leak in findings, recovered, or logs
            const subDir = await fs.mkdtemp(
               path.join(os.tmpdir(), `quatrain-pg-sec-${scenario.name}-`)
            )
            try {
               await fs.writeFile(
                  path.join(subDir, `20261224000001_${scenario.name}.sql`),
                  scenario.sql
               )
               capturedLogArgs.length = 0
               const report = await runner.run({ directory: subDir })
               expect(report.exitCode).toBe(1)
               expect(report.findings.some((f) => f.code === 'M001')).toBe(true)

               assertNoSecret(report.findings, secretPw)
               assertNoSecret(capturedLogArgs, secretPw)

               const trackingRows = await adapter.rawQuery(
                  `SELECT recovered FROM "${trackingSchema}"."schema_migrations"`
               )
               for (const row of trackingRows.rows) {
                  assertNoSecret(row.recovered, secretPw)
               }
            } finally {
               await fs.rm(subDir, { recursive: true, force: true })
            }
         }
      } finally {
         for (const spy of spies) {
            spy.mockRestore()
         }
      }
   })
})
