/**
 * @quatrain/okf-content - OKF v0.3 document
 * @description Lossless reading and writing of v0.3 concept documents (section 4)
 * @license AGPL-3.0-only
 */

import { isMap, isPair, isScalar, parseDocument, stringify } from 'yaml'
import { OkfDocumentInterface, OkfFormatError, OkfFrontmatterInterface } from '@quatrain/okf'
import { cloneValue, isMapping, sameValue } from '../../common/values'

const BOM = '\ufeff'

/** Order of the keys of the specification in a new document; extensions follow. */
const KEY_ORDER = [
   'type', 'title', 'description', 'resource', 'tags', 'status', 'superseded_by',
   'generated', 'verified', 'stale_after', 'sources', 'usage_window',
   'runtime', 'parameters', 'computation', 'executor', 'attester',
]

/** A frontmatter that cannot be read, with the upstream finding code. */
export class OkfFrontmatterError extends OkfFormatError {
   constructor(public readonly code: 'E002' | 'E007', message: string, public readonly line?: number) {
      super(`${code}: ${message}`)
      this.name = 'OkfFrontmatterError'
   }
}

interface PairRangeInterface {
   start: number
   end: number
}

interface SnapshotInterface {
   text: string
   bom: string
   eol: string
   head: string
   block: string
   tail: string
   body: string
   frontmatter: Record<string, unknown>
   ranges: Map<string, PairRangeInterface>
   /** 1-based line of the first body line. */
   bodyLine: number
}

const snapshots = new WeakMap<OkfDocumentInterface, SnapshotInterface>()

/** 1-based line of the first body line of a parsed document, when known. */
export function bodyLineOf(document: OkfDocumentInterface): number | undefined {
   return snapshots.get(document)?.bodyLine
}

function lineEnd(text: string, from: number): number {
   const index = text.indexOf('\n', from)
   return index < 0 ? text.length : index + 1
}

function lineStart(text: string, at: number): number {
   return text.lastIndexOf('\n', at - 1) + 1
}

/**
 * Splits a document into frontmatter block and body (section 4: the file starts with
 * a line that is exactly `---`, the block ends at the next such line).
 */
function split(text: string) {
   const bom = text.startsWith(BOM) ? BOM : ''
   const content = text.slice(bom.length)
   const firstEnd = lineEnd(content, 0)
   const firstLine = content.slice(0, firstEnd).replace(/\r?\n$/, '')
   if (firstLine !== '---' || firstEnd === content.length && !content.endsWith('\n')) {
      throw new OkfFormatError('The document has no frontmatter')
   }
   const eol = content.slice(firstEnd - 2, firstEnd) === '\r\n' ? '\r\n' : '\n'
   let cursor = firstEnd
   let line = 2
   while (cursor < content.length) {
      const end = lineEnd(content, cursor)
      if (content.slice(cursor, end).replace(/\r?\n$/, '') === '---') {
         return {
            bom,
            eol,
            head: content.slice(0, firstEnd),
            block: content.slice(firstEnd, cursor),
            tail: content.slice(cursor, end),
            body: content.slice(end),
            bodyLine: line + 1,
         }
      }
      cursor = end
      line += 1
   }
   throw new OkfFrontmatterError('E002', 'frontmatter does not parse as a YAML mapping: the closing --- line is missing (section 4)', 1)
}

function readBlock(block: string) {
   const document = parseDocument(block, { version: '1.2', schema: 'core', uniqueKeys: true, prettyErrors: false })
   const duplicate = document.errors.find((error) => error.code === 'DUPLICATE_KEY')
   if (duplicate) {
      const line = block.slice(0, duplicate.pos[0]).split('\n').length + 1
      throw new OkfFrontmatterError('E007', `frontmatter repeats a key; keys must be unique (section 4)`, line)
   }
   if (document.errors.length > 0) {
      throw new OkfFrontmatterError(
         'E002',
         `frontmatter does not parse as a YAML mapping: ${document.errors[0].message.split('\n')[0]} (section 4)`,
         1
      )
   }
   const contents = document.contents
   if (contents !== null && !isMap(contents)) {
      throw new OkfFrontmatterError('E002', 'frontmatter does not parse as a YAML mapping: frontmatter is not a YAML mapping (section 4)', 1)
   }
   const ranges = new Map<string, PairRangeInterface>()
   for (const item of contents?.items ?? []) {
      if (!isPair(item) || !isScalar(item.key) || !item.key.range) {
         continue
      }
      const valueRange = (item.value as any)?.range as [number, number, number] | undefined
      let end = valueRange ? valueRange[1] : item.key.range[1]
      while (end > item.key.range[0] && /\s/.test(block[end - 1])) {
         end -= 1
      }
      ranges.set(String(item.key.value), { start: lineStart(block, item.key.range[0]), end: lineEnd(block, end) })
   }
   const data = document.toJS() ?? {}
   if (!isMapping(data)) {
      throw new OkfFrontmatterError('E002', 'frontmatter does not parse as a YAML mapping (section 4)', 1)
   }
   return { data, ranges }
}

/**
 * Reads a v0.3 concept document (YAML 1.2 core schema: timestamps stay text).
 *
 * @throws {OkfFormatError} Without frontmatter.
 * @throws {OkfFrontmatterError} `E002` when the block is not a YAML mapping, `E007` on a
 *    duplicate key.
 */
export function parseV0_3(text: string): OkfDocumentInterface {
   const parts = split(text)
   const { data, ranges } = readBlock(parts.block)
   const document: OkfDocumentInterface = {
      frontmatter: data as OkfFrontmatterInterface,
      body: parts.body,
   }
   snapshots.set(document, { ...parts, text, frontmatter: cloneValue(data), ranges })
   return document
}

function pairText(key: string, value: unknown, eol: string): string {
   return stringify({ [key]: value }, { lineWidth: 0 }).replace(/\n/g, eol)
}

function present(frontmatter: Record<string, unknown>, key: string): boolean {
   return frontmatter[key] !== undefined && frontmatter[key] !== null
}

/**
 * Writes a v0.3 concept document.
 *
 * A document read with `parseV0_3` keeps its original bytes except for the keys that
 * changed (section 4: no re-serialization of unchanged values): a changed key is
 * rewritten in place, a removed key is deleted, a new key is appended. Keys set to
 * `undefined` or `null` are removed. A document built in code is written with the keys
 * of the specification first.
 */
export function serializeV0_3(document: OkfDocumentInterface): string {
   const frontmatter = document.frontmatter as Record<string, unknown>
   const snapshot = snapshots.get(document)
   if (!snapshot) {
      const keys = [
         ...KEY_ORDER.filter((key) => key in frontmatter),
         ...Object.keys(frontmatter).filter((key) => !KEY_ORDER.includes(key)),
      ]
      const block = keys.filter((key) => present(frontmatter, key)).map((key) => pairText(key, frontmatter[key], '\n')).join('')
      return `---\n${block}---\n${document.body}`
   }
   const { eol } = snapshot
   const edits: { start: number; end: number; text: string }[] = []
   for (const [key, range] of snapshot.ranges) {
      if (!present(frontmatter, key)) {
         edits.push({ ...range, text: '' })
      } else if (!sameValue(frontmatter[key], snapshot.frontmatter[key])) {
         edits.push({ ...range, text: pairText(key, frontmatter[key], eol) })
      }
   }
   let block = snapshot.block
   for (const edit of edits.sort((a, b) => b.start - a.start)) {
      block = block.slice(0, edit.start) + edit.text + block.slice(edit.end)
   }
   const added = Object.keys(frontmatter).filter((key) => !snapshot.ranges.has(key) && present(frontmatter, key))
   if (added.length > 0) {
      if (block !== '' && !block.endsWith('\n')) {
         block += eol
      }
      block += added.map((key) => pairText(key, frontmatter[key], eol)).join('')
   }
   return snapshot.bom + snapshot.head + block + snapshot.tail + document.body
}
