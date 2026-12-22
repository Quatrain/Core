import {
   MemoryBundleFileSystem,
   OkfActionContextInterface,
   OkfContent,
} from '../../index'

const CTX: OkfActionContextInterface = {
   by: 'agent/model-2',
   now: new Date('2026-07-02T08:00:00Z'),
   contentHash: false,
}

describe('applyPlan', () => {
   it('refuses a plan with C006 findings, names the files, and leaves the file system unchanged', async () => {
      const files: Record<string, string> = {
         'index.md': [
            '# Contents',
            '',
            '* [Orders](tables/orders.md)',
            '',
         ].join('\n'),
         'tables/orders.md': '---\ntype: Table\ntitle: [unclosed\n---\n\nOrders.\n',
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

      expect(plan.findings.some((f) => f.code === 'C006' && f.file === 'tables/orders.md')).toBe(true)
      expect(plan.changes.length).toBeGreaterThan(0)

      await expect(OkfContent.applyPlan(fs, plan)).rejects.toThrow(/tables\/orders\.md/)

      expect(await fs.list()).toEqual(Object.keys(files).sort())
      for (const [path, content] of Object.entries(files)) {
         expect(await fs.read(path)).toBe(content)
      }
   })

   it('applies a clean plan without C006 findings', async () => {
      const files: Record<string, string> = {
         'index.md': '# Contents\n',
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

      expect(plan.findings.filter((f) => f.code === 'C006')).toEqual([])
      await OkfContent.applyPlan(fs, plan)

      const rootIndex = await fs.read('index.md')
      expect(rootIndex).toContain('okf_version: "0.3"')
      expect(rootIndex).toContain('title: "Acme"')
   })

   it('refuses a plan with C010 findings, names the file, and leaves the file system unchanged', async () => {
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

      expect(plan.findings.some((f) => f.code === 'C010' && f.file === 'index.md')).toBe(true)
      expect(plan.changes.length).toBeGreaterThan(0)

      await expect(OkfContent.applyPlan(fs, plan)).rejects.toThrow(/index\.md/)

      expect(await fs.list()).toEqual(Object.keys(files).sort())
      for (const [path, content] of Object.entries(files)) {
         expect(await fs.read(path)).toBe(content)
      }
   })
})
