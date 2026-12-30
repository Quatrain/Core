/**
 * @quatrain/okf-content - OkfBundle
 * @description Read model of a bundle, bound to the module of its version
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, OkfDocumentInterface, OkfFormatError, OkfTrustTierType } from '@quatrain/okf'
import { isBlank, isMapping } from '../common/values'
import { OkfBundleViewInterface, OkfContentVersionModuleInterface } from '../types'
import { parseTimestamp } from '../versions/v0_3/rules'

const KNOWN_STATUSES = ['draft', 'stable', 'deprecated']

/** One concept of a bundle. */
export interface OkfConceptInterface {
   /** Bundle path without `.md` (section 2). */
   id: string
   /** Bundle path. */
   path: string
   /** Text the document was read from. */
   text: string
   document: OkfDocumentInterface
   trustTier(): OkfTrustTierType
}

/** Filters of `OkfBundle.concepts`; all given filters must match. */
export interface OkfConceptFilterInterface {
   /** Status absent, `draft` or `stable` (section 5.4). */
   current?: boolean
   /** `stale_after` reached, or not parsable (section 5.5). */
   stale?: boolean
   deprecated?: boolean
   unverified?: boolean
   /** Instant for `stale`; default: now. */
   now?: Date
}

/** Base name of a bundle path. */
export function baseName(path: string): string {
   return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * A bundle opened with the module of its version.
 *
 * Reading only: every change goes through a plan (see `OkfContent`).
 */
export class OkfBundle implements OkfBundleViewInterface {
   constructor(
      readonly fs: BundleFileSystemInterface,
      readonly files: string[],
      readonly version: string,
      readonly declared: boolean,
      readonly module: OkfContentVersionModuleInterface,
      /** Frontmatter of the root index (bundle metadata), `{}` when absent. */
      readonly meta: Record<string, unknown>
   ) {}

   /** Tells whether a bundle path is a concept file under this version. */
   isConceptPath(path: string): boolean {
      return this.module.isConceptFile(baseName(path))
   }

   /**
    * Reads the concept at a path.
    *
    * @returns The concept, or `undefined` when the file is missing, unreadable or not a
    *    concept (no `type`).
    */
   async read(path: string): Promise<OkfConceptInterface | undefined> {
      if (!this.isConceptPath(path) || !(await this.fs.exists(path))) {
         return undefined
      }
      const text = await this.fs.read(path)
      let document: OkfDocumentInterface
      try {
         document = this.module.parse(text)
      } catch (error) {
         if (error instanceof OkfFormatError) {
            return undefined
         }
         throw error
      }
      if (typeof document.frontmatter.type !== 'string' || document.frontmatter.type.trim() === '') {
         return undefined
      }
      const module = this.module
      return {
         id: path.replace(/\.md$/, ''),
         path,
         text,
         document,
         trustTier: () => module.trustTier(document.frontmatter),
      }
   }

   /** Reads a concept by id (`tables/orders`) or path (`tables/orders.md`). */
   async get(id: string): Promise<OkfConceptInterface | undefined> {
      const path = id.endsWith('.md') ? id : `${id}.md`
      return this.files.includes(path) ? this.read(path) : undefined
   }

   /** Concepts of the bundle, in path order. */
   async *concepts(filter: OkfConceptFilterInterface = {}): AsyncIterable<OkfConceptInterface> {
      const now = filter.now ?? new Date()
      for (const path of this.files) {
         const concept = await this.read(path)
         if (!concept) {
            continue
         }
         const meta = concept.document.frontmatter as Record<string, unknown>
         const status = meta.status
         const current = isBlank(status) || (KNOWN_STATUSES.includes(status as string) && status !== 'deprecated')
         if (filter.current !== undefined && filter.current !== current) {
            continue
         }
         if (filter.deprecated !== undefined && filter.deprecated !== (status === 'deprecated')) {
            continue
         }
         if (filter.stale !== undefined) {
            const value = meta.stale_after
            const instant = parseTimestamp(value)
            const stale = !isBlank(value) && (instant === undefined || now.getTime() >= instant.getTime())
            if (filter.stale !== stale) {
               continue
            }
         }
         if (filter.unverified !== undefined && filter.unverified !== (concept.trustTier() === 'unverified')) {
            continue
         }
         yield concept
      }
   }

   /** Resolves a link target or path field value written in a file of the bundle. */
   resolve(fromFile: string, value: string) {
      return this.module.resolvePath(fromFile, value)
   }

   /** Root metadata from a parsed root index, `{}` when absent. */
   static metaOf(document: OkfDocumentInterface | undefined): Record<string, unknown> {
      return document && isMapping(document.frontmatter) ? { ...document.frontmatter } : {}
   }
}
