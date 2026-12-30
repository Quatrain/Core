/**
 * @quatrain/okf-content - OKF version conversions
 * @description Adjacent conversion steps and chain resolution (RFC-001 §5.3)
 * @license AGPL-3.0-only
 */

import { Okf } from '@quatrain/okf'
import { OkfConversionInterface } from '../types'
import { v0_1ToV0_2 } from './v0_1ToV0_2'
import { v0_2ToV0_3 } from './v0_2ToV0_3'

/** Built-in adjacent conversion steps, in ascending version order. */
export const OKF_CONVERSIONS: readonly OkfConversionInterface[] = Object.freeze([
   v0_1ToV0_2,
   v0_2ToV0_3,
])

/**
 * Returns the ordered adjacent conversion steps from `from` to `to`.
 *
 * @param from - Source OKF version.
 * @param to - Target OKF version.
 * @throws {Error} When `to` is older than `from` or a conversion step is missing.
 */
export function conversionChain(from: string, to: string): OkfConversionInterface[] {
   if (from === to) {
      return []
   }
   if (Okf.compareVersions(to, from) < 0) {
      throw new Error(`Cannot convert OKF bundle from '${from}' to older version '${to}'`)
   }
   const chain: OkfConversionInterface[] = []
   let current = from
   while (current !== to) {
      const step = OKF_CONVERSIONS.find((candidate) => candidate.from === current)
      if (!step || Okf.compareVersions(step.to, current) <= 0 || Okf.compareVersions(step.to, to) > 0) {
         throw new Error(`No OKF conversion path from '${from}' to '${to}' (missing step from '${current}')`)
      }
      chain.push(step)
      current = step.to
   }
   return chain
}

export { v0_1ToV0_2 } from './v0_1ToV0_2'
export { v0_2ToV0_3 } from './v0_2ToV0_3'
