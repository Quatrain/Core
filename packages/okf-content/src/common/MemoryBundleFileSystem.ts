/**
 * @quatrain/okf-content - in-memory bundle file system
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, Okf } from '@quatrain/okf'

/**
 * Bundle held in memory: tests, browsers, previews of a plan.
 *
 * Paths follow the port rules (POSIX, relative to the root, no escape).
 */
export class MemoryBundleFileSystem implements BundleFileSystemInterface {
   protected readonly files = new Map<string, string>()

   /** @param files - Initial content, by bundle path. */
   constructor(files: Record<string, string> = {}) {
      for (const [path, data] of Object.entries(files)) {
         this.files.set(Okf.normalizeBundlePath(path), data)
      }
   }

   /** @inheritdoc */
   async list(dir = ''): Promise<string[]> {
      const prefix = Okf.normalizeBundlePath(dir)
      return [...this.files.keys()]
         .filter((path) => prefix === '' || path.startsWith(`${prefix}/`))
         .sort()
   }

   /** @inheritdoc */
   async read(path: string): Promise<string> {
      const key = Okf.normalizeBundlePath(path)
      const data = this.files.get(key)
      if (data === undefined) {
         throw new Error(`OKF bundle file not found: '${key}'`)
      }
      return data
   }

   /** @inheritdoc */
   async write(path: string, data: string): Promise<void> {
      this.files.set(Okf.normalizeBundlePath(path), data)
   }

   /** @inheritdoc */
   async remove(path: string): Promise<void> {
      this.files.delete(Okf.normalizeBundlePath(path))
   }

   /** Tells whether a file, or a directory holding files, exists. */
   async exists(path: string): Promise<boolean> {
      const key = Okf.normalizeBundlePath(path)
      if (key === '' || this.files.has(key)) {
         return true
      }
      for (const file of this.files.keys()) {
         if (file.startsWith(`${key}/`)) {
            return true
         }
      }
      return false
   }
}
