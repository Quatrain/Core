import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface PackageJsonManifest {
   readonly exports?: Record<string, unknown>
}

describe('package.json exports map', () => {
   const manifestPath = join(__dirname, '..', 'package.json')
   const manifest: PackageJsonManifest = JSON.parse(
      readFileSync(manifestPath, 'utf8')
   )

   it('exposes only the root entry point and package.json', () => {
      expect(manifest.exports).toBeDefined()
      const exportKeys = Object.keys(manifest.exports ?? {})

      expect([...exportKeys].sort()).toEqual(['.', './package.json'])
      for (const key of exportKeys) {
         expect(key.startsWith('./src')).toBe(false)
         expect(key.startsWith('./dist')).toBe(false)
      }
   })

   it('maps the root entry point to dist and bun conditions', () => {
      const exportsMap = manifest.exports ?? {}

      expect(exportsMap['.']).toEqual({
         types: './dist/index.d.ts',
         bun: './src/index.ts',
         require: './dist/index.js',
         default: './dist/index.js',
      })
      expect(exportsMap['./package.json']).toBe('./package.json')
   })
})
