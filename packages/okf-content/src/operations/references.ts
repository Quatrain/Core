/**
 * @quatrain/okf-content - references of a concept
 * @description Path fields and body links, as section 6 defines them
 * @license AGPL-3.0-only
 */

import { OkfDocumentInterface } from '@quatrain/okf'
import { asList, isMapping } from '../common/values'
import { bundleDirname, resolveBundleValue } from '../common/paths'
import { proseLines } from '../versions/v0_3/validate'

/** Markdown link (not an image), capturing the target. */
export const LINK_RE = /(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/** Values of the path fields of a concept (section 6.2), with their field names. */
export function pathFieldValues(document: OkfDocumentInterface): [string, string][] {
   const meta = document.frontmatter as Record<string, unknown>
   const values: [string, string][] = []
   for (const key of ['resource', 'superseded_by', 'computation']) {
      if (typeof meta[key] === 'string' && meta[key] !== '') {
         values.push([key, meta[key] as string])
      }
   }
   for (const key of ['executor', 'attester']) {
      const value = meta[key]
      if (isMapping(value) && typeof value.resource === 'string') {
         values.push([`${key}.resource`, value.resource])
      }
   }
   asList(meta.sources).forEach((entry, index) => {
      if (isMapping(entry) && typeof entry.resource === 'string' && !/\s/.test(entry.resource)) {
         values.push([`sources[${index}].resource`, entry.resource])
      }
   })
   return values
}

/** Targets of the links in the prose of a body (code is ignored). */
export function bodyLinkTargets(body: string): string[] {
   const targets: string[] = []
   for (const [, line] of proseLines(body)) {
      for (const match of line.matchAll(LINK_RE)) {
         if (!match[1].startsWith('#')) {
            targets.push(match[1])
         }
      }
   }
   return targets
}

/** Bundle paths a concept refers to (links and path fields), external values excluded. */
export function referencedPaths(file: string, document: OkfDocumentInterface): string[] {
   const dir = bundleDirname(file)
   const paths = new Set<string>()
   for (const value of [...pathFieldValues(document).map(([, v]) => v), ...bodyLinkTargets(document.body)]) {
      const resolved = resolveBundleValue(dir, value)
      if (resolved.kind === 'bundle' && resolved.path !== '') {
         paths.add(resolved.path)
      }
   }
   return [...paths]
}

/** Relative path from a bundle directory to a bundle path. */
export function relativePath(fromDir: string, target: string): string {
   const from = fromDir === '' ? [] : fromDir.split('/')
   const to = target.split('/')
   let common = 0
   while (common < from.length && common < to.length - 1 && from[common] === to[common]) {
      common += 1
   }
   const up = from.slice(common).map(() => '..')
   return [...up, ...to.slice(common)].join('/')
}

/**
 * Rewrites a relative value written in a file of `oldDir` so that it still designates
 * the same target from `newDir`. Root-form values, URLs and fragments are kept.
 */
export function rebaseValue(value: string, oldDir: string, newDir: string): string {
   if (value.startsWith('/') || value.startsWith('#') || SCHEME.test(value)) {
      return value
   }
   const suffixAt = value.search(/[#?]/)
   const suffix = suffixAt < 0 ? '' : value.slice(suffixAt)
   const resolved = resolveBundleValue(oldDir, value)
   if (resolved.kind !== 'bundle') {
      return value
   }
   const trailing = /\/$/.test(suffixAt < 0 ? value : value.slice(0, suffixAt)) ? '/' : ''
   return relativePath(newDir, resolved.path).replace(/ /g, '%20') + trailing + suffix
}
