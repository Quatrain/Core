import { Okf, OkfUnsupportedVersionError } from '@quatrain/okf'
import {
   checkContentHash,
   contentHashKey,
   conversionChain,
   MemoryBundleFileSystem,
   OKF_CONVERSIONS,
   OkfActionContextInterface,
   OkfContent,
} from '../../index'

const CTX: OkfActionContextInterface = {
   by: 'agent/model-2',
   now: new Date('2026-07-02T08:00:00Z'),
   contentHash: false,
}

const CTX_WITH_HASH: OkfActionContextInterface = {
   by: 'agent/model-2',
   now: new Date('2026-07-02T08:00:00Z'),
}

const V0_2_FIXTURE_FILES = (): Record<string, string> => ({
   'index.md': [
      '# Contents',
      '',
      '* [tables](tables/)',
      '',
   ].join('\n'),
   'tables/index.md': [
      '---',
      'title: Tables',
      'description: All tables.',
      '---',
      '',
      '# Tables',
      '',
      '* [Orders](orders.md)',
      '* [Customers](customers.md)',
      '',
   ].join('\n'),
   'tables/orders.md': [
      '---',
      'type: Table',
      'title: Orders',
      'resource: references/orders.sql',
      'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
      'verified: { by: "human:ada", at: "2026-06-10T09:00:00Z" }',
      '---',
      '',
      'See [customers](tables/customers.md), [same dir](customers.md), and [ghost](nowhere.md).',
      '',
      '```markdown',
      'Example [code link](tables/customers.md).',
      '```',
      '',
   ].join('\n'),
   'tables/customers.md': [
      '---',
      'type: Table',
      'title: Customers',
      'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
      '---',
      '',
      'Customer records.',
      '',
   ].join('\n'),
   'references/orders.sql': 'SELECT * FROM orders;\n',
   'log.md': [
      '---',
      'title: Log',
      '---',
      '',
      '# Log',
      '',
      '## 2026-06-20',
      '* Initial import.',
      '',
   ].join('\n'),
})

describe('conversionChain', () => {
   it('returns adjacent steps in order from 0.1 to 0.3', () => {
      const chain = conversionChain('0.1', '0.3')
      expect(chain.map((step) => `${step.from}->${step.to}`)).toEqual(['0.1->0.2', '0.2->0.3'])
      expect(OKF_CONVERSIONS.length).toBe(2)
   })

   it('returns an empty chain when source and target versions are equal', () => {
      expect(conversionChain('0.3', '0.3')).toEqual([])
   })

   it('throws when target version is older than source or a step is missing', () => {
      expect(() => conversionChain('0.3', '0.2')).toThrow(/0\.3.*0\.2|0\.2.*0\.3/)
      expect(() => conversionChain('0.1', '0.9')).toThrow(/0\.1.*0\.9/)
   })

   it('throws OkfUnsupportedVersionError on unknown target in convert', async () => {
      const fs = new MemoryBundleFileSystem(V0_2_FIXTURE_FILES())
      await expect(OkfContent.convert(fs, { to: '9.9' }, CTX)).rejects.toThrow(OkfUnsupportedVersionError)
   })
})

describe('conversion 0.1 -> 0.2', () => {
   it('converts timestamp to generated, updates root okf_version, and reports C002 on Citations', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.1"',
            'title: Acme',
            '---',
            '',
            '# Contents',
            '',
            '* [Orders](tables/orders.md)',
            '',
         ].join('\n'),
         'tables/orders.md': [
            '---',
            'type: Table',
            'title: Orders',
            'timestamp: "2026-01-05T10:00:00Z"',
            '---',
            '',
            'Orders table.',
            '',
            '# Citations',
            '',
            '* https://example.org/orders',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.2' }, CTX)

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const indexAfter = await targetFs.read('index.md')
      expect(indexAfter).toContain('okf_version: "0.2"')
      expect(indexAfter).toContain('title: Acme')
      expect(indexAfter).not.toContain('okf_version: "0.1"')

      const ordersAfter = await targetFs.read('tables/orders.md')
      expect(ordersAfter).not.toContain('timestamp:')
      expect(ordersAfter).toContain('by: agent/model-2')
      expect(ordersAfter).toContain('at: 2026-01-05T10:00:00Z')

      const c002 = plan.findings.filter((f) => f.code === 'C002')
      expect(c002.length).toBe(1)
      expect(c002[0].level).toBe('warning')
      expect(c002[0].file).toBe('tables/orders.md')
   })
})

describe('conversion 0.2 -> 0.3', () => {
   it('rewrites root-relative paths, preserves dir-relative and fenced code, and reports C001 on unresolved paths', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const ordersAfter = await targetFs.read('tables/orders.md')
      expect(ordersAfter).toContain('resource: /references/orders.sql')
      expect(ordersAfter).toContain('[customers](/tables/customers.md)')
      expect(ordersAfter).toContain('[same dir](customers.md)')
      expect(ordersAfter).toContain('[ghost](nowhere.md)')
      expect(ordersAfter).toContain('Example [code link](tables/customers.md).')

      const c001 = plan.findings.filter((f) => f.code === 'C001')
      expect(c001.length).toBe(1)
      expect(c001[0].level).toBe('warning')
      expect(c001[0].file).toBe('tables/orders.md')
      expect(c001[0].line).toBeDefined()
   })

   it('strips sub-directory index frontmatter, updates parent bullet, and reports C003', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const subIndex = await targetFs.read('tables/index.md')
      expect(subIndex.startsWith('# Tables\n')).toBe(true)
      expect(subIndex).not.toContain('---')

      const rootIndex = await targetFs.read('index.md')
      expect(rootIndex).toContain('* [Tables](tables/) - All tables.')

      const c003 = plan.findings.filter((f) => f.code === 'C003')
      expect(c003.length).toBe(1)
      expect(c003[0].level).toBe('info')
      expect(c003[0].file).toBe('tables/index.md')
   })

   it('strips log.md frontmatter and reports C005', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const logAfter = await targetFs.read('log.md')
      expect(logAfter.startsWith('# Log\n')).toBe(true)
      expect(logAfter).not.toContain('---')

      const c005 = plan.findings.filter((f) => f.code === 'C005')
      expect(c005.length).toBe(1)
      expect(c005[0].level).toBe('info')
      expect(c005[0].file).toBe('log.md')
   })

   it('writes root frontmatter with okf_version first and reports C004 per missing key', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const rootIndex = await targetFs.read('index.md')
      expect(rootIndex.startsWith('---\nokf_version: "0.3"\n')).toBe(true)
      expect(rootIndex).toContain('title: Acme')
      expect(rootIndex).toContain('license: CC-BY-4.0')

      const c004 = plan.findings.filter((f) => f.code === 'C004')
      expect(c004.length).toBe(1)
      expect(c004[0].level).toBe('warning')
      expect(c004[0].key).toBe('description')
   })

   it('reports I204 when generated.at is after the only verified.at', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const i204 = plan.findings.filter((f) => f.code === 'I204')
      expect(i204.length).toBe(1)
      expect(i204[0].level).toBe('info')
      expect(i204[0].file).toBe('tables/orders.md')
   })

   it('defaults target to Okf.latestVersion and accepts an OkfBundle source', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const bundle = await OkfContent.openBundle(fs)

      const planFromFs = await OkfContent.convert(fs, { root: { title: 'Acme', license: 'CC-BY-4.0' } }, CTX)
      const planFromBundle = await OkfContent.convert(bundle, { root: { title: 'Acme', license: 'CC-BY-4.0' } }, CTX)

      expect(planFromBundle).toEqual(planFromFs)
      const rootChange = planFromBundle.changes.find((c) => c.path === 'index.md')
      expect(rootChange?.after).toContain(`okf_version: "${Okf.latestVersion}"`)
   })

   it('produces a valid bundle with 0 error findings, is idempotent, and never writes to source', async () => {
      const files = V0_2_FIXTURE_FILES()
      const sourceFs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         sourceFs,
         { root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      // Source file system is unchanged
      expect(await sourceFs.list()).toEqual(Object.keys(files).sort())
      for (const [path, content] of Object.entries(files)) {
         expect(await sourceFs.read(path)).toBe(content)
      }

      // Apply to a fresh file system
      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      // Validity: 0 findings of level 'error'
      const convertedBundle = await OkfContent.openBundle(targetFs)
      expect(convertedBundle.version).toBe('0.3')
      const validationFindings = await OkfContent.validate(convertedBundle, { now: CTX.now })
      expect(validationFindings.filter((f) => f.level === 'error')).toEqual([])

      // Idempotency: converting the applied result again gives an empty plan
      const secondPlan = await OkfContent.convert(targetFs, {}, CTX)
      expect(secondPlan).toEqual({ changes: [], findings: [] })
   })

   it('writes content hashes on changed concepts when enabled and leaves unchanged concepts untouched', async () => {
      const files = V0_2_FIXTURE_FILES()
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX_WITH_HASH
      )

      // tables/customers.md had nothing to rewrite, so it must not be in changes
      expect(plan.changes.find((c) => c.path === 'tables/customers.md')).toBeUndefined()

      // tables/orders.md changed, so it must carry the content hash key and pass checkContentHash
      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const convertedBundle = await OkfContent.openBundle(targetFs)
      const orders = await convertedBundle.get('tables/orders')
      expect(orders).toBeDefined()
      expect((orders!.document.frontmatter as Record<string, unknown>)[contentHashKey()]).toBeDefined()
      expect(checkContentHash(orders!.document, { strict: true })).toEqual([])

      const customers = await convertedBundle.get('tables/customers')
      expect(customers).toBeDefined()
      expect((customers!.document.frontmatter as Record<string, unknown>)[contentHashKey()]).toBeUndefined()
      expect(await targetFs.read('tables/customers.md')).toBe(files['tables/customers.md'])
   })
})
