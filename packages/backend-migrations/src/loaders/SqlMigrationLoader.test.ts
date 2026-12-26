import { migrationChecksum } from '../checksum'
import { MigrationError } from '../MigrationError'
import type {
   MigrationContextInterface,
   MigrationLoggerInterface,
   MigrationSessionInterface,
   SqlScriptSessionInterface,
} from '../types'
import { SqlMigrationLoader } from './SqlMigrationLoader'

const createLogger = (): MigrationLoggerInterface => ({
   debug(): void {
      return undefined
   },
   info(): void {
      return undefined
   },
   warn(): void {
      return undefined
   },
   error(): void {
      return undefined
   },
})

const createBaseSession = (): MigrationSessionInterface => ({
   async lock(): Promise<void> {
      return undefined
   },
   async unlock(): Promise<void> {
      return undefined
   },
   async ensureTracking(): Promise<void> {
      return undefined
   },
   async applied() {
      return []
   },
   async applyAndRecord() {
      return { durationMs: 0, recovered: [] }
   },
   async dryRun() {
      return { durationMs: 0, recovered: [] }
   },
})

describe('SqlMigrationLoader', () => {
   const loader = new SqlMigrationLoader()

   describe('accepts', () => {
      it('accepts .sql and .notx.sql file names', () => {
         expect(loader.accepts('20261216000001_create_widgets.sql')).toBe(true)
         expect(loader.accepts('20261216000002_index_widgets.notx.sql')).toBe(
            true
         )
      })

      it('rejects uppercase .SQL and non-sql extensions', () => {
         expect(loader.accepts('20261216000001_create_widgets.SQL')).toBe(false)
         expect(loader.accepts('20261216000001_create_widgets.Sql')).toBe(false)
         expect(loader.accepts('20261216000001_create_widgets.js')).toBe(false)
         expect(loader.accepts('20261216000001_create_widgets.sql.bak')).toBe(
            false
         )
      })
   })

   describe('load', () => {
      it('parses standard .sql file name, checksum, and transactional default', async () => {
         const sql = 'CREATE TABLE acme_widgets (id INT);\r\n'
         const content = new TextEncoder().encode(sql)

         const migration = await loader.load(
            '20261216000001_create_widgets.sql',
            content
         )

         expect(migration.version).toBe('20261216000001')
         expect(migration.name).toBe('create_widgets')
         expect(migration.kind).toBe('sql')
         expect(migration.checksum).toBe(migrationChecksum(content))
         expect(migration.transactional).toBe(true)
         expect(migration.supportsDryRun).toBeUndefined()
      })

      it('sets transactional to false for .notx.sql file names', async () => {
         const content = new TextEncoder().encode(
            'CREATE INDEX CONCURRENTLY idx_widgets ON acme_widgets (id);'
         )

         const migration = await loader.load(
            '20261216000002_index_widgets.notx.sql',
            content
         )

         expect(migration.version).toBe('20261216000002')
         expect(migration.name).toBe('index_widgets')
         expect(migration.transactional).toBe(false)
      })

      it('sets transactional to false for first-line marker with BOM, CRLF, and mixed case', async () => {
         const sqlBody =
            '  -- MiGrAtIoN: No-TrAnSaCtIoN  \r\nCREATE INDEX CONCURRENTLY idx_acme ON acme_widgets (id);\r\n'
         const bodyBytes = new TextEncoder().encode(sqlBody)
         const content = new Uint8Array(3 + bodyBytes.length)
         content.set([0xef, 0xbb, 0xbf], 0)
         content.set(bodyBytes, 3)

         const migration = await loader.load(
            '20261216000003_marker_widgets.sql',
            content
         )

         expect(migration.transactional).toBe(false)
      })

      it('keeps transactional true when marker is not on the first line', async () => {
         const content = new TextEncoder().encode(
            '-- comment\n-- migration: no-transaction\nSELECT 1;'
         )

         const migration = await loader.load(
            '20261216000004_second_line_marker.sql',
            content
         )

         expect(migration.transactional).toBe(true)
      })

      it('throws M012 for invalid SQL migration file names', async () => {
         const content = new TextEncoder().encode('SELECT 1;')

         for (const badName of [
            'create_widgets.sql',
            '20261216000001_create.extra.sql',
            '20261216000001_create_widgets.js',
         ]) {
            let caught: unknown
            try {
               await loader.load(badName, content)
            } catch (err) {
               caught = err
            }
            expect(caught).toBeInstanceOf(MigrationError)
            const migErr = caught as MigrationError
            expect(migErr.code).toBe('M012')
            expect(migErr.message).toContain(
               `not a SQL migration file name: ${badName}`
            )
         }
      })

      it('throws M012 for invalid UTF-8 bytes', async () => {
         const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd])

         let caught: unknown
         try {
            await loader.load('20261216000005_bad_utf8.sql', invalidUtf8)
         } catch (err) {
            caught = err
         }

         expect(caught).toBeInstanceOf(MigrationError)
         const migErr = caught as MigrationError
         expect(migErr.code).toBe('M012')
         expect(migErr.message).toContain('migration file is not valid UTF-8')
      })

      it('invokes session.runScript with the exact decoded SQL text', async () => {
         const sql =
            'CREATE TABLE acme_widgets (id INT PRIMARY KEY);\nINSERT INTO acme_widgets VALUES (1);'
         const content = new TextEncoder().encode(sql)
         const migration = await loader.load(
            '20261216000006_run_script.sql',
            content
         )

         const scripts: string[] = []
         const session: MigrationSessionInterface & SqlScriptSessionInterface =
            {
               ...createBaseSession(),
               async runScript(text: string): Promise<void> {
                  scripts.push(text)
               },
            }
         const context: MigrationContextInterface = {
            session,
            backend: undefined,
            logger: createLogger(),
            dryRun: false,
         }

         await migration.up(context)

         expect(scripts).toEqual([sql])
      })

      it('throws M006 without SQL text when session cannot run SQL scripts', async () => {
         const sql = 'INSERT INTO acme_widgets (secret_col) VALUES (42);'
         const content = new TextEncoder().encode(sql)
         const migration = await loader.load(
            '20261216000007_no_script_session.sql',
            content
         )

         const context: MigrationContextInterface = {
            session: createBaseSession(),
            backend: undefined,
            logger: createLogger(),
            dryRun: false,
         }

         let caught: unknown
         try {
            await migration.up(context)
         } catch (err) {
            caught = err
         }

         expect(caught).toBeInstanceOf(MigrationError)
         const migErr = caught as MigrationError
         expect(migErr.code).toBe('M006')
         expect(migErr.message).toContain(
            'SQL migration needs a target whose session can run SQL scripts'
         )
         expect(migErr.message).not.toContain('acme_widgets')
         expect(migErr.message).not.toContain('secret_col')
      })
   })
})
