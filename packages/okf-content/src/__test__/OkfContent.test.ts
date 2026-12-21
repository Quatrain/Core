import {
   Okf,
   OkfUnsupportedVersionError,
   BundleFileSystemInterface,
} from '@quatrain/okf'
import { OkfContent, OkfContentVersionModuleInterface, okfV0_2 } from '../index'

const memoryBundle = (files: Record<string, string>): BundleFileSystemInterface => ({
   list: async () => Object.keys(files).sort(),
   read: async (path: string) => {
      const key = Okf.normalizeBundlePath(path)
      if (!(key in files)) {
         throw new Error(`missing ${key}`)
      }
      return files[key]
   },
   write: async (path: string, data: string) => {
      files[Okf.normalizeBundlePath(path)] = data
   },
   remove: async (path: string) => {
      delete files[Okf.normalizeBundlePath(path)]
   },
   exists: async (path: string) => Okf.normalizeBundlePath(path) in files,
})

const CONCEPT = [
   '---',
   'type: guide',
   'title: Onboarding',
   'generated:',
   '  by: human:ada',
   '  at: 2026-01-02T03:04:05Z',
   'verified:',
   '  - by: process:review',
   '    at: 2026-01-03T00:00:00Z',
   'x-acme-team: platform',
   '---',
   '',
   'Welcome to example.org.',
   '',
].join('\n')

describe('OkfContent', () => {
   it('extends the Okf foundation', () => {
      expect(Object.getPrototypeOf(OkfContent)).toBe(Okf)
   })

   it('registers the built-in v0.2 module in the shared version registry', () => {
      expect(Okf.hasVersion('0.2')).toBe(true)
      expect(OkfContent.module('0.2')).toBe(okfV0_2)
      expect(okfV0_2.specRef.commit).toBe('56e30af')
   })

   it('fails fast on an unknown version', () => {
      expect(() => OkfContent.module('0.9')).toThrow(OkfUnsupportedVersionError)
   })

   describe('detectVersion', () => {
      it('reads okf_version from the root index', async () => {
         const bundle = memoryBundle({ 'index.md': '---\nokf_version: "0.2"\n---\n\n# Knowledge\n' })
         expect(await OkfContent.detectVersion(bundle)).toEqual({ version: '0.2', declared: true })
      })

      it('treats a bundle without okf_version as v0.2', async () => {
         const bundle = memoryBundle({ 'index.md': '# Knowledge\n' })
         expect(await OkfContent.detectVersion(bundle)).toEqual({ version: '0.2', declared: false })
      })

      it('treats a bundle without root index as v0.2', async () => {
         expect(await OkfContent.detectVersion(memoryBundle({}))).toEqual({
            version: '0.2',
            declared: false,
         })
      })

      it('accepts a numeric okf_version', async () => {
         const bundle = memoryBundle({ 'index.md': '---\nokf_version: 0.2\n---\n' })
         expect((await OkfContent.detectVersion(bundle)).version).toBe('0.2')
      })

      it('fails fast on a declared version that is not registered', async () => {
         const bundle = memoryBundle({ 'index.md': '---\nokf_version: "0.9"\n---\n' })
         await expect(OkfContent.detectVersion(bundle)).rejects.toThrow(OkfUnsupportedVersionError)
      })
   })
})

describe('v0.2 version module', () => {
   const module: OkfContentVersionModuleInterface = okfV0_2

   it('round-trips a concept without changing its text', () => {
      const document = module.parse(CONCEPT)
      expect(document.frontmatter.type).toBe('guide')
      expect(document.frontmatter['x-acme-team']).toBe('platform')
      expect(module.serialize(document)).toBe(CONCEPT)
   })

   it('normalises a bare verified mapping into a list (v0.2 is not lossless)', () => {
      const bare = CONCEPT.replace('  - by: process:review\n    at:', '  by: process:review\n  at:')
      expect(module.serialize(module.parse(bare))).toBe(CONCEPT)
   })

   it('validates a concept against the specification and a profile', () => {
      const document = module.parse(CONCEPT)
      expect(module.validate(document)).toEqual([])
      const issues = module.validate(document, { required: ['description'] })
      expect(issues).toEqual([expect.objectContaining({ code: 'E900', level: 'error', key: 'description' })])
   })

   it('derives the trust tier from verifications', () => {
      expect(module.trustTier(module.parse(CONCEPT).frontmatter)).toBe('machine-confirmed')
   })

   it('renders an index with the module version at the root', () => {
      const text = module.renderIndex(
         [{ heading: 'Guides', entries: [{ title: 'Onboarding', href: 'onboarding.md' }] }],
         { okfVersion: true }
      )
      expect(text.startsWith('---\nokf_version: "0.2"\n---\n')).toBe(true)
      expect(text).toContain('* [Onboarding](onboarding.md)')
   })

   it('tells concept files from reserved files', () => {
      expect(module.isConceptFile('guide.md')).toBe(true)
      expect(module.isConceptFile('index.md')).toBe(false)
      expect(module.isConceptFile('log.md')).toBe(false)
   })
})
