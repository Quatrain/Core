/**
 * @quatrain/okf-content - path resolution helpers
 * @license AGPL-3.0-only
 */

import { Okf, OkfPathEscapeError } from '@quatrain/okf'
import { OkfResolvedPathType } from '../types'

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/**
 * Resolves a value against a base directory of the bundle.
 *
 * A value with a URI scheme, or one leaving the bundle root, is external. The fragment
 * and query are dropped and percent-encoding is decoded.
 *
 * @param baseDir - Bundle directory the value is relative to (`''` for the root).
 * @param value - Link target or path field value.
 */
export function resolveBundleValue(baseDir: string, value: string): OkfResolvedPathType {
   if (SCHEME.test(value)) {
      return { kind: 'external' }
   }
   let target = value.replace(/[#?].*$/, '')
   try {
      target = decodeURI(target)
   } catch {
      // keep the raw value when it is not valid percent-encoding
   }
   const joined = target.startsWith('/') ? target : `${baseDir}/${target}`
   try {
      return { kind: 'bundle', path: Okf.normalizeBundlePath(joined) }
   } catch (error) {
      if (error instanceof OkfPathEscapeError) {
         return { kind: 'external' }
      }
      throw error
   }
}

/** Bundle directory of a bundle file path (`''` at the root). */
export function bundleDirname(file: string): string {
   const normalized = Okf.normalizeBundlePath(file)
   const slash = normalized.lastIndexOf('/')
   return slash < 0 ? '' : normalized.slice(0, slash)
}
