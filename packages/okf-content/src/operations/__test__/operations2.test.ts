import { MemoryBundleFileSystem, OkfContent } from '../../index'

const LATER = new Date('2026-07-02T08:00:00Z')
const ctx = { by: 'agent/model-2', now: LATER }

const ROOT_INDEX = [
   '---',
   'okf_version: "0.3"',
   'title: Acme knowledge',
   '---',
   '',
   'Curated by the platform team.',
   '',
   '# Tables',
   '',
   '* [Old title](tables/orders.md) - Old description.',
   '* [Gone](tables/gone.md) - Removed meanwhile.',
   '* [Example site](https://example.org) - Kept: not owned.',
   '',
].join('\n')

const ORDERS = [
   '---',
   'type: Table',
   'title: Orders',
   'description: One row per order.',
   'resource: ../references/orders.sql',
   'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
   'verified: { by: "human:ada", at: "2026-06-25T09:00:00Z" }',
   'stale_after: "2026-06-30"',
   '---',
   '',
   'Joined with [customers](customers.md) and [the guide](/guides/start.md).',
   '',
].join('\n')

const files = (): Record<string, string> => ({
   'index.md': ROOT_INDEX,
   'tables/orders.md': ORDERS,
   'tables/customers.md': '---\ntype: Table\ntitle: Customers\ndescription: One row per customer.\nstatus: deprecated\nsuperseded_by: /tables/orders.md\n---\n\nSee [orders](orders.md).\n',
   'guides/start.md': '---\ntype: Guide\ntitle: Start here\n---\n\nRead [orders](../tables/orders.md).\n',
   'references/orders.sql': 'SELECT 1',
   'notes/draft.md': '---\ntype: Note\ntitle: Draft\n---\n\nNothing links here.\n',
})

const open = async (content = files()) => {
   const fs = new MemoryBundleFileSystem(content)
   return { fs, bundle: await OkfContent.openBundle(fs) }
}

describe('moveConcept', () => {
   it('moves a concept, rewrites its relative references and leaves a deprecated stub', async () => {
      const { fs, bundle } = await open()
      const plan = await OkfContent.moveConcept(bundle, 'tables/orders', 'sales/orders', { ...ctx, contentHash: false })
      await OkfContent.applyPlan(fs, plan)

      const moved = await fs.read('sales/orders.md')
      expect(moved).toContain('resource: ../references/orders.sql')
      expect(moved).toContain('[customers](../tables/customers.md)')
      expect(moved).toContain('[the guide](/guides/start.md)')
      expect(moved).toContain('generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }')
      expect(moved).toContain('verified: { by: "human:ada", at: "2026-06-25T09:00:00Z" }')

      const stub = await fs.read('tables/orders.md')
      expect(stub).toBe(
         '---\ntype: Table\ntitle: Orders\nstatus: deprecated\nsuperseded_by: /sales/orders.md\ngenerated:\n  by: agent/model-2\n  at: 2026-07-02T08:00:00Z\n---\n\nMoved to [Orders](/sales/orders.md).\n'
      )
   })

   it('refuses an existing target and an unknown source', async () => {
      const { bundle } = await open()
      await expect(OkfContent.moveConcept(bundle, 'tables/orders', 'guides/start', ctx)).rejects.toThrow(/exists/)
      await expect(OkfContent.moveConcept(bundle, 'tables/none', 'x/y', ctx)).rejects.toThrow(/Unknown concept/)
   })
})

describe('regenerateIndexes', () => {
   it('updates owned entries, drops vanished ones, adds missing ones and keeps prose and metadata', async () => {
      const { bundle } = await open()
      const plan = await OkfContent.regenerateIndexes(bundle)
      const root = plan.changes.find((change) => change.path === 'index.md')!.after
      expect(root).toBe(
         [
            '---',
            'okf_version: "0.3"',
            'title: Acme knowledge',
            '---',
            '',
            'Curated by the platform team.',
            '',
            '# Tables',
            '',
            '* [Orders](tables/orders.md) - One row per order.',
            '* [Example site](https://example.org) - Kept: not owned.',
            '* [guides](guides/)',
            '* [notes](notes/)',
            '* [tables](tables/)',
            '',
         ].join('\n')
      )
   })

   it('creates missing directory indexes without frontmatter', async () => {
      const { bundle } = await open()
      const plan = await OkfContent.regenerateIndexes(bundle)
      const tables = plan.changes.find((change) => change.path === 'tables/index.md')!
      expect(tables.before).toBeNull()
      expect(tables.after).toBe(
         '# Contents\n\n* [Customers](customers.md) - One row per customer.\n* [Orders](orders.md) - One row per order.\n'
      )
      expect(plan.changes.find((change) => change.path === 'references/index.md')).toBeUndefined()
   })

   it('is idempotent and reports up-to-date indexes in check mode', async () => {
      const { fs, bundle } = await open()
      await OkfContent.applyPlan(fs, await OkfContent.regenerateIndexes(bundle))
      const again = await OkfContent.regenerateIndexes(await OkfContent.openBundle(fs))
      expect(again.changes).toEqual([])
   })
})

describe('scan', () => {
   it('summarises concepts with trust, freshness and lifecycle', async () => {
      const { bundle } = await open()
      const rows = await OkfContent.scan(bundle, { now: LATER })
      expect(rows.map((row) => row.id)).toEqual(['guides/start', 'notes/draft', 'tables/customers', 'tables/orders'])
      expect(rows.find((row) => row.id === 'tables/orders')).toEqual({
         id: 'tables/orders',
         path: 'tables/orders.md',
         type: 'Table',
         title: 'Orders',
         description: 'One row per order.',
         status: 'stable',
         trustTier: 'human-reviewed',
         stale: true,
      })
      expect(rows.find((row) => row.id === 'tables/customers')).toMatchObject({
         status: 'deprecated',
         supersededBy: 'tables/orders',
      })
      expect((await OkfContent.scan(bundle, { now: LATER, current: true })).map((row) => row.id)).toEqual([
         'guides/start',
         'notes/draft',
         'tables/orders',
      ])
   })
})

describe('compose', () => {
   it('copies the closure of seed concepts over links and path fields into a new bundle', async () => {
      const { bundle } = await open()
      const plan = await OkfContent.compose(bundle, {
         seeds: ['guides/start'],
         title: 'Onboarding pack',
         description: 'What a newcomer reads first.',
      })
      expect(plan.changes.map((change) => change.path)).toEqual([
         'guides/start.md',
         'index.md',
         'references/orders.sql',
         'tables/customers.md',
         'tables/orders.md',
      ])
      expect(plan.changes.every((change) => change.before === null)).toBe(true)
      const index = plan.changes.find((change) => change.path === 'index.md')!.after!
      expect(index.startsWith('---\nokf_version: "0.3"\ntitle: Onboarding pack\ndescription: What a newcomer reads first.\n---\n')).toBe(true)
      expect(index).toContain('* [Start here](guides/start.md)')

      const target = new MemoryBundleFileSystem()
      await OkfContent.applyPlan(target, plan)
      const composed = await OkfContent.openBundle(target)
      expect(await OkfContent.validate(composed, { now: new Date('2026-06-01T00:00:00Z') })).toEqual([])
   })

   it('reports unknown seeds', async () => {
      const { bundle } = await open()
      await expect(OkfContent.compose(bundle, { seeds: ['nowhere'] })).rejects.toThrow(/Unknown concept/)
   })
})
