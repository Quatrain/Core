import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'

/**
 * Computes the normalized lowercase hex SHA-256 checksum of migration content.
 * Decodes byte inputs as UTF-8 and normalizes CRLF line endings to LF before hashing.
 *
 * @param content - Migration source text or raw UTF-8 bytes.
 * @returns 64-character lowercase hexadecimal SHA-256 digest.
 */
export function migrationChecksum(content: Uint8Array | string): string {
   const text =
      typeof content === 'string'
         ? content
         : new TextDecoder('utf-8').decode(content)
   const normalized = text.replace(/\r\n/g, '\n')
   return bytesToHex(sha256(utf8ToBytes(normalized)))
}
