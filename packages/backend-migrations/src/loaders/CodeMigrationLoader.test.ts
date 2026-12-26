import * as path from 'node:path'
import { migrationChecksum } from '../checksum'
import { MigrationError } from '../MigrationError'
import type {
   MigrationContextInterface,
   MigrationLoggerInterface,
   MigrationSessionInterface,
} from '../types'
import { CodeMigrationLoader } from './CodeMigrationLoader'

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

const createContext = (): MigrationContextInterface => {
   const session: MigrationSessionInterface = {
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
   }
   return {
      session,
      backend: { name: 'acme' },
      logger: createLogger(),
      dryRun: false,
   }
}

describe('CodeMigrationLoader', () => {
   const baseDir = '/acme/migrations'

   describe('accepts', () => {
      it('accepts .js, .cjs, and .mjs by default and rejects .ts and .d.ts', () => {
         const loader = new CodeMigrationLoader({ directory: baseDir })

         expect(loader.accepts('20261216000001_seed_widgets.js')).toBe(true)
         expect(loader.accepts('20261216000002_seed_widgets.cjs')).toBe(true)
         expect(loader.accepts('20261216000003_seed_widgets.mjs')).toBe(true)
         expect(loader.accepts('20261216000004_seed_widgets.ts')).toBe(false)
         expect(loader.accepts('20261216000005_seed_widgets.d.ts')).toBe(false)
         expect(loader.accepts('20261216000006_seed_widgets.sql')).toBe(false)
      })

      it('supports custom extensions while still refusing .d.ts files', () => {
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            extensions: ['.ts', '.mjs'],
         })

         expect(loader.accepts('20261216000001_seed_widgets.ts')).toBe(true)
         expect(loader.accepts('20261216000002_seed_widgets.mjs')).toBe(true)
         expect(loader.accepts('20261216000003_seed_widgets.js')).toBe(false)
         expect(loader.accepts('20261216000004_seed_widgets.d.ts')).toBe(false)
      })
   })

   describe('load', () => {
      it('passes the joined absolute path to the importer and loads a default export', async () => {
         const importedPaths: string[] = []
         const calls: MigrationContextInterface[] = []
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            importer: async (absolutePath: string): Promise<unknown> => {
               importedPaths.push(absolutePath)
               return {
                  default: {
                     transactional: false,
                     target: 'analytics',
                     supportsDryRun: true,
                     async up(ctx: MigrationContextInterface): Promise<void> {
                        calls.push(ctx)
                     },
                  },
               }
            },
         })

         const content = new TextEncoder().encode(
            'export default { async up() {} }'
         )
         const migration = await loader.load(
            '20261216000001_seed_widgets.mjs',
            content
         )

         expect(importedPaths).toEqual([
            path.join(baseDir, '20261216000001_seed_widgets.mjs'),
         ])
         expect(migration.version).toBe('20261216000001')
         expect(migration.name).toBe('seed_widgets')
         expect(migration.kind).toBe('code')
         expect(migration.checksum).toBe(migrationChecksum(content))
         expect(migration.transactional).toBe(false)
         expect(migration.target).toBe('analytics')
         expect(migration.supportsDryRun).toBe(true)

         const ctx = createContext()
         await migration.up(ctx)
         expect(calls).toEqual([ctx])
      })

      it('loads named exports with default transactional true', async () => {
         let called = false
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            importer: async (): Promise<unknown> => ({
               async up(): Promise<void> {
                  called = true
               },
            }),
         })

         const content = new TextEncoder().encode('export async function up() {}')
         const migration = await loader.load(
            '20261216000002_named_widgets.js',
            content
         )

         expect(migration.transactional).toBe(true)
         expect(migration.target).toBeUndefined()
         expect(migration.supportsDryRun).toBeUndefined()

         await migration.up(createContext())
         expect(called).toBe(true)
      })

      it('binds this to the exported module object when invoking up', async () => {
         const seenLabels: string[] = []
         const defaultModule = {
            label: 'acme-widget-helper',
            async up(this: { label: string }): Promise<void> {
               seenLabels.push(this.label)
            },
         }
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            importer: async (): Promise<unknown> => ({
               default: defaultModule,
            }),
         })

         const migration = await loader.load(
            '20261216000003_bound_this.js',
            new TextEncoder().encode('export default {}')
         )

         const detachedUp = migration.up
         await detachedUp(createContext())

         expect(seenLabels).toEqual(['acme-widget-helper'])
      })

      it('throws M012 when file name does not match the code migration pattern', async () => {
         let importerCalled = false
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            importer: async (): Promise<unknown> => {
               importerCalled = true
               return { up: async () => undefined }
            },
         })

         let caught: unknown
         try {
            await loader.load(
               'invalid_name.js',
               new TextEncoder().encode('export async function up() {}')
            )
         } catch (err) {
            caught = err
         }

         expect(importerCalled).toBe(false)
         expect(caught).toBeInstanceOf(MigrationError)
         const migErr = caught as MigrationError
         expect(migErr.code).toBe('M012')
         expect(migErr.message).toContain(
            'not a code migration file name: invalid_name.js'
         )
      })

      it('throws M012 when module does not export an up function', async () => {
         for (const badExport of [
            null,
            'not-an-object',
            {},
            { default: {} },
            { up: 'not-a-function' },
         ]) {
            const loader = new CodeMigrationLoader({
               directory: baseDir,
               importer: async (): Promise<unknown> => badExport,
            })

            let caught: unknown
            try {
               await loader.load(
                  '20261216000004_missing_up.js',
                  new TextEncoder().encode('')
               )
            } catch (err) {
               caught = err
            }

            expect(caught).toBeInstanceOf(MigrationError)
            const migErr = caught as MigrationError
            expect(migErr.code).toBe('M012')
            expect(migErr.message).toContain(
               'code migration must export up(context)'
            )
         }
      })

      it('throws M012 naming the field when optional fields have invalid types', async () => {
         const cases: Array<{ field: string; mod: Record<string, unknown> }> = [
            {
               field: 'transactional',
               mod: { up: async () => undefined, transactional: 'false' },
            },
            {
               field: 'target',
               mod: { up: async () => undefined, target: 42 },
            },
            {
               field: 'supportsDryRun',
               mod: { up: async () => undefined, supportsDryRun: 1 },
            },
         ]

         for (const testCase of cases) {
            const loader = new CodeMigrationLoader({
               directory: baseDir,
               importer: async (): Promise<unknown> => testCase.mod,
            })

            let caught: unknown
            try {
               await loader.load(
                  '20261216000005_bad_field.js',
                  new TextEncoder().encode('')
               )
            } catch (err) {
               caught = err
            }

            expect(caught).toBeInstanceOf(MigrationError)
            const migErr = caught as MigrationError
            expect(migErr.code).toBe('M012')
            expect(migErr.message).toContain(testCase.field)
         }
      })

      it('propagates importer errors unchanged', async () => {
         const originalError = new SyntaxError('unexpected token in acme file')
         const loader = new CodeMigrationLoader({
            directory: baseDir,
            importer: async (): Promise<unknown> => {
               throw originalError
            },
         })

         let caught: unknown
         try {
            await loader.load(
               '20261216000006_broken_import.js',
               new TextEncoder().encode('syntax error')
            )
         } catch (err) {
            caught = err
         }

         expect(caught).toBe(originalError)
      })
   })
})
