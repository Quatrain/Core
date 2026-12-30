/**
 * @quatrain/okf-content - OKF v0.3 rules
 * @description Timestamps, actors and trust tiers (sections 5 and 7)
 * @license AGPL-3.0-only
 *
 * Rules and finding codes ported from the upstream reference validator
 * (open-knowledge-format, skills/okf-generate/scripts/validate.py @ 527e81a),
 * Copyright the Open Knowledge Format authors, Apache-2.0. See NOTICE.
 */

import { OkfFrontmatterInterface, OkfTrustTierType } from '@quatrain/okf'
import { asList, isBlank, isMapping } from '../../common/values'

export const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const ACTOR_RE = /^([^\s/:]+\/\S+|[A-Za-z][A-Za-z0-9+.-]*:\S+)$/

/**
 * Parses the two RFC 3339 forms of section 5: a date-time with an offset, or a date
 * meaning the start of that day in UTC.
 *
 * @returns The instant, or `undefined` for any other value.
 */
export function parseTimestamp(value: unknown): Date | undefined {
   if (typeof value !== 'string') {
      return undefined
   }
   let instant: number
   if (DATE_RE.test(value)) {
      instant = Date.parse(`${value}T00:00:00Z`)
   } else if (DATETIME_RE.test(value)) {
      instant = Date.parse(value.toUpperCase())
   } else {
      return undefined
   }
   return Number.isNaN(instant) ? undefined : new Date(instant)
}

/** Verification events with both `by` and `at` (section 5.2). */
export function verificationEvents(frontmatter: Pick<OkfFrontmatterInterface, 'verified'>): { by: string; at: string }[] {
   return asList(frontmatter.verified).filter(
      (event): event is { by: string; at: string } =>
         isMapping(event) && !isBlank(event.by) && !isBlank(event.at)
   ) as { by: string; at: string }[]
}

/**
 * Trust tier from the current verification events (section 5.3): an event is current
 * when its `at` is equal to or later than `generated.at`, or when `generated` is absent.
 * Only `human:` actors give the human-reviewed tier (section 7).
 */
export function trustTierV0_3(
   frontmatter: Pick<OkfFrontmatterInterface, 'verified' | 'generated'>
): OkfTrustTierType {
   const generated = isMapping(frontmatter.generated) ? parseTimestamp(frontmatter.generated.at) : undefined
   const current = verificationEvents(frontmatter).filter((event) => {
      const at = parseTimestamp(event.at)
      return at !== undefined && (generated === undefined || at.getTime() >= generated.getTime())
   })
   if (current.length === 0) {
      return 'unverified'
   }
   return current.some((event) => String(event.by).startsWith('human:')) ? 'human-reviewed' : 'machine-confirmed'
}
