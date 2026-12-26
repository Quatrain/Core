import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { MemoryMigrationTarget } from '../MemoryMigrationTarget'
import { Migration } from '../Migration'
import { MigrationRunner } from '../MigrationRunner'
import type {
   MigrationSessionInterface,
   SqlScriptSessionInterface,
} from '../types'
import { CodeMigrationLoader } from './CodeMigrationLoader'
import { SqlMigrationLoader } from './SqlMigrationLoader'

class ScriptMemoryMigrationTarget extends MemoryMigrationTarget {
   public readonly executedScripts: string[] = []
   public readonly executionOrder: string[] = []

   async withSession<T>(
      fn: (session: MigrationSessionInterface) => Promise<T>
   ): Promise<T> {
      const executedScripts = this.executedScripts
      const executionOrder = this.executionOrder
      return super.withSession(async (session) => {
         const scriptSession: MigrationSessionInterface &
            SqlScriptSessionInterface = {
            ...session,
            async runScript(sql: string): Promise<void> {
               executedScripts.push(sql)
               executionOrder.push('sql')
            },
         }
         return fn(scriptSession)
      })
   }
}

describe('SqlMigrationLoader and CodeMigrationLoader integration', () => {
   let tempDir: string

   beforeEach(async () => {
      Migration.clearLoaders()
      Migration.clearTargets()
      tempDir = await fs.mkdtemp(
         path.join(os.tmpdir(), 'quatrain-mig-loaders-')
      )
   })

   afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true })
   })

   it('applies a SQL migration and a code migration in version order through MigrationRunner', async () => {
      const target = new ScriptMemoryMigrationTarget({
         backend: { name: 'acme-db' },
      })
      const sqlText = 'CREATE TABLE acme_widgets (id INT PRIMARY KEY);'
      const sqlFile = '20261216000001_create_widgets.sql'
      const codeFile = '20261216000002_seed_widgets.js'

      await fs.writeFile(path.join(tempDir, sqlFile), sqlText)
      await fs.writeFile(
         path.join(tempDir, codeFile),
         'export async function up() {}'
      )

      const codeLoader = new CodeMigrationLoader({
         directory: tempDir,
         importer: async (absolutePath: string): Promise<unknown> => {
            if (absolutePath === path.join(tempDir, codeFile)) {
               return {
                  async up(): Promise<void> {
                     target.state.seeded = 'acme-widget'
                     target.executionOrder.push('code')
                  },
               }
            }
            throw new Error(`Unexpected import path: ${absolutePath}`)
         },
      })

      Migration.addTarget(target, 'default')
      Migration.addLoader(new SqlMigrationLoader())
      Migration.addLoader(codeLoader)

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(report.findings).toEqual([])
      expect(report.planned).toEqual(['20261216000001', '20261216000002'])
      expect(report.applied).toEqual(['20261216000001', '20261216000002'])
      expect(target.executedScripts).toEqual([sqlText])
      expect(target.state).toEqual({ seeded: 'acme-widget' })
      expect(target.executionOrder).toEqual(['sql', 'code'])
      expect(target.records.map((r) => `${r.version}:${r.kind}`)).toEqual([
         '20261216000001:sql',
         '20261216000002:code',
      ])
   })
})
