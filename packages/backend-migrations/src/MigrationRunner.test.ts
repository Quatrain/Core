import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { migrationChecksum } from './checksum'
import { MemoryMigrationTarget } from './MemoryMigrationTarget'
import { Migration } from './Migration'
import { MigrationError } from './MigrationError'
import { MigrationRunner } from './MigrationRunner'
import type {
   MigrationContextInterface,
   MigrationInterface,
   MigrationLoaderInterface,
   MigrationSessionInterface,
   MigrationTargetInterface,
} from './types'

interface TestMigrationPayload {
   set?: Record<string, unknown>
   fail?: boolean
   failMessage?: string
   delayMs?: number
   incrementKey?: string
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
            if (payload.delayMs && payload.delayMs > 0) {
               await new Promise((resolve) =>
                  setTimeout(resolve, payload.delayMs)
               )
            }
            if (target && payload.set) {
               Object.assign(target.state, payload.set)
            }
            if (target && payload.incrementKey) {
               const prev = target.state[payload.incrementKey]
               target.state[payload.incrementKey] =
                  typeof prev === 'number' ? prev + 1 : 1
            }
            if (payload.fail) {
               throw new Error(
                  payload.failMessage ?? `acme migration ${version} failed`
               )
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
      expect(report.findings.some((f) => f.code === 'M002')).toBe(false)
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M018' &&
               f.level === 'info' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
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
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M017' &&
               f.level === 'info' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
      expect(
         report.findings.some(
            (f) => f.code === 'M017' && f.version === '20261216000002'
         )
      ).toBe(false)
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

   it('reports M010 with exit 2 when applied() fails and unlocks the session', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' }, fail: false })
      )
      primary.failApplied = new Error('tracking unavailable')

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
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
      expect(report.findings[0].message).toContain('Error')
      expect(report.findings[0].message).not.toContain('bad content')
      expect(report.planned).toEqual([])
      expect(report.applied).toEqual([])
      expect(primary.records).toEqual([])
      expect(primary.lockCalls).toBe(0)
   })

   it('rolls back state and records when transactional failRecord throws, then applies once on retry', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({
            set: { widget: 'v1' },
            incrementKey: 'runs',
            transactional: true,
         })
      )
      primary.failRecord = new Error('simulated record write failure')

      const runner = new MigrationRunner()
      const failedReport = await runner.run({ directory: tempDir })

      expect(failedReport.exitCode).toBe(1)
      expect(failedReport.applied).toEqual([])
      expect(
         failedReport.findings.some(
            (f) =>
               f.code === 'M001' &&
               f.level === 'error' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
      expect(primary.state).toEqual({})
      expect(primary.records).toEqual([])
      expect(primary.unlockCalls).toBe(primary.lockCalls)

      primary.failRecord = undefined
      const retryReport = await runner.run({ directory: tempDir })

      expect(retryReport.exitCode).toBe(0)
      expect(retryReport.applied).toEqual(['20261216000001'])
      expect(primary.state).toEqual({ widget: 'v1', runs: 1 })
      expect(primary.records).toHaveLength(1)
      expect(primary.records[0].version).toBe('20261216000001')
      expect(primary.records[0].status).toBe('done')
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('leaves a started record on non-transactional failure and reports M013 on next run', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_nontx_widgets.test'),
         JSON.stringify({
            set: { partial: true },
            fail: true,
            transactional: false,
         })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_next_widgets.test'),
         JSON.stringify({ set: { second: true }, transactional: true })
      )

      const runner = new MigrationRunner()
      const firstReport = await runner.run({ directory: tempDir })

      expect(firstReport.exitCode).toBe(1)
      expect(firstReport.applied).toEqual([])
      expect(
         firstReport.findings.some(
            (f) =>
               f.code === 'M001' &&
               f.level === 'error' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
      expect(primary.records).toHaveLength(1)
      expect(primary.records[0].version).toBe('20261216000001')
      expect(primary.records[0].status).toBe('started')
      expect(primary.unlockCalls).toBe(primary.lockCalls)

      const secondReport = await runner.run({ directory: tempDir })

      expect(secondReport.exitCode).toBe(1)
      expect(secondReport.applied).toEqual([])
      expect(
         secondReport.findings.some(
            (f) =>
               f.code === 'M013' &&
               f.level === 'error' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
      expect(primary.state).toEqual({ partial: true })
      expect(primary.unlockCalls).toBe(primary.lockCalls)
   })

   it('reports M014 with exit 2 and closes already-opened sessions when withSession rejects', async () => {
      Migration.clearTargets()
      let alphaOpened = 0
      let alphaClosed = 0
      const alphaTarget = new MemoryMigrationTarget()
      const trackedAlpha: MigrationTargetInterface = {
         backend: alphaTarget.backend,
         async withSession<T>(
            fn: (session: MigrationSessionInterface) => Promise<T>
         ): Promise<T> {
            alphaOpened += 1
            try {
               return await alphaTarget.withSession(fn)
            } finally {
               alphaClosed += 1
            }
         },
      }
      const unavailableBeta: MigrationTargetInterface = {
         async withSession<T>(): Promise<T> {
            throw new Error(
               'dial failed postgres://app:s3cret@db.example.org:5432/acme'
            )
         },
      }
      Migration.addTarget(trackedAlpha, 'alpha')
      Migration.addTarget(unavailableBeta, 'beta')

      await fs.writeFile(
         path.join(tempDir, '20261216000001_alpha_widget.test'),
         JSON.stringify({ set: { a: 1 }, target: 'alpha' })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_beta_widget.test'),
         JSON.stringify({ set: { b: 2 }, target: 'beta' })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
      expect(report.applied).toEqual([])
      expect(alphaOpened).toBe(1)
      expect(alphaClosed).toBe(1)
      expect(alphaTarget.unlockCalls).toBe(alphaTarget.lockCalls)
      const finding = report.findings.find((f) => f.code === 'M014')
      expect(finding).toBeDefined()
      expect(finding?.level).toBe('error')
      expect(finding?.message).toContain('target beta is unavailable')
      expect(finding?.message).not.toContain('s3cret')
   })

   it('returns exit 2 with M012 when loader.accepts() throws and M011 when file read fails', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         '{}'
      )
      Migration.clearLoaders()
      Migration.addLoader({
         accepts(): boolean {
            throw new Error('accepts error')
         },
         async load(): Promise<MigrationInterface> {
            throw new Error('unreachable')
         },
      })

      const runner = new MigrationRunner()
      const acceptsReport = await runner.run({ directory: tempDir })

      expect(acceptsReport.exitCode).toBe(2)
      expect(acceptsReport.findings[0].code).toBe('M012')
      expect(acceptsReport.findings[0].file).toBe(
         '20261216000001_create_widgets.test'
      )
      expect(primary.unlockCalls).toBe(primary.lockCalls)

      if (process.getuid?.() === 0) {
         return
      }

      const filePath = path.join(tempDir, '20261216000001_create_widgets.test')
      Migration.clearLoaders()
      Migration.addLoader(createTestLoader(targets, 'primary'))
      await fs.chmod(filePath, 0o000)

      try {
         const readReport = await runner.run({ directory: tempDir })
         expect(readReport.exitCode).toBe(2)
         expect(readReport.findings[0].code).toBe('M011')
         expect(readReport.findings[0].file).toBe(
            '20261216000001_create_widgets.test'
         )
         expect(primary.unlockCalls).toBe(primary.lockCalls)
      } finally {
         await fs.chmod(filePath, 0o644)
      }
   })

   it('returns exit 2 with M009 when a loader returns a mismatched version', async () => {
      Migration.clearLoaders()
      Migration.addLoader({
         accepts(filePath: string): boolean {
            return filePath.endsWith('.test')
         },
         async load(
            _filePath: string,
            content: Uint8Array
         ): Promise<MigrationInterface> {
            return {
               version: '20261216999999',
               name: 'create_widgets',
               kind: 'test',
               checksum: migrationChecksum(content),
               transactional: true,
               async up(): Promise<void> {
                  return undefined
               },
            }
         },
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         '{}'
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
      expect(report.applied).toEqual([])
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M009' &&
               f.level === 'error' &&
               f.file === '20261216000001_create_widgets.test'
         )
      ).toBe(true)
      expect(primary.lockCalls).toBe(0)
   })

   it('redacts secrets from findings and logs and reports M015 on unlock failure', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_secret_failure.test'),
         JSON.stringify({
            fail: true,
            failMessage:
               'connect failed: postgres://app:s3cret@db.example.org:5432/acme password=s3cret',
         })
      )
      primary.failUnlock = new Error('unlock failed token=s3cret')

      const errorSpy = jest.spyOn(Migration, 'error')
      const warnSpy = jest.spyOn(Migration, 'warn')

      try {
         const runner = new MigrationRunner()
         const report = await runner.run({ directory: tempDir })

         expect(report.exitCode).toBe(1)
         expect(
            report.findings.some(
               (f) => f.code === 'M001' && f.level === 'error'
            )
         ).toBe(true)
         expect(
            report.findings.some(
               (f) => f.code === 'M015' && f.level === 'warning'
            )
         ).toBe(true)

         for (const finding of report.findings) {
            expect(finding.message).not.toContain('s3cret')
         }
         for (const call of errorSpy.mock.calls) {
            for (const arg of call) {
               expect(String(arg)).not.toContain('s3cret')
            }
         }
         for (const call of warnSpy.mock.calls) {
            for (const arg of call) {
               expect(String(arg)).not.toContain('s3cret')
            }
         }
      } finally {
         errorSpy.mockRestore()
         warnSpy.mockRestore()
      }
   })

   it('opens and locks sessions in sorted alias order rather than migration order', async () => {
      Migration.clearTargets()
      const events: string[] = []
      const makeTrackedTarget = (
         alias: string,
         inner: MemoryMigrationTarget
      ): MigrationTargetInterface => ({
         backend: inner.backend,
         async withSession<T>(
            fn: (session: MigrationSessionInterface) => Promise<T>
         ): Promise<T> {
            events.push(`open:${alias}`)
            return inner.withSession(async (session) => {
               const wrapped: MigrationSessionInterface = {
                  ...session,
                  async lock(key: string, timeoutMs: number): Promise<void> {
                     events.push(`lock:${alias}`)
                     return session.lock(key, timeoutMs)
                  },
               }
               return fn(wrapped)
            })
         },
      })

      const zetaInner = new MemoryMigrationTarget()
      const alphaInner = new MemoryMigrationTarget()
      targets.set('zeta', zetaInner)
      targets.set('alpha', alphaInner)
      Migration.addTarget(makeTrackedTarget('zeta', zetaInner), 'zeta')
      Migration.addTarget(makeTrackedTarget('alpha', alphaInner), 'alpha')

      await fs.writeFile(
         path.join(tempDir, '20261216000001_first_on_zeta.test'),
         JSON.stringify({ set: { z: 1 }, target: 'zeta' })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000002_second_on_alpha.test'),
         JSON.stringify({ set: { a: 1 }, target: 'alpha' })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(events).toEqual([
         'open:alpha',
         'open:zeta',
         'lock:alpha',
         'lock:zeta',
      ])
   })

   it('reports M016 warning for out-of-order pending migration and still applies it', async () => {
      const secondFile = path.join(tempDir, '20261216000002_second_widget.test')
      const secondContent = JSON.stringify({ set: { second: true } })
      await fs.writeFile(secondFile, secondContent)
      primary.records.push({
         version: '20261216000002',
         name: 'second_widget',
         kind: 'test',
         checksum: migrationChecksum(new TextEncoder().encode(secondContent)),
         status: 'done',
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000001_earlier_widget.test'),
         JSON.stringify({ set: { earlier: true } })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(report.applied).toEqual(['20261216000001'])
      expect(primary.state).toEqual({ earlier: true })
      expect(
         report.findings.some(
            (f) =>
               f.code === 'M016' &&
               f.level === 'warning' &&
               f.version === '20261216000001'
         )
      ).toBe(true)
   })

   it('applies a migration exactly once when two runners share the same MemoryMigrationTarget concurrently', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000001_concurrent_widget.test'),
         JSON.stringify({ delayMs: 30, incrementKey: 'runs' })
      )

      const [first, second] = await Promise.all([
         new MigrationRunner().run({ directory: tempDir, lockTimeoutMs: 500 }),
         new MigrationRunner().run({ directory: tempDir, lockTimeoutMs: 500 }),
      ])

      const allApplied = [...first.applied, ...second.applied]
      expect(allApplied).toEqual(['20261216000001'])
      expect(primary.state).toEqual({ runs: 1 })
      expect(primary.records).toHaveLength(1)
      expect(primary.unlockCalls).toBe(primary.lockCalls)

      const bothSucceeded = first.exitCode === 0 && second.exitCode === 0
      const oneTimedOut =
         first.findings.some((f) => f.code === 'M008') ||
         second.findings.some((f) => f.code === 'M008')
      expect(bothSucceeded || oneTimedOut).toBe(true)
   })

   it('never leaks raw external error messages across apply, withSession, lock, and loader failures', async () => {
      const secrets = ['abc', 'def', 'tok123', 's3cret']
      const sensitiveMessages = [
         'password=abc,def',
         'Authorization: Bearer tok123',
         'postgres://app:s3cret@db.example.org/acme',
         'line one password=abc,def\nline two Authorization: Bearer tok123\npostgres://app:s3cret@db.example.org/acme',
      ]

      const makeCodedError = (message: string): Error =>
         Object.assign(new RangeError(message), { code: '28P01' })

      const assertNoSecrets = (
         findings: Array<{ message: string }>,
         errorCalls: unknown[][],
         warnCalls: unknown[][],
         infoCalls: unknown[][]
      ): void => {
         for (const finding of findings) {
            for (const secret of secrets) {
               expect(finding.message).not.toContain(secret)
            }
         }
         for (const calls of [errorCalls, warnCalls, infoCalls]) {
            for (const call of calls) {
               for (const arg of call) {
                  const text = String(arg)
                  for (const secret of secrets) {
                     expect(text).not.toContain(secret)
                  }
               }
            }
         }
      }

      const runner = new MigrationRunner()

      for (const rawMsg of sensitiveMessages) {
         const errorSpy = jest.spyOn(Migration, 'error')
         const warnSpy = jest.spyOn(Migration, 'warn')
         const infoSpy = jest.spyOn(Migration, 'info')

         try {
            // 1. Apply failure
            Migration.clearLoaders()
            Migration.clearTargets()
            const applyTarget = new MemoryMigrationTarget()
            Migration.addTarget(applyTarget, 'primary')
            Migration.addLoader({
               accepts(filePath: string): boolean {
                  return filePath.endsWith('.test')
               },
               async load(
                  _filePath: string,
                  content: Uint8Array
               ): Promise<MigrationInterface> {
                  return {
                     version: '20261216000001',
                     name: 'apply_fail',
                     kind: 'test',
                     checksum: migrationChecksum(content),
                     transactional: true,
                     async up(): Promise<void> {
                        throw makeCodedError(rawMsg)
                     },
                  }
               },
            })
            await fs.writeFile(
               path.join(tempDir, '20261216000001_apply_fail.test'),
               '{}'
            )

            const applyReport = await runner.run({ directory: tempDir })
            expect(applyReport.exitCode).toBe(1)
            const applyFinding = applyReport.findings.find(
               (f) => f.code === 'M001'
            )
            expect(applyFinding?.message).toContain('RangeError (28P01)')
            assertNoSecrets(
               applyReport.findings,
               errorSpy.mock.calls,
               warnSpy.mock.calls,
               infoSpy.mock.calls
            )

            // 2. withSession failure
            errorSpy.mockClear()
            warnSpy.mockClear()
            infoSpy.mockClear()
            Migration.clearTargets()
            Migration.addTarget(
               {
                  async withSession<T>(): Promise<T> {
                     throw makeCodedError(rawMsg)
                  },
               },
               'primary'
            )
            const sessionReport = await runner.run({ directory: tempDir })
            expect(sessionReport.exitCode).toBe(2)
            const sessionFinding = sessionReport.findings.find(
               (f) => f.code === 'M014'
            )
            expect(sessionFinding?.message).toContain('RangeError (28P01)')
            assertNoSecrets(
               sessionReport.findings,
               errorSpy.mock.calls,
               warnSpy.mock.calls,
               infoSpy.mock.calls
            )

            // 3. Lock failure
            errorSpy.mockClear()
            warnSpy.mockClear()
            infoSpy.mockClear()
            Migration.clearTargets()
            const innerTarget = new MemoryMigrationTarget()
            Migration.addTarget(
               {
                  async withSession<T>(
                     fn: (session: MigrationSessionInterface) => Promise<T>
                  ): Promise<T> {
                     return innerTarget.withSession(async (session) =>
                        fn({
                           ...session,
                           async lock(): Promise<void> {
                              throw makeCodedError(rawMsg)
                           },
                        })
                     )
                  },
               },
               'primary'
            )
            const lockReport = await runner.run({ directory: tempDir })
            expect(lockReport.exitCode).toBe(1)
            const lockFinding = lockReport.findings.find(
               (f) => f.code === 'M008'
            )
            expect(lockFinding?.message).toContain('RangeError (28P01)')
            assertNoSecrets(
               lockReport.findings,
               errorSpy.mock.calls,
               warnSpy.mock.calls,
               infoSpy.mock.calls
            )

            // 4. Loader failure
            errorSpy.mockClear()
            warnSpy.mockClear()
            infoSpy.mockClear()
            Migration.clearLoaders()
            Migration.addLoader({
               accepts(filePath: string): boolean {
                  return filePath.endsWith('.test')
               },
               async load(): Promise<MigrationInterface> {
                  throw makeCodedError(rawMsg)
               },
            })
            const loaderReport = await runner.run({ directory: tempDir })
            expect(loaderReport.exitCode).toBe(2)
            const loaderFinding = loaderReport.findings.find(
               (f) => f.code === 'M012'
            )
            expect(loaderFinding?.message).toContain('RangeError (28P01)')
            assertNoSecrets(
               loaderReport.findings,
               errorSpy.mock.calls,
               warnSpy.mock.calls,
               infoSpy.mock.calls
            )
         } finally {
            errorSpy.mockRestore()
            warnSpy.mockRestore()
            infoSpy.mockRestore()
         }
      }
   })

   it('returns exit 2 with M012 when a loader returns an invalid migration object', async () => {
      Migration.clearLoaders()
      Migration.addLoader({
         accepts(filePath: string): boolean {
            return filePath.endsWith('.test')
         },
         async load(): Promise<MigrationInterface> {
            return {
               version: '20261216000001',
               name: 'bad_checksum',
               kind: 'test',
               checksum: 'x',
               transactional: true,
               async up(): Promise<void> {
                  return undefined
               },
            }
         },
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000001_bad_checksum.test'),
         '{}'
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
      expect(report.applied).toEqual([])
      expect(report.findings).toHaveLength(1)
      expect(report.findings[0].code).toBe('M012')
      expect(report.findings[0].level).toBe('error')
      expect(report.findings[0].file).toBe('20261216000001_bad_checksum.test')
      expect(report.findings[0].message).toBe(
         'loader returned an invalid migration: checksum'
      )
      expect(primary.lockCalls).toBe(0)
   })

   it('preserves applied migrations and returns exit 1 with M014 when session teardown throws after commits', async () => {
      Migration.clearTargets()
      const inner = new MemoryMigrationTarget()
      targets.set('primary', inner)
      const teardownFailingTarget: MigrationTargetInterface = {
         backend: inner.backend,
         async withSession<T>(
            fn: (session: MigrationSessionInterface) => Promise<T>
         ): Promise<T> {
            await inner.withSession(fn)
            throw Object.assign(
               new Error('close failed password=abc,def'),
               { code: '08006' }
            )
         },
      }
      Migration.addTarget(teardownFailingTarget, 'primary')

      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'committed' }, fail: false })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(1)
      expect(report.planned).toEqual(['20261216000001'])
      expect(report.applied).toEqual(['20261216000001'])
      const finding = report.findings.find((f) => f.code === 'M014')
      expect(finding).toBeDefined()
      expect(finding?.level).toBe('error')
      expect(finding?.message).toContain('Error (08006)')
      expect(finding?.message).not.toContain('abc')
      expect(finding?.message).not.toContain('def')
      expect(inner.records.map((r) => r.version)).toEqual(['20261216000001'])
      expect(inner.state).toEqual({ widget: 'committed' })
   })

   it('treats externally thrown MigrationError as external and keeps engine error messages', async () => {
      const secrets = ['tok123', 'abc', 'def']
      const assertNoSecrets = (
         findings: Array<{ message: string }>,
         errorCalls: unknown[][],
         warnCalls: unknown[][],
         infoCalls: unknown[][]
      ): void => {
         for (const finding of findings) {
            for (const secret of secrets) {
               expect(finding.message).not.toContain(secret)
            }
         }
         for (const calls of [errorCalls, warnCalls, infoCalls]) {
            for (const call of calls) {
               for (const arg of call) {
                  const text = String(arg)
                  for (const secret of secrets) {
                     expect(text).not.toContain(secret)
                  }
               }
            }
         }
      }

      const runner = new MigrationRunner()
      const errorSpy = jest.spyOn(Migration, 'error')
      const warnSpy = jest.spyOn(Migration, 'warn')
      const infoSpy = jest.spyOn(Migration, 'info')

      try {
         // 1. Loader throws external MigrationError
         Migration.clearLoaders()
         Migration.addLoader({
            accepts(filePath: string): boolean {
               return filePath.endsWith('.test')
            },
            async load(): Promise<MigrationInterface> {
               throw new MigrationError(
                  'M012',
                  'Authorization: Bearer tok123 password=abc,def'
               )
            },
         })
         await fs.writeFile(
            path.join(tempDir, '20261216000001_ext_mig_error.test'),
            '{}'
         )

         const loaderReport = await runner.run({ directory: tempDir })
         expect(loaderReport.exitCode).toBe(2)
         const loaderFinding = loaderReport.findings.find(
            (f) => f.code === 'M012'
         )
         expect(loaderFinding?.message).toContain('MigrationError (M012)')
         assertNoSecrets(
            loaderReport.findings,
            errorSpy.mock.calls,
            warnSpy.mock.calls,
            infoSpy.mock.calls
         )

         // 2. Target applyAndRecord throws external MigrationError
         errorSpy.mockClear()
         warnSpy.mockClear()
         infoSpy.mockClear()
         Migration.clearLoaders()
         Migration.clearTargets()
         const innerTarget = new MemoryMigrationTarget()
         Migration.addTarget(
            {
               async withSession<T>(
                  fn: (session: MigrationSessionInterface) => Promise<T>
               ): Promise<T> {
                  return innerTarget.withSession(async (session) =>
                     fn({
                        ...session,
                        async applyAndRecord(): Promise<never> {
                           throw new MigrationError(
                              'M012',
                              'Authorization: Bearer tok123 password=abc,def'
                           )
                        },
                     })
                  )
               },
            },
            'primary'
         )
         Migration.addLoader(createTestLoader(targets, 'primary'))

         const applyReport = await runner.run({ directory: tempDir })
         expect(applyReport.exitCode).toBe(1)
         const applyFinding = applyReport.findings.find(
            (f) => f.code === 'M001'
         )
         expect(applyFinding?.message).toContain('MigrationError (M012)')
         assertNoSecrets(
            applyReport.findings,
            errorSpy.mock.calls,
            warnSpy.mock.calls,
            infoSpy.mock.calls
         )

         // 3. Engine error (unknown target alias M006) keeps its own message with alias
         await fs.writeFile(
            path.join(tempDir, '20261216000001_ext_mig_error.test'),
            JSON.stringify({ target: 'unknown_alias' })
         )
         const engineReport = await runner.run({ directory: tempDir })
         expect(engineReport.exitCode).toBe(2)
         const engineFinding = engineReport.findings.find(
            (f) => f.code === 'M006'
         )
         expect(engineFinding?.message).toContain('unknown_alias')
      } finally {
         errorSpy.mockRestore()
         warnSpy.mockRestore()
         infoSpy.mockRestore()
      }
   })

   it('resolves with M012 and exit 2 without leaking secrets when a loaded migration getter throws', async () => {
      Migration.clearLoaders()
      Migration.addLoader({
         accepts(filePath: string): boolean {
            return filePath.endsWith('.test')
         },
         async load(): Promise<MigrationInterface> {
            return {
               get version(): string {
                  throw new Error('boom password=x')
               },
               name: 'getter_boom',
               kind: 'test',
               checksum: '0'.repeat(64),
               transactional: true,
               async up(): Promise<void> {
                  return undefined
               },
            }
         },
      })
      await fs.writeFile(
         path.join(tempDir, '20261216000001_getter_throws.test'),
         '{}'
      )

      const errorSpy = jest.spyOn(Migration, 'error')
      const warnSpy = jest.spyOn(Migration, 'warn')
      const infoSpy = jest.spyOn(Migration, 'info')

      try {
         const runner = new MigrationRunner()
         const report = await runner.run({ directory: tempDir })

         expect(report.exitCode).toBe(2)
         expect(report.applied).toEqual([])
         expect(report.findings).toHaveLength(1)
         expect(report.findings[0].code).toBe('M012')
         expect(report.findings[0].level).toBe('error')
         expect(report.findings[0].file).toBe(
            '20261216000001_getter_throws.test'
         )
         for (const finding of report.findings) {
            expect(finding.message).not.toContain('boom')
            expect(finding.message).not.toContain('password=x')
         }
         for (const calls of [
            errorSpy.mock.calls,
            warnSpy.mock.calls,
            infoSpy.mock.calls,
         ]) {
            for (const call of calls) {
               for (const arg of call) {
                  const text = String(arg)
                  expect(text).not.toContain('boom')
                  expect(text).not.toContain('password=x')
               }
            }
         }
      } finally {
         errorSpy.mockRestore()
         warnSpy.mockRestore()
         infoSpy.mockRestore()
      }
   })

   it('reports M004 with exit 2 when lock throws a MigrationError with code M004', async () => {
      Migration.clearTargets()
      const inner = new MemoryMigrationTarget()
      Migration.addTarget(
         {
            async withSession<T>(
               fn: (session: MigrationSessionInterface) => Promise<T>
            ): Promise<T> {
               return inner.withSession(async (session) =>
                  fn({
                     ...session,
                     async lock(): Promise<void> {
                        throw new MigrationError(
                           'M004',
                           'connection goes through a transaction pooler'
                        )
                     },
                  })
               )
            },
         },
         'primary'
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' } })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(2)
      expect(report.applied).toEqual([])
      expect(report.findings).toHaveLength(1)
      expect(report.findings[0].code).toBe('M004')
      expect(report.findings[0].level).toBe('error')
      expect(report.findings[0].message).toBe('MigrationError (M004)')
   })

   it('emits one M005 info finding per recovered entry returned by applyAndRecord', async () => {
      Migration.clearTargets()
      const inner = new MemoryMigrationTarget()
      targets.set('primary', inner)
      Migration.addTarget(
         {
            backend: inner.backend,
            async withSession<T>(
               fn: (session: MigrationSessionInterface) => Promise<T>
            ): Promise<T> {
               return inner.withSession(async (session) =>
                  fn({
                     ...session,
                     async applyAndRecord(migration, opts) {
                        const report = await session.applyAndRecord(
                           migration,
                           opts
                        )
                        return {
                           ...report,
                           recovered: [
                              'statement 1 skipped (42P07)',
                              'statement 3 skipped (42701)',
                           ],
                        }
                     },
                  })
               )
            },
         },
         'primary'
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000001_recover_widgets.test'),
         JSON.stringify({ set: { widget: 'v1' } })
      )

      const runner = new MigrationRunner()
      const report = await runner.run({ directory: tempDir })

      expect(report.exitCode).toBe(0)
      expect(report.applied).toEqual(['20261216000001'])
      const m005 = report.findings.filter((f) => f.code === 'M005')
      expect(m005).toEqual([
         {
            code: 'M005',
            level: 'info',
            version: '20261216000001',
            message: 'statement 1 skipped (42P07)',
         },
         {
            code: 'M005',
            level: 'info',
            version: '20261216000001',
            message: 'statement 3 skipped (42701)',
         },
      ])
   })
})
