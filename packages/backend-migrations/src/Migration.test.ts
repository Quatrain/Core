import { MemoryMigrationTarget } from './MemoryMigrationTarget'
import { Migration } from './Migration'
import { MigrationError } from './MigrationError'
import type { MigrationInterface, MigrationLoaderInterface } from './types'

const createStubLoader = (extension: string): MigrationLoaderInterface => ({
   accepts(filePath: string): boolean {
      return filePath.endsWith(extension)
   },
   async load(filePath: string): Promise<MigrationInterface> {
      return {
         version: '20261216000000',
         name: filePath,
         kind: extension,
         checksum: '0'.repeat(64),
         transactional: true,
         async up(): Promise<void> {
            return undefined
         },
      }
   },
})

describe('Migration registry', () => {
   beforeEach(() => {
      Migration.clearLoaders()
      Migration.clearTargets()
   })

   it('throws MigrationError M006 naming the alias when target is missing', () => {
      let caught: unknown
      try {
         Migration.getTarget('missing')
      } catch (err) {
         caught = err
      }

      expect(caught).toBeInstanceOf(MigrationError)
      const migrationError = caught as MigrationError
      expect(migrationError.code).toBe('M006')
      expect(migrationError.message).toContain('missing')
   })

   it('sets the first added target as default and allows changing it with setDefault', () => {
      const first = new MemoryMigrationTarget()
      const second = new MemoryMigrationTarget()
      const third = new MemoryMigrationTarget()

      Migration.addTarget(first, 'primary')
      Migration.addTarget(second, 'secondary')

      expect(Migration.defaultTarget).toBe('primary')
      expect(Migration.getTarget()).toBe(first)
      expect(Migration.getTarget('secondary')).toBe(second)

      Migration.addTarget(third, 'archive', true)

      expect(Migration.defaultTarget).toBe('archive')
      expect(Migration.getTarget()).toBe(third)
   })

   it('empties the target registry on clearTargets', () => {
      const target = new MemoryMigrationTarget()
      Migration.addTarget(target, 'acme')

      expect(Migration.getTarget('acme')).toBe(target)

      Migration.clearTargets()

      expect(() => Migration.getTarget('acme')).toThrow(MigrationError)
      expect(() => Migration.getTarget()).toThrow(MigrationError)
   })

   it('keeps loaders in insertion order', () => {
      const first = createStubLoader('.first')
      const second = createStubLoader('.second')
      const third = createStubLoader('.third')

      Migration.addLoader(first)
      Migration.addLoader(second)
      Migration.addLoader(third)

      expect(Migration.getLoaders()).toEqual([first, second, third])
   })
})
