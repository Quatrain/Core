/**
 * @quatrain/okf-content - content hash
 * @description Hash of the Markdown body of a concept (RFC-001 §16)
 * @license AGPL-3.0-only
 */

import { OkfDocumentInterface, OkfProfileInterface } from '@quatrain/okf'
import { OkfFindingInterface } from '../types'
import { sha256Hex } from './sha256'

/** Producer part of the hash key when none is configured. */
export const OKF_DEFAULT_HASH_PRODUCER = 'quatrain'
const PRODUCER_RE = /^[a-z0-9][a-z0-9-]*$/
const VALUE_RE = /^([a-z0-9-]+):([0-9a-f]+)$/

/** Content hash settings, in a profile or an action context. */
export interface OkfContentHashOptionsInterface {
   /** Producer of the extension key `x-<producer>-content-hash` (default `quatrain`). */
   producer?: string
   /** Validation: a missing hash is reported (`X003`) and a mismatch is an error. */
   required?: boolean
}

/** Profile of `okf-content`: the profile of the foundation plus content settings. */
export interface OkfContentProfileInterface extends OkfProfileInterface {
   contentHash?: OkfContentHashOptionsInterface
}

/** Body as it is hashed: every `CRLF` or `CR` becomes `LF`, nothing else changes. */
export function canonicalBody(body: string): string {
   return body.replace(/\r\n?/g, '\n')
}

/** Content hash of a body: `sha256:<lowercase hex>` of its canonical UTF-8 bytes. */
export function contentHash(body: string): string {
   return `sha256:${sha256Hex(new TextEncoder().encode(canonicalBody(body)))}`
}

/**
 * Name of the hash key for a producer.
 *
 * @throws {Error} When the producer is not lowercase letters, digits and dashes.
 */
export function contentHashKey(producer: string = OKF_DEFAULT_HASH_PRODUCER): string {
   if (!PRODUCER_RE.test(producer)) {
      throw new Error(`Invalid content hash producer '${producer}': use lowercase letters, digits and dashes`)
   }
   return `x-${producer}-content-hash`
}

/** Tells whether the stored hash of a document matches its body; `undefined` without hash. */
export function contentHashMatches(document: OkfDocumentInterface, producer?: string): boolean | undefined {
   const value = (document.frontmatter as Record<string, unknown>)[contentHashKey(producer)]
   if (value === undefined || value === null || value === '') {
      return undefined
   }
   return value === contentHash(document.body)
}

/** Writes the hash of the body into the frontmatter of a document. */
export function setContentHash(document: OkfDocumentInterface, producer?: string): void {
   ;(document.frontmatter as Record<string, unknown>)[contentHashKey(producer)] = contentHash(document.body)
}

/**
 * Checks the content hash of a concept (RFC-001 §16).
 *
 * - `X001`: the hash does not match the body (error with `strict` or `required`).
 * - `X002`: the value is malformed or uses an unknown algorithm.
 * - `X003`: no hash, reported only when `required`.
 */
export function checkContentHash(
   document: OkfDocumentInterface,
   options: OkfContentHashOptionsInterface & { strict?: boolean } = {}
): OkfFindingInterface[] {
   const key = contentHashKey(options.producer)
   const value = (document.frontmatter as Record<string, unknown>)[key]
   if (value === undefined || value === null || value === '') {
      return options.required
         ? [{ code: 'X003', level: 'warning', key, line: 1, message: `${key} is missing; the profile requires a content hash` }]
         : []
   }
   const match = typeof value === 'string' ? VALUE_RE.exec(value) : null
   if (!match || match[1] !== 'sha256' || match[2].length !== 64) {
      return [{ code: 'X002', level: 'warning', key, line: 1, message: `${key} must be sha256:<64 lowercase hex digits>; found ${JSON.stringify(value)}` }]
   }
   if (value !== contentHash(document.body)) {
      return [{
         code: 'X001',
         level: options.strict || options.required ? 'error' : 'warning',
         key,
         line: 1,
         message: `${key} does not match the body: the content changed outside the tooling; record the change with touch`,
      }]
   }
   return []
}
