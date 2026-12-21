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

      const targetFs = new MemoryBundleFileSystem(files)
      await OkfContent.applyPlan(targetFs, plan)
      expect(await targetFs.read('index.md')).toContain('* [tables](tables/)\n')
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
})
