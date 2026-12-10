import {
   MemoryBundleFileSystem,
   OkfBundle,
   OkfContent,
   OkfFindingInterface,
} from '../../index'

const NOW = new Date('2026-07-01T00:00:00Z')
const LATER = new Date('2026-07-02T08:00:00Z')

const codes = (findings: OkfFindingInterface[]) =>
   findings.map((f) => `${f.file ?? ''}:${f.code}`).sort()

const ROOT_INDEX = [
   '---',
   'okf_version: "0.3"',
   'title: Acme knowledge',
   'license: CC-BY-4.0',
   '---',
   '',
   '# Tables',
   '',
   '* [Orders](tables/orders.md) - One row per order.',
   '',
].join('\n')

const ORDERS = [
   '---',
   'type: Table',
   'title: Orders',
   'description: One row per order.',
   'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
   '---',
   '',
   'Joined with [customers](customers.md).',
   '',
].join('\n')

const CUSTOMERS = '---\ntype: Table\ntitle: Customers\n---\n\nSee [orders](/tables/orders.md).\n'

const bundleFiles = (): Record<string, string> => ({
   'index.md': ROOT_INDEX,
   'tables/orders.md': ORDERS,
   'tables/customers.md': CUSTOMERS,
   'README.md': '# About this repository\n',
   '.drafts/ignored.md': '---\ntype: [broken\n---\n',
})

const open = async (files = bundleFiles()) => {
   const fs = new MemoryBundleFileSystem(files)
   return { fs, bundle: await OkfContent.openBundle(fs) }
}

describe('OkfBundle', () => {
   it('opens a bundle with its version module and ignores dot-paths', async () => {
      const { bundle } = await open()
      expect(bundle).toBeInstanceOf(OkfBundle)
      expect(bundle.version).toBe('0.3')
      expect(bundle.meta).toEqual({ okf_version: '0.3', title: 'Acme knowledge', license: 'CC-BY-4.0' })
      expect(bundle.files).not.toContain('.drafts/ignored.md')
   })

   it('lists concepts only, with their ids, and filters them', async () => {
      const { bundle } = await open()
      const ids: string[] = []
      for await (const concept of bundle.concepts()) {
         ids.push(concept.id)
      }
      expect(ids).toEqual(['tables/customers', 'tables/orders'])

      const unverified: string[] = []
      for await (const concept of bundle.concepts({ unverified: true })) {
         unverified.push(concept.id)
      }
      expect(unverified).toEqual(['tables/customers', 'tables/orders'])
      expect((await bundle.get('tables/orders'))?.document.frontmatter.title).toBe('Orders')
      expect(await bundle.get('README')).toBeUndefined()
   })

   it('treats a bundle without root index as v0.2', async () => {
      const { bundle } = await open({ 'a.md': '---\ntype: Note\n---\n' })
      expect(bundle.version).toBe('0.2')
   })
})

describe('OkfContent.validate (bundle)', () => {
   it('finds nothing in a conformant bundle except non-concept files', async () => {
      const { bundle } = await open()
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toEqual(['README.md:W120'])
   })

   it('checks reserved files: index frontmatter below the root, log headings and order', async () => {
      const files = {
         ...bundleFiles(),
         'tables/index.md': '---\ntitle: Tables\n---\n\n# Tables\n',
         'log.md': '# Log\n\n## 2026-06-01\n* x\n\n## 2026-06-20\n* y\n\n## June\n* z\n',
      }
      const { bundle } = await open(files)
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toEqual([
         'README.md:W120',
         'log.md:E005',
         'log.md:W118',
         'tables/index.md:E004',
      ])
   })

   it('reports a missing or unquoted okf_version and an unknown licence', async () => {
      const { bundle } = await open({ ...bundleFiles(), 'index.md': '---\nokf_version: 0.3\nlicense: My own terms\n---\n' })
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toEqual([
         'README.md:W120',
         'index.md:W116',
         'index.md:W117',
      ])
   })

   it('reports broken links and missing path fields', async () => {
      const files = {
         ...bundleFiles(),
         'metrics/revenue.md': '---\ntype: Metric\nresource: tables/orders.md\nsuperseded_by: missing.md\nstatus: deprecated\n---\n\nSee [nothing](nothing.md) and [site](https://example.org).\n',
      }
      const { bundle } = await open(files)
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toEqual([
         'README.md:W120',
         'metrics/revenue.md:W115',
         'metrics/revenue.md:W116',
         'metrics/revenue.md:W116',
      ])
   })

   it('reports unreadable frontmatter with E002 and E007', async () => {
      const { bundle } = await open({ ...bundleFiles(), 'bad.md': '---\ntype: A\ntype: B\n---\n' })
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toContain('bad.md:E007')
   })

   it('warns W125 when the bundle has no root index', async () => {
      const { bundle } = await open({ 'a.md': '---\ntype: Note\n---\n' })
      expect(codes(await OkfContent.validate(bundle, { now: NOW }))).toContain(':W125')
   })
})

describe('content operations (plan / apply)', () => {
   const ctx = { by: 'agent/model-2', now: LATER }

   it('creates a concept with provenance, without writing until applied', async () => {
      const { fs, bundle } = await open()
      const plan = await OkfContent.createConcept(
         bundle,
         { path: 'metrics/revenue', type: 'Metric', title: 'Revenue', description: 'Recognized revenue.', tags: ['finance'] },
         { ...ctx, contentHash: false }
      )
      expect(plan.changes).toEqual([
         {
            path: 'metrics/revenue.md',
            before: null,
            after: '---\ntype: Metric\ntitle: Revenue\ndescription: Recognized revenue.\ntags:\n  - finance\ngenerated:\n  by: agent/model-2\n  at: 2026-07-02T08:00:00Z\n---\n',
         },
      ])
      expect(await fs.exists('metrics/revenue.md')).toBe(false)
      await OkfContent.applyPlan(fs, plan)
      expect(await fs.exists('metrics/revenue.md')).toBe(true)
   })

   it('refuses reserved names, dot-paths, existing paths, case-only collisions and a missing actor', async () => {
      const { bundle } = await open()
      const create = (path: string, by = 'agent/m') => OkfContent.createConcept(bundle, { path, type: 'Note' }, { by, now: LATER })
      await expect(create('tables/index.md')).rejects.toThrow(/reserved/)
      await expect(create('.hidden/a.md')).rejects.toThrow(/dot/)
      await expect(create('tables/orders.md')).rejects.toThrow(/exists/)
      await expect(create('tables/Orders.md')).rejects.toThrow(/case/)
      await expect(create('a.md', '')).rejects.toThrow(/actor/)
      await expect(create('a.md', 'nobody')).rejects.toThrow(/actor/)
   })

   it('touches a concept: new generated stamp, only that line changes, stale verifications reported', async () => {
      const files = bundleFiles()
      files['tables/orders.md'] = ORDERS.replace(
         'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
         'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\nverified: { by: "human:ada", at: "2026-06-25T09:00:00Z" }'
      )
      const { bundle } = await open(files)
      const plan = await OkfContent.touchConcept(bundle, 'tables/orders', ctx)
      const after = plan.changes[0].after as string
      expect(after).toContain('generated:\n  by: agent/model-2\n  at: 2026-07-02T08:00:00Z\n')
      expect(after).toContain('verified: { by: "human:ada", at: "2026-06-25T09:00:00Z" }')
      expect(plan.findings.map((f) => f.code)).toEqual(['I204'])
   })

   it('verifies a concept by appending an event, and refuses self-verification', async () => {
      const { bundle } = await open()
      const plan = await OkfContent.verifyConcept(bundle, 'tables/orders', { by: 'human:ada', now: LATER })
      expect(plan.changes[0].after).toContain('verified:\n  - by: human:ada\n    at: 2026-07-02T08:00:00Z\n')
      await expect(
         OkfContent.verifyConcept(bundle, 'tables/orders', { by: 'agent/model-1', now: LATER })
      ).rejects.toThrow(/own content/)
      await expect(OkfContent.verifyConcept(bundle, 'tables/none', { by: 'human:ada', now: LATER })).rejects.toThrow(/Unknown concept/)
   })

   it('deprecates a concept with a root-form superseded_by, keeping generated', async () => {
      const { bundle } = await open()
      const plan = await OkfContent.deprecateConcept(bundle, 'tables/orders', { supersededBy: 'tables/customers' }, ctx)
      const after = plan.changes[0].after as string
      expect(after).toContain('status: deprecated\nsuperseded_by: /tables/customers.md\n')
      expect(after).toContain('generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }')
      await expect(
         OkfContent.deprecateConcept(bundle, 'tables/orders', { supersededBy: 'tables/none' }, ctx)
      ).rejects.toThrow(/Unknown concept/)
   })

   it('refuses to apply a plan when a file changed since it was made', async () => {
      const { fs, bundle } = await open()
      const plan = await OkfContent.touchConcept(bundle, 'tables/orders', ctx)
      await fs.write('tables/orders.md', ORDERS + '\nEdited meanwhile.\n')
      await expect(OkfContent.applyPlan(fs, plan)).rejects.toThrow(/changed since the plan/)
   })
})
