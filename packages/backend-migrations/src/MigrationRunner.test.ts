import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { migrationChecksum } from './checksum'
import { MemoryMigrationTarget } from './MemoryMigrationTarget'
import { Migration } from './Migration'
import { MigrationRunner } from './MigrationRunner'
import type {
   MigrationContextInterface,
   MigrationInterface,
   MigrationLoaderInterface,
} from './types'

interface TestMigrationPayload {
   set?: Record<string, unknown>
   fail?: boolean
   target?: string
   transactional?: boolean
   supportsDryRun?: boolean
}

const createTestLoader = (
   targets: Map<string, MemoryMigrationTarget>,
   defaultAlias: string,
   onDryRun?: (version: string, context: MigrationContextInterface) => void
): MigrationLoaderInterface => ({
   accepts(filePath: string): boolean {
      return filePath.endsWith('.test')
   },
   async load(filePath: string, content: Uint8Array): Promise<MigrationInterface> {
      const match = /^(\d+)_([^.]+)\.(.+)$/.exec(filePath)
      const version = match ? match[1] : ''
      const name = match ? match[2] : filePath
      const payload = JSON.parse(
         new TextDecoder('utf-8').decode(content)
      ) as TestMigrationPayload

      return {
         version,
         name,
         kind: 'test',
         target: payload.target,
         checksum: migrationChecksum(content),
         transactional: payload.transactional ?? true,
         supportsDryRun: payload.supportsDryRun,
         async up(context: MigrationContextInterface): Promise<void> {
            if (context.dryRun) {
               if (onDryRun) {
                  onDryRun(version, context)
               }
               return
            }
            const alias = payload.target ?? defaultAlias
            const target = targets.get(alias)
            if (target && payload.set) {
               Object.assign(target.state, payload.set)
            }
            if (payload.fail) {
               throw new Error(`acme migration ${version} failed`)
            }
         },
      }
   },
})

describe('MigrationRunner', () => {
   let tempDir: string
   let primary: MemoryMigrationTarget
   let secondary: MemoryMigrationTarget
   let targets: Map<string, MemoryMigrationTarget>
   let dryRunCalls: Array<{ version: string; dryRun: boolean }>

   beforeEach(async () => {
      Migration.clearLoaders()
      Migration.clearTargets()
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quatrain-mig-runner-'))
      primary = new MemoryMigrationTarget({ backend: { name: 'acme-primary' } })
      secondary = new MemoryMigrationTarget({ backend: { name: 'acme-secondary' } })
      targets = new Map<string, MemoryMigrationTarget>([
         ['primary', primary],
         ['secondary', secondary],
      ])
      dryRunCalls = []

      Migration.addTarget(primary, 'primary')
      Migration.addTarget(secondary, 'secondary')
      Migration.addLoader(
         createTestLoader(targets, 'primary', (version, context) => {
            dryRunCalls.push({ version, dryRun: context.dryRun })
         })
      )
   })

   afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true })
   })

   it('applies two pending migrations in version order and is idempotent on second run', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_update_widgets.test'),
         JSON.stringify({ set: { widget: 'v2', domain: 'example.org' }, fail: false })
      )

      const runner = new MigrationRunner()
      const firstRun = await runner.run({ directory: tempDir })

      expect(firstRun.exitCode).toBe(0)
      expect(firstRun.findings).toEqual([])
      expect(firstRun.planned).toEqual(['20261216000001', '20261216000002'])
      expect(firstRun.applied).toEqual(['20261216000001', '20261216000002'])
      expect(primary.state).toEqual({ widget: 'v2', domain: 'example.org' })
      expect(primary.records.map((r) => r.version)).toEqual([
         '20261216000001',
         '20261216000002',
      ])
      expect(primary.unlockCalls).toBe(primary.lockCalls)

      const secondRun = await runner.run({ directory: tempDir })

      expect(secondRun.exitCode).toBe(0)
      expect(secondRun.planned).toEqual([])
      expect(secondRun.applied).toEqual([])
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('records each migration on its own target when multiple targets are used', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'acme' }, fail: false })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_secondary_widgets.test'),
         JSON.stringify({
            set: { host: 'example.org' },
            fail: false,
            target: 'secondary',
         })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(report.applied).toEqual(['20261216000001', '20261216000002'])
      expect(primary.records.map((r) => r.version)).toEqual(['20261216000001'])
      expect(secondary.records.map((r) => r.version)).toEqual(['20261216000002'])
      expect(primary.state).toEqual({ widget: 'acme' })
      expect(secondary.state).toEqual({ host: 'example.org' })
      expect(primary.unlockCalls).toBe(primary.lockCalls)
      expect(secondary.unlockCalls).toBe(secondary.lockCalls)
   })

   it('reports M002 error on changed checksum and allows proceeding when allowChanged is true', async () => {
      const filePath = path.join(tempDir, '20261216000001_create_widgets.test')
      await fs.writeFile(
         filePath,
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )

      const runner = new MigrationRunner()
      await runner.run({ directory: tempDir })

      await fs.writeFile(
         filePath,
         JSON.stringify({ set: { widget: 'v1-edited' }, fail: false })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_next_widget.test'),
         JSON.stringify({ set: { next: true }, fail: false })
      )

      const strictReport = await runner.run({ directory: tempDir })

      expect(strictReport.exitCode).toBe(1)
      expect(strictReport.applied).toEqual([])
      expect(
         strictReport.findings.some(
            (f) => f.code === 'M002' && f.level === 'error'
         )
      ).toBe(true)
      expect(primary.records.map((r) => r.version)).toEqual(['20261216000001'])

      const allowedReport = await runner.run({
         directory: tempDir,
         allowChanged: true,
      })

      expect(allowedReport.exitCode).toBe(0)
      expect(
         allowedReport.findings.some(
            (f) => f.code === 'M002' && f.level === 'warning'
         )
      ).toBe(true)
      expect(allowedReport.applied).toEqual(['20261216000002'])
      expect(primary.state).toEqual({ widget: 'v1', next: true })
   })

   it('never reports a checksum mismatch for a stored row without checksum', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      primary.records.push({
         version: '20261216000001',
         name: 'create_widgets',
         kind: 'test',
      })

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(report.findings).toEqual([])
      expect(report.planned).toEqual([])
      expect(report.applied).toEqual([])
   })

   it('reports M003 warning when an applied version has no file', async () => {
      primary.records.push({
         version: '20261215000000',
         name: 'legacy_widgets',
         kind: 'test',
         checksum: 'a'.repeat(64),
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M003' &&
               f.level === 'warning' &&
               f.version === '20261215000000'
         )
      ).toBe(true)
      expect(report.applied).toEqual(['20261216000001'])
   })

   it('plans without recording in dryRun and invokes migrations supporting dryRun', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_dry_widgets.test'),
         JSON.stringify({
            set: { widget: 'v2' },
            fail: false,
            supportsDryRun: true,
         })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir, dryRun: true })

      expect(report.exitCode).toBe(0)
      expect(report.planned).toEqual(['20261216000001', '20261216000002'])
      expect(report.applied).toEqual([])
      expect(primary.records).toEqual([])
      expect(primary.state).toEqual({})
      expect(dryRunCalls).toEqual([{ version: '20261216000002', dryRun: true }])
   })

   it('stops on a failing migration, rolls back transactional state, and unlocks', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_first_widget.test'),
         JSON.stringify({ set: { step: 1, first: true }, fail: false })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_broken_widget.test'),
         JSON.stringify({ set: { step: 2, partial: true }, fail: true })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000003_third_widget.test'),
         JSON.stringify({ set: { step: 3, third: true }, fail: false })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual(['20261216000001'])
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M001' &&
               f.level === 'error' &&
               f.version === '20261216000002'
         )
      ).toBe(true)
      expect(primary.records.map((r) => r.version)).toEqual(['20261216000001'])
      expect(primary.state).toEqual({ step: 1, first: true })
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('reports M008 when lock is held until timeout', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      primary.lockHeldBy = 'quatrain.migration'

      const runner = new MigrationRunner()
      const report = await runner.run({
         directory: tempDir,
         lockTimeoutMs: 50,
      })

      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual([])
      expect(
         report.findings.some(
            (f) => f.code === 'M008' && f.level === 'error'
         )
      ).toBe(true)
      expect(primary.records).toEqual([])
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('reports M010 when applied() fails and unlocks the session', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      primary.failApplied = new Error('tracking unavailable')

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(1)
      expect(report.applied).toEqual([])
      expect(
         report.findings.some(
            (f) => f.code === 'M010' && f.level === 'error'
         )
      ).toBe(true)
      expect(primary.records).toEqual([])
      expect(primary.lockCalls).toBe(1)
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('returns exit 2 for unknown target M006 and unhandled file M007', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, target: 'missing' })
      )

      const runner = new MigrationRunner()
      const m006Report = await runner.run({ directory: tempDir })

      expect(m006Report.exitCode).toBe(2)
      expect(m006Report.applied).toEqual([])
      expect(
         m006Report.findings.some(
            (f) => f.code === 'M006' && f.level === 'error'
         )
      ).toBe(true)

      await fs.rm(path.join(tempDir, '20261216000001_create_widgets.test'))
      await fs.writeFile(
         path.join(tempDir, '20261216000002_acme.unknown'),
         'example.org'
      )

      const m007Report = await runner.run({ directory: tempDir })

      expect(m007Report.exitCode).toBe(2)
      expect(m007Report.applied).toEqual([])
      expect(
         m007Report.findings.some(
            (f) => f.code === 'M007' && f.level === 'error'
         )
      ).toBe(true)
   })

   it('reports M011 and returns exit 2 when migrations directory does not exist', async () => {
      const missingDir = path.join(tempDir, 'does-not-exist')
      const runner = new MigrationRunner()
      const report = await runner.run({ directory: missingDir })

      expect(report.exitCode).toBe(2)
      expect(report.findings).toHaveLength(1)
      expect(report.findings[0].code).toBe('M011')
      expect(report.findings[0].level).toBe('error')
      expect(report.findings[0].message).toContain(missingDir)
      expect(report.planned).toEqual([])
      expect(report.applied).toEqual([])
      expect(primary.lockCalls).toBe(0)
   })

   it('reports M012 and returns exit 2 when a loader throws while loading a file', async () => {
      Migration.clearLoaders()
      Migration.addLoader({
         accepts(filePath: string): boolean {
            return filePath.endsWith('.test')
         },
         async load(): Promise<MigrationInterface> {
            throw new Error('bad content')
         },
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000000_x.test'),
         'invalid'
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
      expect(report.findings).toHaveLength(1)
      expect(report.findings[0].code).toBe('M012')
      expect(report.findings[0].level).toBe('error')
      expect(report.findings[0].file).toBe('20261216000000_x.test')
      expect(report.findings[0].message).toContain('bad content')
      expect(report.planned).toEqual([])
      expect(report.applied).toEqual([])
      expect(primary.records).toEqual([])
      expect(primary.lockCalls).toBe(0)
   })
})
