import { Okf, OkfUnsupportedVersionError } from '@quatrain/okf'
import {
   bundleDirname,
   checkContentHash,
   contentHashKey,
   conversionChain,
   MemoryBundleFileSystem,
   OKF_CONVERSIONS,
   OkfActionContextInterface,
   OkfContent,
   okfV0_3,
   resolveBundleValue,
} from '../../index'
import { pathFieldValues } from '../../operations/references'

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
      expect(rootIndex).toContain('title: "Acme"')
      expect(rootIndex).toContain('license: "CC-BY-4.0"')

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

describe('review fixes', () => {
   it('reports C006 on malformed root frontmatter, leaves index.md unchanged, and skips C004', async () => {
      const files: Record<string, string> = {
         'index.md': '---\ntitle: [unclosed\n---\n\n# Contents\n',
         'tables/orders.md': [
            '---',
            'type: Table',
            'title: Orders',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Orders.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3', root: { title: 'Acme' } }, CTX)

      const c006 = plan.findings.filter((f) => f.code === 'C006')
      expect(c006.length).toBe(1)
      expect(c006[0].level).toBe('error')
      expect(c006[0].file).toBe('index.md')
      expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C004')).toEqual([])
   })

   it('reports C006 on malformed sub-index and log frontmatter and leaves them and the parent index unchanged', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
            '---',
            '',
            '# Contents',
            '',
            '* [tables](tables/)',
            '',
         ].join('\n'),
         'tables/index.md': '---\ntitle: [unclosed\n---\n\n# Tables\n',
         'log.md': '---\ntitle: [unclosed\n---\n\n# Log\n',
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3' }, CTX)

      const c006 = plan.findings.filter((f) => f.code === 'C006')
      expect(c006.map((f) => f.file)).toEqual(['log.md', 'tables/index.md'])
      expect(c006.every((f) => f.level === 'error')).toBe(true)
      expect(plan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()
      expect(plan.changes.find((c) => c.path === 'log.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C003' || f.code === 'C005')).toEqual([])

      const rootChange = plan.changes.find((c) => c.path === 'index.md')
      expect(rootChange?.after).toContain('* [tables](tables/)\n')
      const targetFs = new MemoryBundleFileSystem(files)
      await expect(OkfContent.applyPlan(targetFs, plan)).rejects.toThrow(/tables\/index\.md/)
   })

   it('leaves a sub-directory index unchanged when its parent index has malformed frontmatter', async () => {
      const files: Record<string, string> = {
         'index.md': '---\ntitle: [unclosed\n---\n',
         'tables/index.md': [
            '---',
            'title: Tables',
            'description: All tables.',
            '---',
            '',
            '# Tables',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3' }, CTX)

      const c006 = plan.findings.filter((f) => f.code === 'C006')
      expect(c006.length).toBe(1)
      expect(c006[0].level).toBe('error')
      expect(c006[0].file).toBe('index.md')
      expect(plan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C003' && f.file === 'tables/index.md')).toEqual([])
   })

   it('reports C006 on malformed concept frontmatter and leaves it unchanged even with a root-relative link', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/orders.md': '---\ntype: Table\ntitle: [unclosed\n---\n\nSee [customers](tables/customers.md).\n',
         'tables/customers.md': [
            '---',
            'type: Table',
            'title: Customers',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Customers.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const c006 = plan.findings.filter((f) => f.code === 'C006')
      expect(c006.length).toBe(1)
      expect(c006[0].level).toBe('error')
      expect(c006[0].file).toBe('tables/orders.md')
      expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
   })

   it('reports C006 in 0.1 -> 0.2 on a malformed concept', async () => {
      const files: Record<string, string> = {
         'index.md': '---\nokf_version: "0.1"\ntitle: Acme\n---\n\n# Contents\n',
         'tables/orders.md': '---\ntype: Table\ntitle: [unclosed\n---\n\nOrders.\n',
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.2' }, CTX)

      const c006 = plan.findings.filter((f) => f.code === 'C006')
      expect(c006.length).toBe(1)
      expect(c006[0].level).toBe('error')
      expect(c006[0].file).toBe('tables/orders.md')
      expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
   })

   it('encodes % in generated parent index links for a literal %2e%2e directory', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         '%2e%2e/index.md': '---\ntitle: Escaped\n---\n\n# Escaped\n',
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const rootIndex = await targetFs.read('index.md')
      const match = /\* \[Escaped\]\(([^)]+)\)/.exec(rootIndex)
      expect(match).not.toBeNull()
      expect(match![1]).toBe('%252e%252e/')
      expect(decodeURIComponent(match![1])).toBe('%2e%2e/')
   })

   it('keeps existing root metadata, overrides with caller values, and reports only missing keys', async () => {
      const files: Record<string, string> = {
         'index.md': '---\ntitle: Old\n---\n\n# Contents\n',
      }

      const keptFs = new MemoryBundleFileSystem(files)
      const keptPlan = await OkfContent.convert(keptFs, { to: '0.3' }, CTX)
      await OkfContent.applyPlan(keptFs, keptPlan)
      const keptRoot = await keptFs.read('index.md')
      expect(keptRoot).toContain('title: Old')
      expect(keptPlan.findings.filter((f) => f.code === 'C004').map((f) => f.key)).toEqual([
         'description',
         'license',
      ])

      const overrideFs = new MemoryBundleFileSystem(files)
      const overridePlan = await OkfContent.convert(
         overrideFs,
         { to: '0.3', root: { title: 'New' } },
         CTX
      )
      await OkfContent.applyPlan(overrideFs, overridePlan)
      const overrideRoot = await overrideFs.read('index.md')
      expect(overrideRoot).toContain('title: New')
      expect(overrideRoot).not.toContain('title: Old')
   })

   it('keeps fragments, normalises ./-prefixed root links, keeps inline code, and rewrites images and reference definitions', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/doc.md': [
            '---',
            'type: Doc',
            'title: Doc',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Doc.',
            '',
         ].join('\n'),
         'images/d.png': 'PNG',
         'guides/a.md': [
            '---',
            'type: Guide',
            'title: Guide A',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Fragment: [s](tables/doc.md#section).',
            'Dot-slash: [x](./tables/doc.md).',
            'Inline code: `[x](tables/doc.md)`.',
            'Image: ![d](images/d.png).',
            '',
            '[ref]: tables/doc.md',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const guideAfter = await targetFs.read('guides/a.md')
      expect(guideAfter).toContain('Fragment: [s](/tables/doc.md#section).')
      expect(guideAfter).toContain('Dot-slash: [x](/tables/doc.md).')
      expect(guideAfter).toContain('Inline code: `[x](tables/doc.md)`.')
      expect(guideAfter).toContain('Image: ![d](/images/d.png).')
      expect(guideAfter).toContain('[ref]: /tables/doc.md')
      expect(plan.findings.filter((f) => f.code === 'C001' || f.code === 'C007')).toEqual([])
   })

   it('keeps links that escape the bundle and reports C007 instead of C001', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'guides/a.md': [
            '---',
            'type: Guide',
            'title: Guide A',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Escape: [x](../../outside.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      expect(plan.changes.find((c) => c.path === 'guides/a.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C001')).toEqual([])
      const c007 = plan.findings.filter((f) => f.code === 'C007')
      expect(c007.length).toBe(1)
      expect(c007[0].level).toBe('warning')
      expect(c007[0].file).toBe('guides/a.md')
      expect(c007[0].message).toContain('escapes the bundle')
   })

   it('updates only real parent bullets and leaves matching bullets inside fenced code untouched', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '# Contents',
            '',
            '```markdown',
            '* [tables](tables/)',
            '```',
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
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const rootIndex = await targetFs.read('index.md')
      expect(rootIndex).toContain('```markdown\n* [tables](tables/)\n```')
      expect(rootIndex).toContain('\n* [Tables](tables/) - All tables.\n')
   })

   it('is idempotent at each step (0.1 -> 0.2 and 0.2 -> 0.3)', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.1"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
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
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)

      const toV0_2 = await OkfContent.convert(fs, { to: '0.2' }, CTX)
      expect(toV0_2.changes.length).toBeGreaterThan(0)
      await OkfContent.applyPlan(fs, toV0_2)

      const toV0_2Again = await OkfContent.convert(fs, { to: '0.2' }, CTX)
      expect(toV0_2Again).toEqual({ changes: [], findings: [] })

      const toV0_3 = await OkfContent.convert(fs, { to: '0.3' }, CTX)
      expect(toV0_3.changes.length).toBeGreaterThan(0)
      await OkfContent.applyPlan(fs, toV0_3)

      const toV0_3Again = await OkfContent.convert(fs, { to: '0.3' }, CTX)
      expect(toV0_3Again).toEqual({ changes: [], findings: [] })
   })

   it('updates only top-level okf_version in 0.1 -> 0.2 and leaves nested okf_version unchanged', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'x-acme-meta:',
            '  okf_version: 0.1',
            'okf_version: "0.1"',
            'title: Acme',
            '---',
            '',
            '# Contents',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.2' }, CTX)

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const indexAfter = await targetFs.read('index.md')
      expect(indexAfter).toContain('x-acme-meta:\n  okf_version: 0.1\n')
      expect(indexAfter).toContain('\nokf_version: "0.2"\n')
   })

   it('reports C008 and leaves both files unchanged when parent bullet has annotations or a custom label', async () => {
      const annotatedFiles: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
            '---',
            '',
            '# Contents',
            '',
            '* [tables](tables/) - Old text, see [guide](guide.md)',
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
         ].join('\n'),
         'guide.md': '# Guide\n',
      }
      const annotatedFs = new MemoryBundleFileSystem(annotatedFiles)
      const annotatedPlan = await OkfContent.convert(annotatedFs, { to: '0.3' }, CTX)

      const annotatedC008 = annotatedPlan.findings.filter((f) => f.code === 'C008')
      expect(annotatedC008.length).toBe(1)
      expect(annotatedC008[0].level).toBe('warning')
      expect(annotatedC008[0].file).toBe('tables/index.md')
      expect(annotatedPlan.findings.filter((f) => f.code === 'C003')).toEqual([])
      expect(annotatedPlan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()

      const annotatedTarget = new MemoryBundleFileSystem(annotatedFiles)
      await OkfContent.applyPlan(annotatedTarget, annotatedPlan)
      expect(await annotatedTarget.read('tables/index.md')).toBe(annotatedFiles['tables/index.md'])
      expect(await annotatedTarget.read('index.md')).toContain(
         '* [tables](tables/) - Old text, see [guide](guide.md)\n'
      )

      const customLabelFiles: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
            '---',
            '',
            '# Contents',
            '',
            '* [All our tables](tables/)',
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
         ].join('\n'),
      }
      const customFs = new MemoryBundleFileSystem(customLabelFiles)
      const customPlan = await OkfContent.convert(customFs, { to: '0.3' }, CTX)

      const customC008 = customPlan.findings.filter((f) => f.code === 'C008')
      expect(customC008.length).toBe(1)
      expect(customC008[0].level).toBe('warning')
      expect(customC008[0].file).toBe('tables/index.md')
      expect(customPlan.findings.filter((f) => f.code === 'C003')).toEqual([])
      expect(customPlan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()

      const plainFiles: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
            '---',
            '',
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
         ].join('\n'),
      }
      const plainFs = new MemoryBundleFileSystem(plainFiles)
      const plainPlan = await OkfContent.convert(plainFs, { to: '0.3' }, CTX)

      expect(plainPlan.findings.filter((f) => f.code === 'C008')).toEqual([])
      expect(plainPlan.findings.filter((f) => f.code === 'C003').length).toBe(1)
      const plainTarget = new MemoryBundleFileSystem(plainFiles)
      await OkfContent.applyPlan(plainTarget, plainPlan)
      expect(await plainTarget.read('index.md')).toContain('* [Tables](tables/) - All tables.\n')
      expect(await plainTarget.read('tables/index.md')).toBe('# Tables\n')
   })

   it('preserves every frontmatter line and horizontal rule when fences have trailing spaces', async () => {
      const originalConcept = [
         '--- ',
         'type: Guide',
         'title: Spaced Fence',
         'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         '--- ',
         '',
         'Intro.',
         '',
         '---',
         '',
         'See [doc](tables/doc.md).',
         '',
      ].join('\n')
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/doc.md': [
            '---',
            'type: Doc',
            'title: Doc',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Doc.',
            '',
         ].join('\n'),
         'guides/spaced.md': originalConcept,
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const change = plan.changes.find((c) => c.path === 'guides/spaced.md')
      const c006 = plan.findings.filter((f) => f.code === 'C006' && f.file === 'guides/spaced.md')
      const resultText = change?.after ?? originalConcept

      if (c006.length > 0) {
         expect(change).toBeUndefined()
      } else {
         expect(resultText).toContain('[doc](/tables/doc.md)')
      }

      for (const fmLine of [
         'type: Guide',
         'title: Spaced Fence',
         'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
      ]) {
         expect(resultText).toContain(fmLine)
      }
      expect(resultText).toContain('\n---\n')
   })

   it('reports C007 and leaves absolute paths escaping the bundle unchanged in body links and path fields', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'guides/a.md': [
            '---',
            'type: Guide',
            'title: Guide A',
            'resource: /../outside.sql',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Escape: [outside](/../outside.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      expect(plan.changes.find((c) => c.path === 'guides/a.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C001')).toEqual([])
      const c007 = plan.findings.filter((f) => f.code === 'C007')
      expect(c007.length).toBe(2)
      expect(c007.every((f) => f.level === 'warning' && f.file === 'guides/a.md')).toBe(true)
      expect(c007.some((f) => f.key === 'resource')).toBe(true)
      expect(c007.some((f) => f.line !== undefined)).toBe(true)
   })
})

describe('preservation', () => {
   const INLINE_CODE_RE = /`[^`]*`/g
   const LINK_TARGET_RE = /(!?\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+"[^"]*")?\s*\))/g
   const REF_DEF_TARGET_RE =
      /^( {0,3}\[(?!\^)[^\]]+\]:\s*<?)([^>\s]+)(>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\r?)$/

   function maskTargets(text: string): string {
      const lines = text.split('\n')
      let fence: string | undefined
      for (let i = 0; i < lines.length; i += 1) {
         const stripped = lines[i].trimStart()
         if (fence === undefined && (stripped.startsWith('```') || stripped.startsWith('~~~'))) {
            fence = stripped.slice(0, 3)
            continue
         }
         if (fence !== undefined) {
            if (stripped.startsWith(fence)) {
               fence = undefined
            }
            continue
         }
         if (lines[i].startsWith('    ') || lines[i].startsWith('\t')) {
            continue
         }
         const refMatch = REF_DEF_TARGET_RE.exec(lines[i])
         if (refMatch) {
            lines[i] = `${refMatch[1]}<T>${refMatch[3]}`
            continue
         }
         let out = ''
         let last = 0
         for (const match of lines[i].matchAll(INLINE_CODE_RE)) {
            const start = match.index!
            out += lines[i].slice(last, start).replace(LINK_TARGET_RE, '$1<T>$3')
            out += match[0]
            last = start + match[0].length
         }
         out += lines[i].slice(last).replace(LINK_TARGET_RE, '$1<T>$3')
         lines[i] = out
      }
      return lines.join('\n')
   }

   function stripContentHashLine(text: string): string {
      const hashKey = contentHashKey()
      return text
         .split('\n')
         .filter((line) => !line.startsWith(`${hashKey}:`))
         .join('\n')
   }

   it('preserves body prose, formatting, and frontmatter keys across unusual valid content', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '# Contents',
            '',
            '* [tables](tables/) - Core tables, see [notes](notes.md)',
            '* [guides](guides/)',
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
            '* [Doc](doc.md)',
            '',
         ].join('\n'),
         'guides/index.md': [
            '---',
            'title: Guides',
            'description: All guides.',
            '---',
            '',
            '# Guides',
            '',
            '* [Rich](rich.md)',
            '',
         ].join('\n'),
         'tables/doc.md': [
            '---',
            'type: Doc',
            'title: Doc',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Plain untouched concept.',
            '',
         ].join('\n'),
         'guides/rich.md':
            '\ufeff' +
            [
               '---',
               'type: Guide',
               'title: Rich Guide',
               'resource: references/schema.sql',
               'sources:',
               '  - title: Doc',
               '    resource: tables/doc.md',
               'x-acme-meta:',
               '  nested:',
               '    level: 2',
               '    flags:',
               '      - alpha',
               '      - beta',
               'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
               '---',
               '',
               '<!-- HTML comment before content -->',
               '',
               'See [a](tables/doc.md "Title") and trailing text after link[^1].',
               '',
               'Inline code `[keep](tables/doc.md)` stays literal.',
               '',
               '| Column | Link |',
               '| --- | --- |',
               '| Doc | [doc](tables/doc.md) |',
               '',
               '```markdown',
               '---',
               '[fenced](tables/doc.md)',
               '```',
               '',
               '---',
               '',
               '[^1]: Footnote referencing [doc](tables/doc.md) with extra text.',
               '',
               '[ref]: tables/doc.md "Ref Title"',
               '',
            ].join('\r\n'),
         'notes.md': [
            '<!-- plain markdown file -->',
            '',
            '# Notes',
            '',
            'See [doc](tables/doc.md "Doc") and keep text.',
            '',
         ].join('\n'),
         'references/schema.sql': 'CREATE TABLE docs (id INT);\n',
         'log.md': [
            '---',
            'title: Log',
            '---',
            '',
            '# Log',
            '',
         ].join('\n'),
      }

      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX_WITH_HASH
      )

      expect(plan.findings.filter((f) => f.code === 'C006')).toEqual([])
      expect(plan.findings.some((f) => f.code === 'C008' && f.file === 'tables/index.md')).toBe(true)

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const changedPaths = new Set(plan.changes.map((c) => c.path))
      const strippedFiles = new Set(['guides/index.md', 'log.md'])
      const pathKeys = new Set([
         'resource',
         'superseded_by',
         'computation',
         'executor',
         'attester',
         'sources',
      ])

      for (const [path, original] of Object.entries(files)) {
         const converted = await targetFs.read(path)
         if (converted === original) {
            expect(changedPaths.has(path)).toBe(false)
         }

         if (!path.endsWith('.md') || path === 'index.md' || strippedFiles.has(path)) {
            continue
         }
         if (path.endsWith('/index.md')) {
            // tables/index.md was not stripped because of C008
            expect(converted).toBe(original)
            continue
         }

         const isConcept = okfV0_3.isConceptFile(path.split('/').pop()!)
         let origDoc
         try {
            origDoc = isConcept ? okfV0_3.parse(original) : undefined
         } catch {
            origDoc = undefined
         }

         if (origDoc) {
            const convDoc = okfV0_3.parse(converted)
            expect(maskTargets(stripContentHashLine(convDoc.body))).toBe(
               maskTargets(stripContentHashLine(origDoc.body))
            )

            const origMeta = origDoc.frontmatter as Record<string, unknown>
            const convMeta = convDoc.frontmatter as Record<string, unknown>
            for (const [key, origValue] of Object.entries(origMeta)) {
               expect(key in convMeta).toBe(true)
               if (!pathKeys.has(key)) {
                  expect(convMeta[key]).toEqual(origValue)
               }
            }

            const dir = bundleDirname(path)
            const convPaths = new Map(pathFieldValues(convDoc))
            for (const [field, oldVal] of pathFieldValues(origDoc)) {
               const newVal = convPaths.get(field)
               expect(newVal).toBeDefined()
               expect(resolveBundleValue(dir, newVal!)).toEqual(resolveBundleValue('', oldVal))
            }
         } else {
            expect(maskTargets(stripContentHashLine(converted))).toBe(
               maskTargets(stripContentHashLine(original))
            )
         }
      }

      // Unchanged files must be absent from plan.changes
      expect(changedPaths.has('tables/doc.md')).toBe(false)
      expect(changedPaths.has('tables/index.md')).toBe(false)
      expect(changedPaths.has('references/schema.sql')).toBe(false)
   })
})

describe('round 4', () => {
   it.each([
      {
         label: 'extra key x-acme-owner',
         frontmatter: 'title: Sub\nx-acme-owner: data-team',
         expectedKey: 'x-acme-owner',
      },
      {
         label: 'list title',
         frontmatter: 'title: [a, b]',
         expectedKey: 'title',
      },
      {
         label: 'numeric title',
         frontmatter: 'title: 42',
         expectedKey: 'title',
      },
   ])(
      'reports C009 and leaves sub-index and parent index unchanged for $label',
      async ({ frontmatter, expectedKey }) => {
         const files: Record<string, string> = {
            'index.md': [
               '---',
               'okf_version: "0.2"',
               'title: Acme',
               'description: Acme docs.',
               'license: CC-BY-4.0',
               '---',
               '',
               '# Contents',
               '',
               '* [tables](tables/)',
               '',
            ].join('\n'),
            'tables/index.md': ['# Tables', '', '* [sub](sub/)', ''].join('\n'),
            'tables/sub/index.md': `---\n${frontmatter}\n---\n\n# Sub\n`,
         }
         const fs = new MemoryBundleFileSystem(files)
         const plan = await OkfContent.convert(fs, { to: '0.3' }, CTX)

         expect(plan.changes.find((c) => c.path === 'tables/sub/index.md')).toBeUndefined()
         expect(plan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()
         expect(plan.findings.filter((f) => f.code === 'C003')).toEqual([])

         const c009 = plan.findings.filter((f) => f.code === 'C009')
         expect(c009.length).toBe(1)
         expect(c009[0].level).toBe('warning')
         expect(c009[0].file).toBe('tables/sub/index.md')
         expect(c009[0].message).toContain(expectedKey)
      }
   )

   it('inserts a newline before an appended bullet when parent root frontmatter ends at EOF', async () => {
      const files: Record<string, string> = {
         'index.md': '---\nokf_version: "0.2"\n---',
         'tables/index.md': ['---', 'title: Tables', '---', '', '# Tables', ''].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const rootIndex = await targetFs.read('index.md')
      expect(rootIndex).toContain('\n---\n* [Tables](tables/)\n')

      const parsed = okfV0_3.parse(rootIndex)
      expect(parsed.frontmatter.okf_version).toBe('0.3')
      expect(parsed.frontmatter.title).toBe('Acme')
      expect(parsed.frontmatter.description).toBe('Acme docs.')
      expect(parsed.frontmatter.license).toBe('CC-BY-4.0')
      expect(parsed.body).toBe('* [Tables](tables/)\n')
   })

   it('updates quoted top-level okf_version in 0.1 -> 0.2 while keeping key quoting', async () => {
      const doubleQuotedFiles: Record<string, string> = {
         'index.md': '---\n"okf_version": "0.1"\ntitle: Acme\n---\n\n# Contents\n',
      }
      const doublePlan = await OkfContent.convert(
         new MemoryBundleFileSystem(doubleQuotedFiles),
         { to: '0.2' },
         CTX
      )
      expect(doublePlan.findings.filter((f) => f.code === 'C010')).toEqual([])
      const doubleTarget = new MemoryBundleFileSystem(doubleQuotedFiles)
      await OkfContent.applyPlan(doubleTarget, doublePlan)
      expect(await doubleTarget.read('index.md')).toBe(
         '---\n"okf_version": "0.2"\ntitle: Acme\n---\n\n# Contents\n'
      )

      const singleQuotedFiles: Record<string, string> = {
         'index.md': "---\n'okf_version': 0.1\ntitle: Acme\n---\n\n# Contents\n",
      }
      const singlePlan = await OkfContent.convert(
         new MemoryBundleFileSystem(singleQuotedFiles),
         { to: '0.2' },
         CTX
      )
      expect(singlePlan.findings.filter((f) => f.code === 'C010')).toEqual([])
      const singleTarget = new MemoryBundleFileSystem(singleQuotedFiles)
      await OkfContent.applyPlan(singleTarget, singlePlan)
      expect(await singleTarget.read('index.md')).toBe(
         "---\n'okf_version': \"0.2\"\ntitle: Acme\n---\n\n# Contents\n"
      )
   })

   it('reports C010, leaves index.md unchanged, and causes applyPlan to refuse on a flow-mapping root', async () => {
      const files: Record<string, string> = {
         'index.md': '---\n{okf_version: 0.1}\n---\n\n# Contents\n',
         'tables/orders.md': [
            '---',
            'type: Table',
            'title: Orders',
            'timestamp: "2026-01-05T10:00:00Z"',
            '---',
            '',
            'Orders.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.2' }, CTX)

      expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()
      const c010 = plan.findings.filter((f) => f.code === 'C010')
      expect(c010.length).toBe(1)
      expect(c010[0].level).toBe('error')
      expect(c010[0].file).toBe('index.md')
      expect(c010[0].message).toBe(
         'okf_version could not be updated; set it to "0.2" by hand and convert again'
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await expect(OkfContent.applyPlan(targetFs, plan)).rejects.toThrow(/C010/)
      expect(await targetFs.read('index.md')).toBe(files['index.md'])
      expect(await targetFs.read('tables/orders.md')).toBe(files['tables/orders.md'])
   })
})

describe('round 5 (TASK-134)', () => {
   it('preserves links inside CommonMark inline code spans of any length and rewrites after unclosed runs', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/x.md': [
            '---',
            'type: Table',
            'title: X',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'X.',
            '',
         ].join('\n'),
         'guides/code-spans.md': [
            '---',
            'type: Guide',
            'title: Code Spans',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Double: ``[a](tables/x.md)`` stays literal.',
            'Triple inline: ```[a](tables/x.md)``` stays literal.',
            '```[a](tables/x.md)```',
            'Nested: `outer ``[a](tables/x.md)`` end` stays literal.',
            'Unclosed: ``literal [b](tables/x.md) is rewritten.',
            'Real link after triple-backtick line: [c](tables/x.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const after = await targetFs.read('guides/code-spans.md')
      expect(after).toContain('Double: ``[a](tables/x.md)`` stays literal.')
      expect(after).toContain('Triple inline: ```[a](tables/x.md)``` stays literal.')
      expect(after).toContain('\n```[a](tables/x.md)```\n')
      expect(after).toContain('Nested: `outer ``[a](tables/x.md)`` end` stays literal.')
      expect(after).toContain('Unclosed: ``literal [b](/tables/x.md) is rewritten.')
      expect(after).toContain('Real link after triple-backtick line: [c](/tables/x.md).')
   })

   it('reports C011 and leaves both files unchanged when duplicate parent bullets point to a sub-directory', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: Acme',
            'description: Acme docs.',
            'license: CC-BY-4.0',
            '---',
            '',
            '# Contents',
            '',
            '* [tables](tables/)',
            '* [Tables](tables/index.md)',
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
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3' }, CTX)

      expect(plan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()
      expect(plan.findings.filter((f) => f.code === 'C003')).toEqual([])
      expect(plan.findings.filter((f) => f.code === 'C008')).toEqual([])

      const c011 = plan.findings.filter((f) => f.code === 'C011')
      expect(c011.length).toBe(1)
      expect(c011[0].level).toBe('warning')
      expect(c011[0].file).toBe('tables/index.md')
      expect(c011[0].message).toBe(
         'several parent index entries point to this directory; merge them by hand'
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)
      expect(await targetFs.read('tables/index.md')).toBe(files['tables/index.md'])
      const rootAfter = await targetFs.read('index.md')
      expect(rootAfter).toContain('* [tables](tables/)\n* [Tables](tables/index.md)\n')
   })

   it('reports C013 and leaves the whole file unchanged for a path field in a top-level flow mapping', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'tables/orders.md': [
            '---',
            '{ type: Table, title: "Orders", x-acme-rank: 7, resource: "references/orders.sql" }',
            '---',
            '',
            'Orders body.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
      const c013 = plan.findings.filter((f) => f.code === 'C013')
      expect(c013.length).toBe(1)
      expect(c013[0].level).toBe('warning')
      expect(c013[0].file).toBe('tables/orders.md')
      expect(c013[0].key).toBe('resource')
      expect(c013[0].message).toBe(
         'path field resource could not be rewritten in place; fix it by hand'
      )
   })

   it('preserves null frontmatter keys when rewriting body links in a concept', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/doc.md': [
            '---',
            'type: Doc',
            'title: Doc',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Doc.',
            '',
         ].join('\n'),
         'guides/a.md': [
            '---',
            'type: Guide',
            'title: Guide A',
            'x-acme-empty: null',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [doc](tables/doc.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)

      const guideAfter = await targetFs.read('guides/a.md')
      const parsed = okfV0_3.parse(guideAfter)
      expect('x-acme-empty' in (parsed.frontmatter as Record<string, unknown>)).toBe(true)
      expect((parsed.frontmatter as Record<string, unknown>)['x-acme-empty']).toBeNull()
      expect(parsed.body).toContain('[doc](/tables/doc.md)')
   })
})

describe('round 6 (TASK-135b)', () => {
   it('splices path-field scalars in place preserving quotes, comments, escaped keys, nulls, and unrelated nested fields', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'references/src.sql': 'SELECT 2;\n',
         'tables/orders.md': [
            '---',
            '# header comment',
            'type: Table',
            'title: "Orders" # keep title comment',
            'resource: \'references/orders.sql\' # keep resource comment',
            'sources:',
            '  - title: Source',
            '    resource: references/src.sql # plain scalar comment',
            '"x-acme-\\"quoted\\"": "value"',
            'x-acme-empty: null',
            'x-acme-nested:',
            '  resource: references/orders.sql',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Body text.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      const change = plan.changes.find((c) => c.path === 'tables/orders.md')
      expect(change).toBeDefined()
      expect(change!.after).toBe(
         [
            '---',
            '# header comment',
            'type: Table',
            'title: "Orders" # keep title comment',
            'resource: \'/references/orders.sql\' # keep resource comment',
            'sources:',
            '  - title: Source',
            '    resource: /references/src.sql # plain scalar comment',
            '"x-acme-\\"quoted\\"": "value"',
            'x-acme-empty: null',
            'x-acme-nested:',
            '  resource: references/orders.sql',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Body text.',
            '',
         ].join('\n')
      )
   })

   it('reports C013 and leaves the whole file unchanged on a multi-line or nested-flow path field', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'tables/multiline.md': [
            '---',
            'type: Table',
            'title: Multiline',
            'resource: |-',
            '  references/orders.sql',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
         'tables/nested-flow.md': [
            '---',
            'type: Table',
            'title: Nested Flow',
            'executor: { resource: "references/orders.sql" }',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Acme docs.', license: 'CC-BY-4.0' } },
         CTX
      )

      expect(plan.changes.find((c) => c.path === 'tables/multiline.md')).toBeUndefined()
      expect(plan.changes.find((c) => c.path === 'tables/nested-flow.md')).toBeUndefined()
      const c013 = plan.findings.filter((f) => f.code === 'C013')
      expect(c013.length).toBe(2)
      expect(c013.find((f) => f.file === 'tables/multiline.md')?.message).toBe(
         'path field resource could not be rewritten in place; fix it by hand'
      )
      expect(c013.find((f) => f.file === 'tables/nested-flow.md')?.message).toBe(
         'path field executor.resource could not be rewritten in place; fix it by hand'
      )
   })

   it('splices root index.md in place preserving comments, quoting style, and custom keys, and reports C010 on flow root', async () => {
      const blockFiles: Record<string, string> = {
         'index.md': [
            '---',
            '# root comment',
            'okf_version: \'0.2\' # version note',
            'title: "Old Title" # title note',
            'x-acme-custom: 42',
            '---',
            '',
            '# Contents',
            '',
         ].join('\n'),
      }
      const blockPlan = await OkfContent.convert(
         new MemoryBundleFileSystem(blockFiles),
         { to: '0.3', root: { title: 'New Title', description: 'Added desc.', license: 'CC-BY-4.0' } },
         CTX
      )
      expect(blockPlan.findings).toEqual([])
      const blockChange = blockPlan.changes.find((c) => c.path === 'index.md')
      expect(blockChange?.after).toBe(
         [
            '---',
            '# root comment',
            'okf_version: \'0.3\' # version note',
            'title: "New Title" # title note',
            'x-acme-custom: 42',
            'description: "Added desc."',
            'license: "CC-BY-4.0"',
            '---',
            '',
            '# Contents',
            '',
         ].join('\n')
      )

      const flowFiles: Record<string, string> = {
         'index.md': '---\n{ okf_version: "0.2", title: "Acme" }\n---\n\n# Contents\n',
      }
      const flowPlan = await OkfContent.convert(
         new MemoryBundleFileSystem(flowFiles),
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )
      expect(flowPlan.changes.find((c) => c.path === 'index.md')).toBeUndefined()
      const c010 = flowPlan.findings.filter((f) => f.code === 'C010')
      expect(c010.length).toBe(1)
      expect(c010[0].level).toBe('error')
      expect(c010[0].file).toBe('index.md')
   })

   it('splices content hash without re-serialising comments or existing hash line formatting', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'tables/orders.md': [
            '---',
            '# keep comment',
            'type: Table',
            'title: "Orders"',
            'x-acme-empty: null',
            'x-quatrain-content-hash: "sha256:0000000000000000000000000000000000000000000000000000000000000000" # hash note',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX_WITH_HASH
      )

      const after = plan.changes.find((c) => c.path === 'tables/orders.md')?.after
      expect(after).toBeDefined()
      expect(after).toContain('# keep comment\n')
      expect(after).toContain('x-acme-empty: null\n')
      expect(after).toMatch(
         /x-quatrain-content-hash: "sha256:[0-9a-f]{64}" # hash note\n/
      )
      const parsed = okfV0_3.parse(after!)
      expect(checkContentHash(parsed, { strict: true })).toEqual([])
   })

   it('reports C012 and keeps ambiguous targets that exist both from the file directory and from the root', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'shared.md': '---\ntype: Note\ntitle: Root\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\n---\n\nRoot.\n',
         'tables/shared.md': '---\ntype: Note\ntitle: Local\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\n---\n\nLocal.\n',
         'tables/orders.md': [
            '---',
            'type: Table',
            'title: Orders',
            'resource: shared.md',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [shared](shared.md#top).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )

      expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
      const c012 = plan.findings.filter((f) => f.code === 'C012')
      expect(c012.length).toBe(2)
      expect(c012.every((f) => f.level === 'warning' && f.file === 'tables/orders.md')).toBe(true)
      expect(c012.find((f) => f.key === 'resource')?.message).toBe(
         'shared.md is ambiguous: it points to tables/shared.md under v0.3 and to shared.md under v0.2; choose one by hand'
      )
      expect(c012.find((f) => f.line !== undefined)?.message).toBe(
         'shared.md#top is ambiguous: it points to tables/shared.md under v0.3 and to shared.md under v0.2; choose one by hand'
      )
   })

   it('preserves links inside 1-to-5-backtick code spans containing shorter runs', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'tables/doc.md': '---\ntype: Doc\ntitle: Doc\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\n---\n\nDoc.\n',
         'guides/spans.md': [
            '---',
            'type: Guide',
            'title: Spans',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Two: ``a`[no](tables/doc.md)`b`` and [yes](tables/doc.md).',
            'Three: ```x``[no](tables/doc.md)``y``` and [yes2](tables/doc.md).',
            'Five: `````p````[no](tables/doc.md)`q````` and [yes3](tables/doc.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )

      const after = plan.changes.find((c) => c.path === 'guides/spans.md')?.after
      expect(after).toBeDefined()
      expect(after).toContain('Two: ``a`[no](tables/doc.md)`b`` and [yes](/tables/doc.md).')
      expect(after).toContain('Three: ```x``[no](tables/doc.md)``y``` and [yes2](/tables/doc.md).')
      expect(after).toContain('Five: `````p````[no](tables/doc.md)`q````` and [yes3](/tables/doc.md).')
   })
})

describe('round 7 (TASK-135d)', () => {
   const SPECIAL_VALUES = [
      '.5',
      '12.',
      '1e3',
      'true',
      'null',
      '~',
      '0x1F',
      '- x',
      'a: b',
      '#x',
      "'quote",
      '"dq"',
      '{x}',
      '[x]',
   ] as const

   it.each(SPECIAL_VALUES)(
      'quotes root title %j when inserted or replacing plain, single-quoted, or double-quoted scalars',
      async (value) => {
         const variants = [
            { label: 'inserted', index: '---\nokf_version: "0.2"\n---\n\n# Contents\n' },
            { label: 'plain', index: '---\nokf_version: "0.2"\ntitle: Old\n---\n\n# Contents\n' },
            { label: 'single', index: "---\nokf_version: '0.2'\ntitle: 'Old'\n---\n\n# Contents\n" },
            { label: 'double', index: '---\nokf_version: "0.2"\ntitle: "Old"\n---\n\n# Contents\n' },
         ]

         for (const variant of variants) {
            const files: Record<string, string> = { 'index.md': variant.index }
            const plan = await OkfContent.convert(
               new MemoryBundleFileSystem(files),
               { to: '0.3', root: { title: value, description: 'Desc.', license: 'CC-BY-4.0' } },
               CTX
            )
            expect(plan.findings.filter((f) => f.code === 'C010')).toEqual([])
            const after = plan.changes.find((c) => c.path === 'index.md')?.after
            expect(after).toBeDefined()

            if (variant.label === 'single' && !value.includes("'")) {
               expect(after).toContain(`title: '${value}'\n`)
            } else {
               expect(after).toContain(`title: ${JSON.stringify(value)}\n`)
            }

            const parsed = okfV0_3.parse(after!)
            expect(typeof parsed.frontmatter.title).toBe('string')
            expect(parsed.frontmatter.title).toBe(value)
         }
      }
   )

   it.each(SPECIAL_VALUES)(
      'quotes path field value %j so frontmatter reparses to the exact string',
      async (value) => {
         const usesQueryOrFragment = value === '.5' || value === 'a: b' || value === '#x'
         const rootFileName = usesQueryOrFragment ? 'refs/doc.md' : value
         const rawResource =
            value === '.5'
               ? 'refs/doc.md?v=.5'
               : value === 'a: b'
                 ? 'refs/doc.md?q=a: b'
                 : value === '#x'
                   ? 'refs/doc.md#x'
                   : value
         const expectedRewritten =
            value === '.5'
               ? '/refs/doc.md?v=.5'
               : value === 'a: b'
                 ? '/refs/doc.md?q=a: b'
                 : value === '#x'
                   ? '/refs/doc.md#x'
                   : `/${value
                        .replace(/%/g, '%25')
                        .replace(/ /g, '%20')
                        .replace(/\(/g, '%28')
                        .replace(/\)/g, '%29')
                        .replace(/#/g, '%23')
                        .replace(/\?/g, '%3F')}`

         const files: Record<string, string> = {
            'index.md': '# Contents\n',
            [rootFileName]: 'content\n',
            'guides/item.md': [
               '---',
               'type: Guide',
               'title: Item',
               `resource: ${JSON.stringify(rawResource)}`,
               'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
               '---',
               '',
               'Body.',
               '',
            ].join('\n'),
         }
         const plan = await OkfContent.convert(
            new MemoryBundleFileSystem(files),
            { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
            CTX
         )
         expect(plan.findings.filter((f) => f.code === 'C010' || f.code === 'C013')).toEqual([])
         const after = plan.changes.find((c) => c.path === 'guides/item.md')?.after
         expect(after).toBeDefined()
         const parsed = okfV0_3.parse(after!)
         expect(typeof parsed.frontmatter.resource).toBe('string')
         expect(parsed.frontmatter.resource).toBe(expectedRewritten)
      }
   )

   it('switches single-quoted path field to JSON.stringify when rewritten value contains a single quote', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         "'quote": 'content\n',
         'guides/item.md': [
            '---',
            'type: Guide',
            'title: Item',
            "resource: '''quote'",
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Body.',
            '',
         ].join('\n'),
      }
      const plan = await OkfContent.convert(
         new MemoryBundleFileSystem(files),
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )
      expect(plan.findings.filter((f) => f.code === 'C013')).toEqual([])
      const after = plan.changes.find((c) => c.path === 'guides/item.md')?.after
      expect(after).toBeDefined()
      expect(after).toContain(`resource: ${JSON.stringify("/'quote")}\n`)
      expect(okfV0_3.parse(after!).frontmatter.resource).toBe("/'quote")
   })

   it.each([
      {
         label: 'empty title without comment',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle:\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'empty title with comment',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle: # empty note\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'empty okf_version',
         key: 'okf_version',
         frontmatter: 'okf_version:\ntitle: Old\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'anchor on title',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle: &a "Old"\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'alias on title',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\nx-ref: &a "Old"\ntitle: *a\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'literal block scalar on title',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle: |-\n  Old\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'folded block scalar on title',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle: >-\n  Old\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'multi-line quoted scalar on title',
         key: 'title',
         frontmatter: 'okf_version: "0.2"\ntitle: "Old\n  line 2"\ndescription: Desc.\nlicense: CC-BY-4.0',
      },
      {
         label: 'flow mapping root',
         key: 'okf_version',
         frontmatter: '{ okf_version: "0.2", title: "Old" }',
      },
      {
         label: 'indented root mapping',
         key: 'okf_version',
         frontmatter: '  okf_version: "0.2"\n  title: "Old"\n  description: Desc.\n  license: CC-BY-4.0',
      },
   ])(
      'reports C010 with generalised message and leaves index.md unchanged for $label',
      async ({ key, frontmatter }) => {
         const files: Record<string, string> = {
            'index.md': `---\n${frontmatter}\n---\n\n# Contents\n`,
         }
         const fs = new MemoryBundleFileSystem(files)
         const plan = await OkfContent.convert(
            fs,
            { to: '0.3', root: { title: 'New Title', description: 'Desc.', license: 'CC-BY-4.0' } },
            CTX
         )

         expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()
         const c010 = plan.findings.filter((f) => f.code === 'C010')
         expect(c010.length).toBe(1)
         expect(c010[0].level).toBe('error')
         expect(c010[0].file).toBe('index.md')
         expect(c010[0].key).toBe(key)
         expect(c010[0].message).toMatch(
            new RegExp(`^${key} in index\\.md cannot be updated in place \\([^)]+\\); update it by hand and convert again$`)
         )

         const targetFs = new MemoryBundleFileSystem(files)
         await expect(OkfContent.applyPlan(targetFs, plan)).rejects.toThrow(/C010/)
         expect(await targetFs.read('index.md')).toBe(files['index.md'])
      }
   )

   it.each([
      {
         label: 'empty hash without comment',
         frontmatter: [
            'type: Table',
            'title: Orders',
            `${contentHashKey()}:`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'empty hash with comment',
         frontmatter: [
            'type: Table',
            'title: Orders',
            `${contentHashKey()}: # hash note`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'anchor on hash',
         frontmatter: [
            'type: Table',
            'title: Orders',
            `${contentHashKey()}: &h "sha256:0000000000000000000000000000000000000000000000000000000000000000"`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'alias on hash',
         frontmatter: [
            'type: Table',
            'title: Orders',
            'x-ref: &h "sha256:0000000000000000000000000000000000000000000000000000000000000000"',
            `${contentHashKey()}: *h`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'block scalar on hash',
         frontmatter: [
            'type: Table',
            'title: Orders',
            `${contentHashKey()}: |-`,
            '  sha256:0000000000000000000000000000000000000000000000000000000000000000',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'flow mapping concept',
         frontmatter: '{ type: Table, title: "Orders" }',
      },
      {
         label: 'indented root mapping concept',
         frontmatter: [
            '  type: Table',
            '  title: Orders',
            '  generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
   ])(
      'reports C010 and reverts concept byte for byte when content hash cannot be spliced ($label)',
      async ({ frontmatter }) => {
         const hashKey = contentHashKey()
         const files: Record<string, string> = {
            'index.md': '# Contents\n',
            'references/orders.sql': 'SELECT 1;\n',
            'tables/orders.md': `---\n${frontmatter}\n---\n\nSee [sql](references/orders.sql).\n`,
         }
         const fs = new MemoryBundleFileSystem(files)
         const plan = await OkfContent.convert(
            fs,
            { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
            CTX_WITH_HASH
         )

         expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
         const c010 = plan.findings.filter((f) => f.code === 'C010' && f.file === 'tables/orders.md')
         expect(c010.length).toBe(1)
         expect(c010[0].level).toBe('error')
         expect(c010[0].key).toBe(hashKey)
         expect(c010[0].message).toMatch(
            new RegExp(
               `^${hashKey} in tables/orders\\.md cannot be updated in place \\([^)]+\\); update it by hand and convert again$`
            )
         )

         const targetFs = new MemoryBundleFileSystem(files)
         await expect(OkfContent.applyPlan(targetFs, plan)).rejects.toThrow(/C010/)
      }
   )

   it.each([
      {
         label: 'anchor on path field',
         frontmatter: [
            'type: Table',
            'title: Orders',
            'resource: &r "references/orders.sql"',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'alias on path field',
         frontmatter: [
            'type: Table',
            'title: Orders',
            'x-ref: &r "references/orders.sql"',
            'resource: *r',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'folded block scalar on path field',
         frontmatter: [
            'type: Table',
            'title: Orders',
            'resource: >-',
            '  references/orders.sql',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
      {
         label: 'indented root mapping on path field',
         frontmatter: [
            '  type: Table',
            '  title: Orders',
            '  resource: references/orders.sql',
            '  generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         ].join('\n'),
      },
   ])(
      'reports C013 warning and leaves concept unchanged for $label',
      async ({ frontmatter }) => {
         const files: Record<string, string> = {
            'index.md': '# Contents\n',
            'references/orders.sql': 'SELECT 1;\n',
            'tables/orders.md': `---\n${frontmatter}\n---\n\nSee [sql](references/orders.sql).\n`,
         }
         const plan = await OkfContent.convert(
            new MemoryBundleFileSystem(files),
            { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
            CTX
         )

         expect(plan.changes.find((c) => c.path === 'tables/orders.md')).toBeUndefined()
         expect(plan.findings.filter((f) => f.code === 'C010')).toEqual([])
         const c013 = plan.findings.filter((f) => f.code === 'C013' && f.file === 'tables/orders.md')
         expect(c013.length).toBe(1)
         expect(c013[0].level).toBe('warning')
         expect(c013[0].key).toBe('resource')
      }
   )

   it('inserts content hash as JSON.stringify and preserves plain or single-quoted existing hash style', async () => {
      const hashKey = contentHashKey()
      const dummyHash = 'sha256:0000000000000000000000000000000000000000000000000000000000000000'
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'tables/inserted.md': [
            '---',
            'type: Table',
            'title: Inserted',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
         'tables/plain.md': [
            '---',
            'type: Table',
            'title: Plain',
            `${hashKey}: ${dummyHash}`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
         'tables/single.md': [
            '---',
            'type: Table',
            'title: Single',
            `${hashKey}: '${dummyHash}'`,
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [sql](references/orders.sql).',
            '',
         ].join('\n'),
      }
      const plan = await OkfContent.convert(
         new MemoryBundleFileSystem(files),
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX_WITH_HASH
      )

      const insertedAfter = plan.changes.find((c) => c.path === 'tables/inserted.md')?.after
      const plainAfter = plan.changes.find((c) => c.path === 'tables/plain.md')?.after
      const singleAfter = plan.changes.find((c) => c.path === 'tables/single.md')?.after
      expect(insertedAfter).toMatch(new RegExp(`${hashKey}: "sha256:[0-9a-f]{64}"\\n`))
      expect(plainAfter).toMatch(new RegExp(`${hashKey}: sha256:[0-9a-f]{64}\\n`))
      expect(singleAfter).toMatch(new RegExp(`${hashKey}: 'sha256:[0-9a-f]{64}'\\n`))
   })
})

describe('round 8 (TASK-135f)', () => {
   it('reports C010 once and leaves index.md absent from plan.changes when root frontmatter is refused even with body links', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: &a Acme',
            'description: Desc.',
            'license: CC-BY-4.0',
            '---',
            '',
            '# Contents',
            '',
            'See [x](tables/a.md).',
            '',
         ].join('\n'),
         'tables/a.md': [
            '---',
            'type: Table',
            'title: A',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Table A.',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'New Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )

      const c010 = plan.findings.filter((f) => f.code === 'C010' && f.file === 'index.md')
      expect(c010.length).toBe(1)
      expect(c010[0].level).toBe('error')
      expect(c010[0].key).toBe('title')
      expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()
   })

   it('reports C013 once and leaves concept absent from plan.changes even with a rewritable body link', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
         'references/orders.sql': 'SELECT 1;\n',
         'tables/a.md': [
            '---',
            'type: Table',
            'title: A',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Table A.',
            '',
         ].join('\n'),
         'guides/refused.md': [
            '---',
            'type: Guide',
            'title: Refused Guide',
            'resource: &r "references/orders.sql"',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'See [x](tables/a.md).',
            '',
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX_WITH_HASH
      )

      const c013 = plan.findings.filter((f) => f.code === 'C013' && f.file === 'guides/refused.md')
      expect(c013.length).toBe(1)
      expect(c013[0].level).toBe('warning')
      expect(c013[0].key).toBe('resource')
      expect(plan.findings.filter((f) => f.code === 'C010' && f.file === 'guides/refused.md')).toEqual([])
      expect(plan.changes.find((c) => c.path === 'guides/refused.md')).toBeUndefined()
   })

   it('leaves a sub-index with title unchanged and reports C008 when the root index is refused with C010', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '---',
            'okf_version: "0.2"',
            'title: &a Acme',
            'description: Desc.',
            'license: CC-BY-4.0',
            '---',
            '',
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
         ].join('\n'),
      }
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(
         fs,
         { to: '0.3', root: { title: 'New Acme', description: 'Desc.', license: 'CC-BY-4.0' } },
         CTX
      )

      const c010 = plan.findings.filter((f) => f.code === 'C010' && f.file === 'index.md')
      expect(c010.length).toBe(1)
      expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()

      const c008 = plan.findings.filter((f) => f.code === 'C008' && f.file === 'tables/index.md')
      expect(c008.length).toBe(1)
      expect(c008[0].level).toBe('warning')
      expect(plan.findings.filter((f) => f.code === 'C003' && f.file === 'tables/index.md')).toEqual([])
      expect(plan.changes.find((c) => c.path === 'tables/index.md')).toBeUndefined()
   })
})
