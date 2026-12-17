import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { migrationChecksum } from './checksum'
import { discoverMigrations } from './discover'
import { Migration } from './Migration'
import type { MigrationInterface, MigrationLoaderInterface } from './types'

interface TestMigrationPayload {
   set?: Record<string, unknown>
   fail?: boolean
}

const createTestLoader = (): MigrationLoaderInterface => ({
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
         checksum: migrationChecksum(content),
         transactional: true,
         async up(): Promise<void> {
            if (payload.fail) {
               throw new Error('widget failure')
            }
         },
      }
   },
})

describe('discoverMigrations', () => {
   let tempDir: string

   beforeEach(async () => {
      Migration.clearLoaders()
      Migration.clearTargets()
      Migration.addLoader(createTestLoader())
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quatrain-mig-discover-'))
   })

   afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true })
   })

   it('returns migrations sorted by version and ignores sub-directories and dotfiles', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000002_add_widgets.test'),
         JSON.stringify({ set: { second: true } })
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000001_create_widgets.test'),
         JSON.stringify({ set: { first: true } })
      )
      await fs.writeFile(path.join(tempDir, '.hidden_file.test'), '{}')
      await fs.mkdir(path.join(tempDir, 'nested'))
      await fs.writeFile(
         path.join(tempDir, 'nested', '20261216000003_ignored.test'),
         '{}'
      )

      const result = await discoverMigrations(tempDir)

      expect(result.findings).toEqual([])
      expect(result.migrations.map((m) => m.version)).toEqual([
         '20261216000001',
         '20261216000002',
      ])
   })

   it('reports M009 when version is not 14 digits', async () => {
      await fs.writeFile(path.join(tempDir, '9_x.test'), '{}')

      const result = await discoverMigrations(tempDir)

      expect(result.findings).toHaveLength(1)
      expect(result.findings[0].code).toBe('M009')
      expect(result.findings[0].level).toBe('error')
      expect(result.findings[0].file).toBe('9_x.test')
   })

   it('reports M007 when no registered loader accepts a matching file', async () => {
      await fs.writeFile(path.join(tempDir, '20261216000000_x.unknown'), 'acme')

      const result = await discoverMigrations(tempDir)

      expect(result.findings).toHaveLength(1)
      expect(result.findings[0].code).toBe('M007')
      expect(result.findings[0].level).toBe('error')
      expect(result.findings[0].file).toBe('20261216000000_x.unknown')
   })

   it('reports M009 naming both files when two files share the same version', async () => {
      await fs.writeFile(
         path.join(tempDir, '20261216000000_create_widgets.test'),
         '{}'
      )
      await fs.writeFile(
         path.join(tempDir, '20261216000000_update_widgets.test'),
         '{}'
      )

      const result = await discoverMigrations(tempDir)

      const duplicate = result.findings.find((f) => f.code === 'M009')
      expect(duplicate).toBeDefined()
      expect(duplicate?.level).toBe('error')
      expect(duplicate?.message).toContain('20261216000000_create_widgets.test')
      expect(duplicate?.message).toContain('20261216000000_update_widgets.test')
   })
})
