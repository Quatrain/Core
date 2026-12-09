/**
 * @quatrain/okf - Node file system adapter
 * @description Bundle file system over Node `fs`, jailed to the bundle root
 * @license AGPL-3.0-only
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { OkfPathEscapeError } from './errors'
import { Okf } from './Okf'
import { BundleFileSystemInterface } from './types'

/**
 * Reads and writes a bundle stored in a local directory.
 *
 * Every path is resolved against the root and refused when it leaves it, including
 * through symbolic links.
 */
export class NodeBundleFileSystem implements BundleFileSystemInterface {
   protected readonly root: string

   /**
    * @param root - Directory holding the bundle (its root `index.md`).
    * @throws {Error} If `root` is empty.
    */
   constructor(root: string) {
      if (!root || root.trim() === '') {
         throw new Error('NodeBundleFileSystem: "root" is required and cannot be empty')
      }
      this.root = path.resolve(root)
   }

   /** @inheritdoc */
   async list(dir = ''): Promise<string[]> {
      const relative = Okf.normalizeBundlePath(dir)
      const absolute = await this.resolve(dir)
      const files: string[] = []
      const walk = async (current: string, prefix: string): Promise<void> => {
         let entries
         try {
            entries = await fs.readdir(current, { withFileTypes: true })
         } catch (error: any) {
            if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
               return
            }
            throw error
         }
         for (const entry of entries) {
            const child = prefix ? `${prefix}/${entry.name}` : entry.name
            if (entry.isDirectory()) {
               await walk(path.join(current, entry.name), child)
            } else if (entry.isFile()) {
               files.push(child)
            }
         }
      }
      await walk(absolute, relative)
      return files.sort()
   }

   /** @inheritdoc */
   async read(file: string): Promise<string> {
      const absolute = await this.resolve(file)
      try {
         return await fs.readFile(absolute, 'utf8')
      } catch (error: any) {
         if (error?.code === 'ENOENT') {
            throw new Error(`OKF bundle file not found: '${Okf.normalizeBundlePath(file)}'`)
         }
         throw error
      }
   }

   /** @inheritdoc */
   async write(file: string, data: string): Promise<void> {
      const absolute = await this.resolve(file)
      await fs.mkdir(path.dirname(absolute), { recursive: true })
      await fs.writeFile(absolute, data, 'utf8')
   }

   /** @inheritdoc */
   async remove(file: string): Promise<void> {
      await fs.rm(await this.resolve(file), { force: true })
   }

   /** @inheritdoc */
   async exists(file: string): Promise<boolean> {
      try {
         await fs.access(await this.resolve(file))
         return true
      } catch {
         return false
      }
   }

   /**
    * Resolves a bundle path to an absolute path inside the root.
    *
    * The deepest existing ancestor is resolved through `realpath`, so a symbolic link
    * pointing outside the root is refused as well.
    *
    * @throws {OkfPathEscapeError} If the path leaves the root.
    */
   protected async resolve(file: string): Promise<string> {
      const absolute = path.join(this.root, Okf.normalizeBundlePath(file))
      const realRoot = await fs.realpath(this.root).catch(() => this.root)
      let existing = absolute
      const rest: string[] = []
      for (;;) {
         try {
            existing = await fs.realpath(existing)
            break
         } catch {
            const parent = path.dirname(existing)
            if (parent === existing) {
               break
            }
            rest.unshift(path.basename(existing))
            existing = parent
         }
      }
      const real = path.join(existing, ...rest)
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
         throw new OkfPathEscapeError(file)
      }
      return absolute
   }
}
