/**
 * @quatrain/okf-content - SHA-256
 * @description SHA-256 through the audited, dependency-free `@noble/hashes`, which runs
 *    the same in Node, browsers and desktop shells
 * @license AGPL-3.0-only
 */

import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'

/** SHA-256 digest of bytes, as lowercase hexadecimal. */
export function sha256Hex(data: Uint8Array): string {
   return bytesToHex(sha256(data))
}
