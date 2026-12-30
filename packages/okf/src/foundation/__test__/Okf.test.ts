import { Core } from '@quatrain/core'
import {
   Okf,
   OkfUnsupportedVersionError,
   OkfVersionModuleInterface,
   BundleFileSystemInterface,
} from '../index'

const versionModule = (version: string): OkfVersionModuleInterface => ({
   version,
   specRef: { commit: 'abc1234', url: 'https://example.org/spec' },
})

const memoryFileSystem = (): BundleFileSystemInterface => ({
   list: async () => [],
   read: async () => '',
   write: async () => undefined,
   remove: async () => undefined,
   exists: async () => false,
})

describe('Okf foundation', () => {
   afterEach(() => {
      Okf.clearVersions()
      Okf.clearAdapters()
   })

   it('extends Core and owns its logger scope', () => {
      expect(Object.getPrototypeOf(Okf)).toBe(Core)
      expect(Okf.logger).toBeDefined()
      expect(Okf.logger).not.toBe(Core.logger)
   })

   describe('version registry', () => {
      it('registers versions and returns them in ascending order', () => {
         Okf.registerVersion(versionModule('0.3'))
         Okf.registerVersion(versionModule('0.2'))
         Okf.registerVersion(versionModule('0.10'))

         expect(Okf.versions).toEqual(['0.2', '0.3', '0.10'])
         expect(Okf.getVersion('0.3').version).toBe('0.3')
         expect(Okf.hasVersion('0.2')).toBe(true)
         expect(Okf.hasVersion('0.4')).toBe(false)
      })

      it('exposes the highest registered version as latest', () => {
         Okf.registerVersion(versionModule('0.2'))
         Okf.registerVersion(versionModule('0.3'))

         expect(Okf.latestVersion).toBe('0.3')
      })

      it('fails fast when no version is registered and latest is requested', () => {
         expect(() => Okf.latestVersion).toThrow(OkfUnsupportedVersionError)
      })

      it('fails fast on an unknown version, naming the supported ones', () => {
         Okf.registerVersion(versionModule('0.2'))

         expect(() => Okf.getVersion('0.9')).toThrow(OkfUnsupportedVersionError)
         expect(() => Okf.getVersion('0.9')).toThrow(/0\.9.*0\.2/)
      })

      it('refuses a second, different module for the same version', () => {
         const first = versionModule('0.2')
         Okf.registerVersion(first)

         expect(() => Okf.registerVersion(first)).not.toThrow()
         expect(() => Okf.registerVersion(versionModule('0.2'))).toThrow(/already registered/)
      })

      it('refuses malformed version strings', () => {
         expect(() => Okf.registerVersion(versionModule('v1'))).toThrow(/version/)
         expect(() => Okf.registerVersion(versionModule(''))).toThrow(/version/)
      })

      it('compares versions numerically', () => {
         expect(Okf.compareVersions('0.2', '0.10')).toBeLessThan(0)
         expect(Okf.compareVersions('1.0', '0.9')).toBeGreaterThan(0)
         expect(Okf.compareVersions('0.3', '0.3')).toBe(0)
      })
   })

   describe('adapter registry', () => {
      it('registers file system adapters by alias and resolves the default', () => {
         const a = memoryFileSystem()
         const b = memoryFileSystem()
         Okf.addAdapter(a, 'a', true)
         Okf.addAdapter(b, 'b')

         expect(Okf.getAdapter()).toBe(a)
         expect(Okf.getAdapter('b')).toBe(b)
      })

      it('fails fast on an unknown alias', () => {
         expect(() => Okf.getAdapter('missing')).toThrow(/Unknown OKF adapter alias: 'missing'/)
      })
   })

   describe('shared statics', () => {
      it('parses actors', () => {
         expect(Okf.parseActor('human:alice')).toEqual({ kind: 'human', id: 'alice' })
         expect(Okf.parseActor('agent/model-1')).toEqual({ kind: 'tool', id: 'agent/model-1' })
         expect(Okf.parseActor('nobody')).toBeUndefined()
      })

      it('formats and checks datetimes', () => {
         const value = Okf.datetime(new Date('2026-01-02T03:04:05.678Z'))
         expect(value).toBe('2026-01-02T03:04:05Z')
         expect(Okf.isDatetime(value)).toBe(true)
         expect(Okf.isDatetime('2026-01-02')).toBe(false)
      })

      it('normalises bundle paths and refuses escapes', () => {
         expect(Okf.normalizeBundlePath('/a/b/../c.md')).toBe('a/c.md')
         expect(Okf.normalizeBundlePath('a/./b.md')).toBe('a/b.md')
         expect(() => Okf.normalizeBundlePath('../outside.md')).toThrow(/outside the bundle/)
         expect(() => Okf.normalizeBundlePath('a/../../outside.md')).toThrow(/outside the bundle/)
      })
   })
})
