import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { NodeBundleFileSystem, OkfPathEscapeError } from '../index'

describe('NodeBundleFileSystem', () => {
   let root: string
   let bundle: NodeBundleFileSystem

   beforeEach(async () => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), 'okf-bundle-'))
      bundle = new NodeBundleFileSystem(root)
   })

   afterEach(async () => {
      await fs.rm(root, { recursive: true, force: true })
   })

   it('fails fast on an empty root', () => {
      expect(() => new NodeBundleFileSystem('')).toThrow(/root/)
   })

   it('writes, reads, checks and removes files relative to the root', async () => {
      await bundle.write('topics/acme.md', '# Acme\n')

      expect(await bundle.exists('topics/acme.md')).toBe(true)
      expect(await bundle.read('topics/acme.md')).toBe('# Acme\n')
      expect(await fs.readFile(path.join(root, 'topics', 'acme.md'), 'utf8')).toBe('# Acme\n')

      await bundle.remove('topics/acme.md')
      expect(await bundle.exists('topics/acme.md')).toBe(false)
   })

   it('treats a leading slash as the bundle root', async () => {
      await bundle.write('/index.md', 'root')
      expect(await bundle.read('index.md')).toBe('root')
   })

   it('lists files recursively, sorted, as POSIX paths relative to the root', async () => {
      await bundle.write('index.md', '')
      await bundle.write('b/two.md', '')
      await bundle.write('a/deep/one.md', '')

      expect(await bundle.list()).toEqual(['a/deep/one.md', 'b/two.md', 'index.md'])
      expect(await bundle.list('a')).toEqual(['a/deep/one.md'])
      expect(await bundle.list('missing')).toEqual([])
   })

   it('refuses paths escaping the root', async () => {
      await expect(bundle.read('../secret.md')).rejects.toThrow(OkfPathEscapeError)
      await expect(bundle.write('a/../../secret.md', 'x')).rejects.toThrow(OkfPathEscapeError)
      await expect(bundle.list('..')).rejects.toThrow(OkfPathEscapeError)
   })

   it('refuses symbolic links pointing outside the root', async () => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'okf-outside-'))
      try {
         await fs.writeFile(path.join(outside, 'secret.md'), 'secret')
         await fs.symlink(outside, path.join(root, 'link'))

         await expect(bundle.read('link/secret.md')).rejects.toThrow(OkfPathEscapeError)
      } finally {
         await fs.rm(outside, { recursive: true, force: true })
      }
   })

   it('reports a missing file on read with its bundle path', async () => {
      await expect(bundle.read('nope.md')).rejects.toThrow(/nope\.md/)
   })
})
