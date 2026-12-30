import { createHash } from 'node:crypto'
import {
   MemoryBundleFileSystem,
   OkfContent,
   canonicalBody,
   contentHash,
   contentHashKey,
   sha256Hex,
} from '../../index'

const LATER = new Date('2026-07-02T08:00:00Z')
const ctx = { by: 'agent/model-2', now: LATER }

describe('sha256Hex (pure, browser-safe)', () => {
   it('matches the FIPS 180-2 vectors and node:crypto', () => {
      expect(sha256Hex(new TextEncoder().encode(''))).toBe(
         'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      )
      expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(
         'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      )
      for (const text of ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'é ✓ 🙂\n'.repeat(40)]) {
         const bytes = new TextEncoder().encode(text)
         expect(sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'))
      }
   })
})

describe('content hash', () => {
   it('hashes the body only, with LF line endings', () => {
      expect(canonicalBody('a\r\nb\rc\n')).toBe('a\nb\nc\n')
      expect(contentHash('a\r\nb\n')).toBe(contentHash('a\nb\n'))
      expect(contentHash('a\nb\n')).not.toBe(contentHash('a\nb \n'))
      expect(contentHash('\nBody.\n')).toBe(`sha256:${createHash('sha256').update('\nBody.\n').digest('hex')}`)
   })

   it('names the key after the producer', () => {
      expect(contentHashKey()).toBe('x-quatrain-content-hash')
      expect(contentHashKey('acme')).toBe('x-acme-content-hash')
      expect(() => contentHashKey('Not Valid')).toThrow(/producer/)
   })
})

const BODY = '\nOne row per order.\n'
const withHash = (hash: string) =>
   `---\ntype: Table\ntitle: Orders\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\nx-quatrain-content-hash: "${hash}"\n---\n${BODY}`

const open = async (files: Record<string, string>) => {
   const fs = new MemoryBundleFileSystem({ 'index.md': '---\nokf_version: "0.3"\n---\n', ...files })
   return { fs, bundle: await OkfContent.openBundle(fs) }
}

const codesOf = async (files: Record<string, string>, options = {}) => {
   const { bundle } = await open(files)
   return (await OkfContent.validate(bundle, { now: LATER, ...options }))
      .filter((f) => f.code.startsWith('X'))
      .map((f) => `${f.code}:${f.level}`)
}

describe('validation of the content hash (X001-X003)', () => {
   it('accepts a matching hash and ignores concepts without one', async () => {
      expect(await codesOf({ 'orders.md': withHash(contentHash(BODY)), 'plain.md': '---\ntype: Note\n---\n' })).toEqual([])
   })

   it('X001 when the body changed outside the tooling, error with strict or required', async () => {
      const files = { 'orders.md': withHash(contentHash('\nSomething else.\n')) }
      expect(await codesOf(files)).toEqual(['X001:warning'])
      expect(await codesOf(files, { strict: true })).toEqual(['X001:error'])
      expect(await codesOf(files, { profile: { contentHash: { required: true } } })).toEqual(['X001:error'])
   })

   it('X002 for a malformed value or an unknown algorithm', async () => {
      expect(await codesOf({ 'orders.md': withHash('md5:abc') })).toEqual(['X002:warning'])
      expect(await codesOf({ 'orders.md': withHash('sha256:XYZ') })).toEqual(['X002:warning'])
   })

   it('X003 for a missing hash only when the profile requires it', async () => {
      const files = { 'plain.md': '---\ntype: Note\n---\n' }
      expect(await codesOf(files)).toEqual([])
      expect(await codesOf(files, { profile: { contentHash: { required: true } } })).toEqual(['X003:warning'])
   })

   it('uses the producer of the profile', async () => {
      const file = withHash(contentHash('\nother\n')).replace('x-quatrain-content-hash', 'x-acme-content-hash')
      expect(await codesOf({ 'orders.md': file })).toEqual([])
      expect(await codesOf({ 'orders.md': file }, { profile: { contentHash: { producer: 'acme' } } })).toEqual(['X001:warning'])
   })
})

describe('operations keep the content hash', () => {
   it('createConcept writes the hash of the body', async () => {
      const { bundle } = await open({})
      const plan = await OkfContent.createConcept(bundle, { path: 'a', type: 'Note', body: BODY }, ctx)
      expect(plan.changes[0].after).toContain(`x-quatrain-content-hash: sha256:${contentHash(BODY).slice(7)}\n`)
   })

   it('can be turned off or use another producer', async () => {
      const { bundle } = await open({})
      const off = await OkfContent.createConcept(bundle, { path: 'a', type: 'Note' }, { ...ctx, contentHash: false })
      expect(off.changes[0].after).not.toContain('content-hash')
      const acme = await OkfContent.createConcept(bundle, { path: 'a', type: 'Note' }, { ...ctx, contentHash: { producer: 'acme' } })
      expect(acme.changes[0].after).toContain('x-acme-content-hash:')
   })

   it('touchConcept recomputes the hash after a body edit made with the tooling', async () => {
      const { fs, bundle } = await open({ 'orders.md': withHash(contentHash(BODY)) })
      await fs.write('orders.md', withHash(contentHash(BODY)).replace(BODY, '\nEdited.\n'))
      const plan = await OkfContent.touchConcept(await OkfContent.openBundle(fs), 'orders', ctx)
      expect(plan.changes[0].after).toContain(`x-quatrain-content-hash: ${contentHash('\nEdited.\n')}`)
      expect(bundle.version).toBe('0.3')
   })

   it('verifyConcept refuses a concept whose hash does not match', async () => {
      const { bundle } = await open({ 'orders.md': withHash(contentHash('\nother\n')) })
      await expect(OkfContent.verifyConcept(bundle, 'orders', { by: 'human:ada', now: LATER })).rejects.toThrow(/content hash/)
      const ok = await open({ 'orders.md': withHash(contentHash(BODY)) })
      await expect(OkfContent.verifyConcept(ok.bundle, 'orders', { by: 'human:ada', now: LATER })).resolves.toBeDefined()
   })

   it('moveConcept hashes the moved body and the stub', async () => {
      const { fs, bundle } = await open({ 'a/orders.md': withHash(contentHash(BODY)).replace(BODY, '\nSee [x](x.md).\n'), 'a/x.md': '---\ntype: Note\n---\n' })
      await OkfContent.applyPlan(fs, await OkfContent.moveConcept(bundle, 'a/orders', 'b/orders', ctx))
      const moved = await fs.read('b/orders.md')
      expect(moved).toContain(`x-quatrain-content-hash: ${contentHash('\nSee [x](../a/x.md).\n')}`)
      const stub = await fs.read('a/orders.md')
      expect(stub).toContain('x-quatrain-content-hash: sha256:')
      expect(await codesOf({ 'b/orders.md': moved, 'a/orders.md': stub, 'a/x.md': '---\ntype: Note\n---\n' })).toEqual([])
   })
})
