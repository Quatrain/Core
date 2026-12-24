import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Backend } from '@quatrain/backend'
import {
   isSqlScriptSession,
   Migration,
   migrationChecksum,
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

   test('skips unique violation 23505 only when recover is existing-rows', async () => {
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

      // existing-objects must NOT skip 23505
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

      // existing-rows skips 23505 and inserts the remaining row
      const rowsTarget = new PostgresMigrationTarget({
         adapter,
         tracking: { schema: trackingSchema },
         recover: 'existing-rows',
      })
      Migration.addTarget(rowsTarget, 'primary', true)
      const recovered = await runner.run({ directory: tempDir })
      expect(recovered.exitCode).toBe(0)
      expect(recovered.applied).toEqual(['20261224000001'])
      expect(
         recovered.findings.some(
            (f) =>
               f.code === 'M005' &&
               f.level === 'info' &&
               f.message === 'statement 1 skipped (23505)'
         )
      ).toBe(true)

      const countRes = await adapter.rawQuery(
         `SELECT COUNT(*)::int AS count FROM "${objectSchema}"."widgets"`
      )
      expect(countRes.rows[0].count).toBe(2)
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

   test('supabase profile creates columns, preserves existing extra columns, and fills statements', async () => {
      // 1. Fresh schema with supabase profile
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
      expect(freshRow.rows[0].statements).toEqual([
         `CREATE TABLE "${objectSchema}"."widgets" (id int PRIMARY KEY)`,
         `INSERT INTO "${objectSchema}"."widgets" (id) VALUES (1)`,
      ])
      expect(freshRow.rows[0].status).toBe('done')

      // 2. Existing supabase-style table with extra custom column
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
})
