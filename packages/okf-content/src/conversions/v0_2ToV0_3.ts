/**
 * @quatrain/okf-content - OKF v0.2 to v0.3 conversion
 * @description Rewrites paths, checks verifications, cleans reserved files and root metadata
 * @license AGPL-3.0-only
 */

import { OkfDocumentInterface, OkfFormatError } from '@quatrain/okf'
import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml'
import { baseName } from '../bundle/OkfBundle'
import { bundleDirname, resolveBundleValue } from '../common/paths'
import { isBlank } from '../common/values'
import { pathFieldValues } from '../operations/references'
import {
   OkfActionContextInterface,
   OkfConversionInterface,
   OkfConvertOptionsInterface,
   OkfFindingInterface,
} from '../types'
import { okfV0_3 } from '../versions/v0_3'
import { bodyLineOf } from '../versions/v0_3/document'
import { trustTierV0_3, verificationEvents } from '../versions/v0_3/rules'

const FRONTMATTER_START_RE = /^\ufeff?---[ \t]*\r?\n/
const FRONTMATTER_END_RE = /^---[ \t]*\r?$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const LINK_PARTS_RE = /(!?\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))/g
const REF_DEF_RE =
   /^(\ufeff? {0,3}\[(?!\^)[^\]]+\]:\s*<?)([^>\s]+)(>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\r?)$/
const BULLET_RE = /^(\s*[*-]\s+)\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)(.*)$/
const UNSAFE_TRAILING_RE = /[[\]()`]/
const YAML_PARSE_OPTIONS = {
   version: '1.2' as const,
   schema: 'core' as const,
   uniqueKeys: true,
   prettyErrors: false,
}
const MALFORMED_FRONTMATTER_MESSAGE =
   'frontmatter cannot be parsed: file left unchanged, fix it and convert again'
const UNSAFE_PARENT_ENTRY_MESSAGE =
   'the parent index entry has content the converter would overwrite; move the title and description by hand'
const REFUSED_PARENT_INDEX_MESSAGE =
   'the parent index was left unchanged; move the title and description by hand'
const DUPLICATE_PARENT_ENTRY_MESSAGE =
   'several parent index entries point to this directory; merge them by hand'

type ParentIndexUpdateResultType = 'ok' | 'refused' | 'unsafe' | 'duplicate'
type SingleLineScalarStyleType = 'PLAIN' | 'QUOTE_SINGLE' | 'QUOTE_DOUBLE'
type LocateScalarResultType =
   | { ok: true; scalar: LocatedScalarInterface }
   | { ok: false; reason: string }

type PathRewriteResultType =
   | { status: 'ok'; value: string; changed: boolean }
   | { status: 'unresolved'; value: string }
   | { status: 'escapes'; value: string }
   | { status: 'ambiguous'; value: string; dirPath: string; rootPath: string }

interface FrontmatterPartsInterface {
   bom: string
   eol: string
   openLine: string
   blockStart: number
   block: string
   closeStart: number
   closeLine: string
   bodyStart: number
   body: string
}

interface LocatedScalarInterface {
   start: number
   end: number
   style: SingleLineScalarStyleType
}

function unupdatableMessage(key: string, file: string, reason: string): string {
   return `${key} in ${file} cannot be updated in place (${reason}); update it by hand and convert again`
}

function addDirectoryPrefixes(dirs: Set<string>, filePath: string): void {
   let slash = filePath.lastIndexOf('/')
   while (slash > 0) {
      const dir = filePath.slice(0, slash)
      if (dirs.has(dir)) {
         break
      }
      dirs.add(dir)
      slash = dir.lastIndexOf('/')
   }
}

function buildDirectorySet(files: Map<string, string>): Set<string> {
   const dirs = new Set<string>()
   for (const file of files.keys()) {
      addDirectoryPrefixes(dirs, file)
   }
   return dirs
}

function existsInBundle(files: Map<string, string>, dirs: Set<string>, path: string): boolean {
   return path === '' || files.has(path) || dirs.has(path)
}

function collectMalformedFrontmatter(
   files: Map<string, string>,
   findings: OkfFindingInterface[]
): Set<string> {
   const malformed = new Set<string>()
   for (const file of [...files.keys()].sort()) {
      if (!file.endsWith('.md')) {
         continue
      }
      const text = files.get(file)!
      if (!FRONTMATTER_START_RE.test(text)) {
         continue
      }
      try {
         okfV0_3.parse(text)
      } catch (error) {
         if (error instanceof OkfFormatError) {
            malformed.add(file)
            findings.push({
               code: 'C006',
               level: 'error',
               file,
               message: MALFORMED_FRONTMATTER_MESSAGE,
            })
            continue
         }
         throw error
      }
   }
   return malformed
}

function lineEnd(text: string, from: number): number {
   const index = text.indexOf('\n', from)
   return index < 0 ? text.length : index + 1
}

function splitExactFrontmatter(text: string): FrontmatterPartsInterface | undefined {
   const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
   const content = text.slice(bom.length)
   const firstEnd = lineEnd(content, 0)
   const firstLine = content.slice(0, firstEnd).replace(/\r?\n$/, '')
   if (firstLine !== '---' || (firstEnd === content.length && !content.endsWith('\n'))) {
      return undefined
   }
   const eol = content.slice(firstEnd - 2, firstEnd) === '\r\n' ? '\r\n' : '\n'
   let cursor = firstEnd
   while (cursor < content.length) {
      const end = lineEnd(content, cursor)
      if (content.slice(cursor, end).replace(/\r?\n$/, '') === '---') {
         return {
            bom,
            eol,
            openLine: content.slice(0, firstEnd),
            blockStart: bom.length + firstEnd,
            block: content.slice(firstEnd, cursor),
            closeStart: bom.length + cursor,
            closeLine: content.slice(cursor, end),
            bodyStart: bom.length + end,
            body: content.slice(end),
         }
      }
      cursor = end
   }
   return undefined
}

function splitFrontmatter(text: string): [string, string] {
   if (!FRONTMATTER_START_RE.test(text)) {
      return ['', text]
   }
   const lines = text.split('\n')
   for (let index = 1; index < lines.length; index += 1) {
      if (FRONTMATTER_END_RE.test(lines[index])) {
         const head =
            index + 1 < lines.length ? lines.slice(0, index + 1).join('\n') + '\n' : text
         return [head, text.slice(head.length)]
      }
   }
   return ['', text]
}

function escapeLabel(text: string): string {
   return text.replace(/([\\\[\]])/g, '\\$1').replace(/\s+/g, ' ').trim()
}

function encodePath(path: string): string {
   return path
      .replace(/%/g, '%25')
      .replace(/ /g, '%20')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/#/g, '%23')
      .replace(/\?/g, '%3F')
}

function readsBackAsPlainString(value: string): boolean {
   if (
      value === '' ||
      /[\r\n\u0085\u2028\u2029\x00-\x1f\x7f]/.test(value) ||
      value.trim() !== value
   ) {
      return false
   }
   const doc = parseDocument(`k: ${value}\n`, YAML_PARSE_OPTIONS)
   if (doc.errors.length > 0 || !isMap(doc.contents)) {
      return false
   }
   const data = doc.toJS() as Record<string, unknown>
   return typeof data?.k === 'string' && data.k === value
}

/**
 * Formats a string scalar for insertion or replacement in YAML frontmatter.
 *
 * Uses `JSON.stringify` except when replacing a plain scalar whose new text reads back
 * as the same string, or a single-quoted scalar when the value contains no single quote.
 *
 * @param value - Intended string value.
 * @param originalStyle - Style of the scalar being replaced, or `undefined` when inserting.
 * @returns Serialised YAML scalar text.
 */
function formatScalarValue(value: string, originalStyle?: SingleLineScalarStyleType): string {
   if (originalStyle === 'PLAIN' && readsBackAsPlainString(value)) {
      return value
   }
   if (
      originalStyle === 'QUOTE_SINGLE' &&
      !value.includes("'") &&
      !/[\r\n\u0085\u2028\u2029]/.test(value)
   ) {
      return `'${value}'`
   }
   return JSON.stringify(value)
}

function columnAt(block: string, offset: number): number {
   if (offset <= 0) {
      return 0
   }
   const prevNewline = block.lastIndexOf('\n', offset - 1)
   return prevNewline < 0 ? offset : offset - (prevNewline + 1)
}

function isRootMapIndented(block: string, rootMap: { items: unknown[] }): boolean {
   for (const item of rootMap.items) {
      if (isPair(item) && item.key && typeof item.key === 'object' && 'range' in item.key) {
         const range = (item.key as { range?: readonly number[] | null }).range
         if (range && columnAt(block, range[0]) !== 0) {
            return true
         }
      }
   }
   return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
   return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
}

function deepEqual(a: unknown, b: unknown): boolean {
   if (Object.is(a, b)) {
      return true
   }
   if (a instanceof Date && b instanceof Date) {
      return Object.is(a.getTime(), b.getTime())
   }
   if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
         return false
      }
      for (let i = 0; i < a.length; i += 1) {
         if (!deepEqual(a[i], b[i])) {
            return false
         }
      }
      return true
   }
   if (isPlainObject(a) && isPlainObject(b)) {
      const aKeys = Object.keys(a)
      const bKeys = Object.keys(b)
      if (aKeys.length !== bKeys.length) {
         return false
      }
      for (const key of aKeys) {
         if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key])) {
            return false
         }
      }
      return true
   }
   return false
}

function parseBlockMappingData(
   block: string,
   allowEmpty: boolean
): Record<string, unknown> | undefined {
   const doc = parseDocument(block, YAML_PARSE_OPTIONS)
   if (doc.errors.length > 0) {
      return undefined
   }
   if (doc.contents === null) {
      return allowEmpty ? {} : undefined
   }
   if (!isMap(doc.contents)) {
      return undefined
   }
   const data = doc.toJS()
   return isPlainObject(data) ? data : undefined
}

/**
 * Reparses the edited frontmatter after a top-level splice and verifies that every other key
 * kept its original value while the edited key equals the intended string.
 *
 * @internal
 * @param originalBlock - Raw YAML block before splicing.
 * @param editedBlock - Raw YAML block after splicing.
 * @param key - Top-level key edited or inserted.
 * @param expectedValue - Intended string value for `key`.
 * @returns `true` when the edited block reparses cleanly with exact preservation.
 */
export function verifyTopLevelSplice(
   originalBlock: string,
   editedBlock: string,
   key: string,
   expectedValue: string
): boolean {
   const origData = parseBlockMappingData(originalBlock, true)
   const nextData = parseBlockMappingData(editedBlock, false)
   if (!origData || !nextData) {
      return false
   }
   if (typeof nextData[key] !== 'string' || nextData[key] !== expectedValue) {
      return false
   }
   for (const k of Object.keys(origData)) {
      if (k === key) {
         continue
      }
      if (!Object.prototype.hasOwnProperty.call(nextData, k) || !deepEqual(origData[k], nextData[k])) {
         return false
      }
   }
   for (const k of Object.keys(nextData)) {
      if (k !== key && !Object.prototype.hasOwnProperty.call(origData, k)) {
         return false
      }
   }
   return true
}

function verifyNestedMapResource(
   origObj: unknown,
   nextObj: unknown,
   expectedValue: string
): boolean {
   if (!isPlainObject(origObj) || !isPlainObject(nextObj)) {
      return false
   }
   if (typeof nextObj.resource !== 'string' || nextObj.resource !== expectedValue) {
      return false
   }
   for (const k of Object.keys(origObj)) {
      if (k === 'resource') {
         continue
      }
      if (!Object.prototype.hasOwnProperty.call(nextObj, k) || !deepEqual(origObj[k], nextObj[k])) {
         return false
      }
   }
   for (const k of Object.keys(nextObj)) {
      if (k !== 'resource' && !Object.prototype.hasOwnProperty.call(origObj, k)) {
         return false
      }
   }
   return true
}

/**
 * Reparses the edited frontmatter after a path-field splice and verifies that every other key
 * kept its original value while the edited path field equals the intended string.
 *
 * @internal
 * @param originalBlock - Raw YAML block before splicing.
 * @param editedBlock - Raw YAML block after splicing.
 * @param field - Path field name (`resource`, `executor.resource`, `sources[0].resource`, etc.).
 * @param expectedValue - Intended string value for `field`.
 * @returns `true` when the edited block reparses cleanly with exact preservation.
 */
export function verifyPathFieldSplice(
   originalBlock: string,
   editedBlock: string,
   field: string,
   expectedValue: string
): boolean {
   if (field === 'resource' || field === 'superseded_by' || field === 'computation') {
      return verifyTopLevelSplice(originalBlock, editedBlock, field, expectedValue)
   }
   const origData = parseBlockMappingData(originalBlock, false)
   const nextData = parseBlockMappingData(editedBlock, false)
   if (!origData || !nextData) {
      return false
   }

   const topKey =
      field === 'executor.resource' || field === 'attester.resource'
         ? field.slice(0, field.indexOf('.'))
         : 'sources'

   for (const k of Object.keys(origData)) {
      if (k === topKey) {
         continue
      }
      if (!Object.prototype.hasOwnProperty.call(nextData, k) || !deepEqual(origData[k], nextData[k])) {
         return false
      }
   }
   for (const k of Object.keys(nextData)) {
      if (k !== topKey && !Object.prototype.hasOwnProperty.call(origData, k)) {
         return false
      }
   }

   if (field === 'executor.resource' || field === 'attester.resource') {
      return verifyNestedMapResource(origData[topKey], nextData[topKey], expectedValue)
   }

   const sourceMatch = /^sources\[(\d+)\]\.resource$/.exec(field)
   if (!sourceMatch) {
      return false
   }
   const index = Number.parseInt(sourceMatch[1], 10)
   if (Array.isArray(origData.sources)) {
      if (!Array.isArray(nextData.sources) || nextData.sources.length !== origData.sources.length) {
         return false
      }
      for (let i = 0; i < origData.sources.length; i += 1) {
         if (i === index) {
            if (!verifyNestedMapResource(origData.sources[i], nextData.sources[i], expectedValue)) {
               return false
            }
         } else if (!deepEqual(origData.sources[i], nextData.sources[i])) {
            return false
         }
      }
      return true
   }
   if (index === 0) {
      return verifyNestedMapResource(origData.sources, nextData.sources, expectedValue)
   }
   return false
}

function findMapPair(map: { items: unknown[] }, keyName: string): { key: unknown; value: unknown } | undefined {
   for (const item of map.items) {
      if (isPair(item) && isScalar(item.key) && String(item.key.value) === keyName) {
         return item
      }
   }
   return undefined
}

function hasAnchor(node: unknown): boolean {
   return (
      typeof node === 'object' &&
      node !== null &&
      'anchor' in node &&
      typeof (node as { anchor?: unknown }).anchor === 'string' &&
      (node as { anchor: string }).anchor !== ''
   )
}

function locateSingleLineScalar(block: string, node: unknown): LocateScalarResultType {
   if (node === null || node === undefined) {
      return { ok: false, reason: 'empty scalar' }
   }
   if (isAlias(node)) {
      return { ok: false, reason: 'anchor or alias' }
   }
   if (!isScalar(node) || !node.range) {
      return { ok: false, reason: 'not a single-line scalar' }
   }
   if (hasAnchor(node)) {
      return { ok: false, reason: 'anchor or alias' }
   }
   if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') {
      return { ok: false, reason: 'multi-line or block scalar' }
   }
   if (node.type !== 'PLAIN' && node.type !== 'QUOTE_SINGLE' && node.type !== 'QUOTE_DOUBLE') {
      return { ok: false, reason: 'multi-line or block scalar' }
   }
   const start = node.range[0]
   let end = node.range[1]
   const raw = block.slice(start, end)
   if (/[\r\n]/.test(raw)) {
      return { ok: false, reason: 'multi-line or block scalar' }
   }
   if (node.type === 'QUOTE_DOUBLE' && (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"'))) {
      return { ok: false, reason: 'multi-line or block scalar' }
   }
   if (node.type === 'QUOTE_SINGLE' && (raw.length < 2 || !raw.startsWith("'") || !raw.endsWith("'"))) {
      return { ok: false, reason: 'multi-line or block scalar' }
   }
   if (node.type === 'PLAIN') {
      while (end > start && (block[end - 1] === ' ' || block[end - 1] === '\t')) {
         end -= 1
      }
      if (end <= start) {
         return { ok: false, reason: 'empty scalar' }
      }
   }
   return { ok: true, scalar: { start, end, style: node.type } }
}

/**
 * Locates the exact single-line YAML scalar span for a concept path field inside a block mapping.
 * Returns `undefined` for flow mappings, indented root mappings, anchors/aliases, empty scalars,
 * multi-line scalars, or any structure that cannot be spliced unambiguously in place.
 *
 * @param block - Raw YAML frontmatter block between fences.
 * @param field - Dotted/indexed path field name (e.g. `resource`, `sources[0].resource`).
 * @param expectedValue - Parsed string value expected at that field.
 * @returns Located scalar span and quoting style, or `undefined`.
 */
function locatePathFieldScalar(
   block: string,
   field: string,
   expectedValue: string
): LocatedScalarInterface | undefined {
   const parsed = parseDocument(block, YAML_PARSE_OPTIONS)
   if (
      parsed.errors.length > 0 ||
      !isMap(parsed.contents) ||
      parsed.contents.flow ||
      isRootMapIndented(block, parsed.contents)
   ) {
      return undefined
   }
   const rootMap = parsed.contents
   let targetNode: unknown

   if (field === 'resource' || field === 'superseded_by' || field === 'computation') {
      targetNode = findMapPair(rootMap, field)?.value
   } else if (field === 'executor.resource' || field === 'attester.resource') {
      const parentKey = field.slice(0, field.indexOf('.'))
      const parentVal = findMapPair(rootMap, parentKey)?.value
      if (isAlias(parentVal) || hasAnchor(parentVal) || !isMap(parentVal) || parentVal.flow) {
         return undefined
      }
      targetNode = findMapPair(parentVal, 'resource')?.value
   } else {
      const sourceMatch = /^sources\[(\d+)\]\.resource$/.exec(field)
      if (!sourceMatch) {
         return undefined
      }
      const index = Number.parseInt(sourceMatch[1], 10)
      const sourcesVal = findMapPair(rootMap, 'sources')?.value
      if (isAlias(sourcesVal) || hasAnchor(sourcesVal)) {
         return undefined
      }
      if (isSeq(sourcesVal)) {
         if (sourcesVal.flow) {
            return undefined
         }
         const entry = sourcesVal.items[index]
         if (isAlias(entry) || hasAnchor(entry) || !isMap(entry) || entry.flow) {
            return undefined
         }
         targetNode = findMapPair(entry, 'resource')?.value
      } else if (index === 0 && isMap(sourcesVal)) {
         if (sourcesVal.flow) {
            return undefined
         }
         targetNode = findMapPair(sourcesVal, 'resource')?.value
      } else {
         return undefined
      }
   }

   if (!isScalar(targetNode) || targetNode.value !== expectedValue) {
      return undefined
   }
   const located = locateSingleLineScalar(block, targetNode)
   return located.ok ? located.scalar : undefined
}

function rewritePathValue(
   files: Map<string, string>,
   dirs: Set<string>,
   dir: string,
   value: string
): PathRewriteResultType {
   if (value.startsWith('#') || SCHEME_RE.test(value)) {
      return { status: 'ok', value, changed: false }
   }
   if (value.startsWith('/')) {
      if (resolveBundleValue(dir, value).kind === 'external') {
         return { status: 'escapes', value }
      }
      return { status: 'ok', value, changed: false }
   }
   const fromDir = resolveBundleValue(dir, value)
   if (fromDir.kind === 'external') {
      return { status: 'escapes', value }
   }
   if (existsInBundle(files, dirs, fromDir.path)) {
      const fromRoot = resolveBundleValue('', value)
      if (
         fromRoot.kind === 'bundle' &&
         fromRoot.path !== fromDir.path &&
         existsInBundle(files, dirs, fromRoot.path)
      ) {
         return {
            status: 'ambiguous',
            value,
            dirPath: fromDir.path,
            rootPath: fromRoot.path,
         }
      }
      return { status: 'ok', value, changed: false }
   }
   const fromRoot = resolveBundleValue('', value)
   if (fromRoot.kind === 'bundle' && existsInBundle(files, dirs, fromRoot.path)) {
      const suffixAt = value.search(/[#?]/)
      const suffix = suffixAt < 0 ? '' : value.slice(suffixAt)
      const pathPart = suffixAt < 0 ? value : value.slice(0, suffixAt)
      const trailing = pathPart.endsWith('/') && fromRoot.path !== '' ? '/' : ''
      const rewritten = `/${encodePath(fromRoot.path)}${trailing}${suffix}`
      return { status: 'ok', value: rewritten, changed: rewritten !== value }
   }
   return { status: 'unresolved', value }
}

/**
 * Yields 0-based line offsets of prose lines outside CommonMark fenced and indented code blocks.
 *
 * @param body - Markdown body text.
 * @returns Generator of 0-based line offsets.
 */
function* proseLineOffsets(body: string): Generator<number> {
   let fenceChar: string | undefined
   let fenceLen = 0
   const lines = body.split('\n')
   for (let offset = 0; offset < lines.length; offset += 1) {
      const raw =
         offset === 0 && lines[offset].startsWith('\ufeff') ? lines[offset].slice(1) : lines[offset]
      const line = raw.replace(/\r$/, '')
      if (fenceChar !== undefined) {
         const trimmed = line.replace(/^ {0,3}/, '')
         let count = 0
         while (count < trimmed.length && trimmed[count] === fenceChar) {
            count += 1
         }
         if (count >= fenceLen && /^[ \t]*$/.test(trimmed.slice(count))) {
            fenceChar = undefined
            fenceLen = 0
         }
         continue
      }
      const match = FENCE_OPEN_RE.exec(line)
      if (match) {
         const marker = match[1]
         const rest = match[2]
         if (marker[0] === '~' || !rest.includes('`')) {
            fenceChar = marker[0]
            fenceLen = marker.length
            continue
         }
      }
      if (line.startsWith('    ') || line.startsWith('\t')) {
         continue
      }
      yield offset
   }
}

/**
 * Splits a prose line into alternating literal prose and CommonMark inline code spans.
 * An opening run of N backticks closes at the next run of exactly N backticks; shorter or
 * longer runs inside do not close it, and an unclosed run stays literal prose.
 *
 * @param line - Single line of markdown prose.
 * @returns Ordered segments tagged as code or prose.
 */
function splitInlineCode(line: string): { text: string; code: boolean }[] {
   const segments: { text: string; code: boolean }[] = []
   let proseStart = 0
   let cursor = 0

   while (cursor < line.length) {
      if (line[cursor] !== '`') {
         cursor += 1
         continue
      }
      const runStart = cursor
      while (cursor < line.length && line[cursor] === '`') {
         cursor += 1
      }
      const runLen = cursor - runStart

      let search = cursor
      let closeEnd = -1
      while (search < line.length) {
         if (line[search] !== '`') {
            search += 1
            continue
         }
         const closeStart = search
         while (search < line.length && line[search] === '`') {
            search += 1
         }
         if (search - closeStart === runLen) {
            closeEnd = search
            break
         }
      }

      if (closeEnd !== -1) {
         if (runStart > proseStart) {
            segments.push({ text: line.slice(proseStart, runStart), code: false })
         }
         segments.push({ text: line.slice(runStart, closeEnd), code: true })
         cursor = closeEnd
         proseStart = closeEnd
      }
   }

   if (proseStart < line.length) {
      segments.push({ text: line.slice(proseStart), code: false })
   }
   return segments
}

function rewriteLineLinks(line: string, rewrite: (target: string) => string): string {
   return splitInlineCode(line)
      .map((segment) =>
         segment.code
            ? segment.text
            : segment.text.replace(
                 LINK_PARTS_RE,
                 (_full, prefix: string, target: string, suffix: string) => {
                    return `${prefix}${rewrite(target)}${suffix}`
                 }
              )
      )
      .join('')
}

function rewriteBodyLinks(
   body: string,
   bodyLine: number,
   file: string,
   dir: string,
   files: Map<string, string>,
   dirs: Set<string>,
   findings: OkfFindingInterface[]
): { body: string; changed: boolean } {
   const lines = body.split('\n')
   let changed = false
   const applyTarget = (target: string, line: number): string => {
      const resolution = rewritePathValue(files, dirs, dir, target)
      if (resolution.status === 'escapes') {
         findings.push({
            code: 'C007',
            level: 'warning',
            file,
            line,
            message: `link target '${target}' escapes the bundle`,
         })
         return target
      }
      if (resolution.status === 'unresolved') {
         findings.push({
            code: 'C001',
            level: 'warning',
            file,
            line,
            message: `link target '${target}' resolves neither from '${dir || '.'}' nor from the bundle root`,
         })
         return target
      }
      if (resolution.status === 'ambiguous') {
         findings.push({
            code: 'C012',
            level: 'warning',
            file,
            line,
            message: `${target} is ambiguous: it points to ${resolution.dirPath} under v0.3 and to ${resolution.rootPath} under v0.2; choose one by hand`,
         })
         return target
      }
      return resolution.value
   }
   for (const offset of proseLineOffsets(body)) {
      const original = lines[offset]
      const line = bodyLine + offset
      const refMatch = REF_DEF_RE.exec(original)
      const updated = refMatch
         ? `${refMatch[1]}${applyTarget(refMatch[2], line)}${refMatch[3]}`
         : rewriteLineLinks(original, (target) => applyTarget(target, line))
      if (updated !== original) {
         lines[offset] = updated
         changed = true
      }
   }
   return { body: changed ? lines.join('\n') : body, changed }
}

function rewritePaths(
   files: Map<string, string>,
   dirs: Set<string>,
   refused: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (!file.endsWith('.md') || refused.has(file)) {
         continue
      }
      const text = files.get(file)!
      const dir = bundleDirname(file)

      if (okfV0_3.isConceptFile(baseName(file))) {
         let document: OkfDocumentInterface | undefined
         try {
            document = okfV0_3.parse(text)
         } catch (error) {
            if (!(error instanceof OkfFormatError)) {
               throw error
            }
         }
         if (document) {
            const parts = splitExactFrontmatter(text)
            let currentBlock = parts ? parts.block : ''
            let frontmatterChanged = false
            let unrewritableField = false

            for (const [field, value] of pathFieldValues(document)) {
               const resolution = rewritePathValue(files, dirs, dir, value)
               if (resolution.status === 'escapes') {
                  findings.push({
                     code: 'C007',
                     level: 'warning',
                     file,
                     key: field,
                     message: `${field} '${value}' escapes the bundle`,
                  })
               } else if (resolution.status === 'unresolved') {
                  findings.push({
                     code: 'C001',
                     level: 'warning',
                     file,
                     key: field,
                     message: `${field} '${value}' resolves neither from '${dir || '.'}' nor from the bundle root`,
                  })
               } else if (resolution.status === 'ambiguous') {
                  findings.push({
                     code: 'C012',
                     level: 'warning',
                     file,
                     key: field,
                     message: `${value} is ambiguous: it points to ${resolution.dirPath} under v0.3 and to ${resolution.rootPath} under v0.2; choose one by hand`,
                  })
               } else if (resolution.changed) {
                  const located = parts
                     ? locatePathFieldScalar(currentBlock, field, value)
                     : undefined
                  if (!located) {
                     findings.push({
                        code: 'C013',
                        level: 'warning',
                        file,
                        key: field,
                        message: `path field ${field} could not be rewritten in place; fix it by hand`,
                     })
                     unrewritableField = true
                  } else {
                     const replacement = formatScalarValue(resolution.value, located.style)
                     const nextBlock =
                        currentBlock.slice(0, located.start) +
                        replacement +
                        currentBlock.slice(located.end)
                     if (!verifyPathFieldSplice(currentBlock, nextBlock, field, resolution.value)) {
                        findings.push({
                           code: 'C013',
                           level: 'warning',
                           file,
                           key: field,
                           message: `path field ${field} could not be rewritten in place; fix it by hand`,
                        })
                        unrewritableField = true
                     } else {
                        currentBlock = nextBlock
                        frontmatterChanged = true
                     }
                  }
               }
            }

            if (unrewritableField) {
               continue
            }

            const bodyLine = bodyLineOf(document) ?? 1
            const bodyResult = rewriteBodyLinks(document.body, bodyLine, file, dir, files, dirs, findings)
            if (frontmatterChanged || bodyResult.changed) {
               if (parts) {
                  files.set(
                     file,
                     parts.bom + parts.openLine + currentBlock + parts.closeLine + bodyResult.body
                  )
               } else {
                  const head = text.slice(0, text.length - document.body.length)
                  files.set(file, head + bodyResult.body)
               }
            }
            continue
         }
      }

      const [head, body] = splitFrontmatter(text)
      const headLines = head === '' ? 0 : head.split('\n').length - 1
      const bodyResult = rewriteBodyLinks(body, headLines + 1, file, dir, files, dirs, findings)
      if (bodyResult.changed) {
         files.set(file, head + bodyResult.body)
      }
   }
}

function checkVerifications(
   files: Map<string, string>,
   refused: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (!okfV0_3.isConceptFile(baseName(file)) || refused.has(file)) {
         continue
      }
      let document: OkfDocumentInterface
      try {
         document = okfV0_3.parse(files.get(file)!)
      } catch (error) {
         if (error instanceof OkfFormatError) {
            continue
         }
         throw error
      }
      const type = document.frontmatter.type
      if (typeof type !== 'string' || type.trim() === '') {
         continue
      }
      if (
         verificationEvents(document.frontmatter).length > 0 &&
         trustTierV0_3(document.frontmatter) === 'unverified'
      ) {
         findings.push({
            code: 'I204',
            level: 'info',
            file,
            key: 'verified',
            message: 'no verification is current under v0.3 rules: re-verify by hand (section 5.3)',
         })
      }
   }
}

function normalizeInlineText(text: string): string {
   return text.replace(/\s+/g, ' ').trim()
}

function isSafeParentBullet(
   existingLabel: string,
   trailing: string,
   dirName: string,
   title: string | undefined,
   description: string | undefined
): boolean {
   const label = normalizeInlineText(existingLabel.replace(/\\([\\[\]])/g, '$1'))
   const normalizedTitle = title !== undefined ? normalizeInlineText(title) : undefined
   const labelOk =
      label === dirName ||
      label === `${dirName}/` ||
      (normalizedTitle !== undefined && label === normalizedTitle)
   if (!labelOk) {
      return false
   }
   if (trailing.trim() === '') {
      return true
   }
   if (description === undefined || !trailing.startsWith(' - ')) {
      return false
   }
   const text = trailing.slice(3)
   if (UNSAFE_TRAILING_RE.test(text)) {
      return false
   }
   return normalizeInlineText(text) === normalizeInlineText(description)
}

function updateParentIndexEntry(
   files: Map<string, string>,
   dirs: Set<string>,
   refused: Set<string>,
   subIndexFile: string,
   title: string | undefined,
   description: string | undefined
): ParentIndexUpdateResultType {
   const dir = bundleDirname(subIndexFile)
   const parentDir = bundleDirname(dir)
   const dirName = baseName(dir)
   const parentIndex = parentDir === '' ? 'index.md' : `${parentDir}/index.md`
   if (refused.has(parentIndex)) {
      return 'refused'
   }
   const descSuffix = description ? ` - ${normalizeInlineText(description)}` : ''
   const newBullet = `* [${escapeLabel(title ?? dirName)}](${encodePath(dirName)}/)${descSuffix}`

   if (!files.has(parentIndex)) {
      files.set(parentIndex, `# Contents\n\n${newBullet}\n`)
      addDirectoryPrefixes(dirs, parentIndex)
      return 'ok'
   }

   const parentText = files.get(parentIndex)!
   const parentEol = parentText.includes('\r\n') ? '\r\n' : '\n'
   const [parentHead, parentBody] = splitFrontmatter(parentText)
   const lines = parentBody.split('\n')
   const matches: {
      index: number
      prefix: string
      existingLabel: string
      href: string
      trailing: string
      cr: string
   }[] = []

   for (const index of proseLineOffsets(parentBody)) {
      const rawLine = lines[index]
      const cr = rawLine.endsWith('\r') ? '\r' : ''
      const line = cr ? rawLine.slice(0, -1) : rawLine
      const match = BULLET_RE.exec(line)
      if (!match) {
         continue
      }
      const [, prefix, existingLabel, href, trailing] = match
      const resolved = resolveBundleValue(parentDir, href)
      if (resolved.kind === 'bundle' && (resolved.path === dir || resolved.path === subIndexFile)) {
         matches.push({ index, prefix, existingLabel, href, trailing, cr })
      }
   }

   if (matches.length > 1) {
      return 'duplicate'
   }

   let updated = false
   if (matches.length === 1) {
      const { index, prefix, existingLabel, href, trailing, cr } = matches[0]
      if (!isSafeParentBullet(existingLabel, trailing, dirName, title, description)) {
         return 'unsafe'
      }
      const label = title ? escapeLabel(title) : existingLabel
      const afterLink = description ? descSuffix : trailing
      lines[index] = `${prefix}[${label}](${href})${afterLink}${cr}`
      updated = true
   }

   let nextBody = lines.join('\n')
   if (!updated) {
      if (nextBody === '') {
         const sep = parentHead !== '' && !parentHead.endsWith('\n') ? parentEol : ''
         nextBody = `${sep}${newBullet}${parentEol}`
      } else if (nextBody.endsWith('\n')) {
         nextBody = `${nextBody}${newBullet}${parentEol}`
      } else {
         nextBody = `${nextBody}${parentEol}${newBullet}${parentEol}`
      }
   }
   files.set(parentIndex, parentHead + nextBody)
   return 'ok'
}

function cleanSubdirectoryIndexes(
   files: Map<string, string>,
   dirs: Set<string>,
   refused: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (file === 'index.md' || baseName(file) !== 'index.md' || refused.has(file)) {
         continue
      }
      const text = files.get(file)!
      const [head, rest] = splitFrontmatter(text)
      if (head === '') {
         continue
      }
      let meta: Record<string, unknown> = {}
      try {
         meta = okfV0_3.parse(text).frontmatter as Record<string, unknown>
      } catch (error) {
         if (!(error instanceof OkfFormatError)) {
            throw error
         }
      }
      const unmovableKeys = Object.entries(meta)
         .filter(
            ([key, value]) =>
               (key !== 'title' && key !== 'description') || typeof value !== 'string'
         )
         .map(([key]) => key)
      if (unmovableKeys.length > 0) {
         findings.push({
            code: 'C009',
            level: 'warning',
            file,
            message: `the sub-directory index.md has metadata the converter cannot move to the parent entry (${unmovableKeys.join(', ')}); move it by hand`,
         })
         continue
      }
      const title =
         typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim() : undefined
      const description =
         typeof meta.description === 'string' && meta.description.trim() !== ''
            ? meta.description.trim()
            : undefined

      if (title !== undefined || description !== undefined) {
         const parentResult = updateParentIndexEntry(
            files,
            dirs,
            refused,
            file,
            title,
            description
         )
         if (parentResult === 'refused') {
            findings.push({
               code: 'C008',
               level: 'warning',
               file,
               message: REFUSED_PARENT_INDEX_MESSAGE,
            })
            continue
         }
         if (parentResult === 'duplicate') {
            findings.push({
               code: 'C011',
               level: 'warning',
               file,
               message: DUPLICATE_PARENT_ENTRY_MESSAGE,
            })
            continue
         }
         if (parentResult === 'unsafe') {
            findings.push({
               code: 'C008',
               level: 'warning',
               file,
               message: UNSAFE_PARENT_ENTRY_MESSAGE,
            })
            continue
         }
      }

      files.set(file, rest.replace(/^(?:[ \t]*\r?\n)+/, ''))
      findings.push({
         code: 'C003',
         level: 'info',
         file,
         message: 'removed frontmatter from sub-directory index.md (section 8)',
      })
   }
}

function cleanLogs(
   files: Map<string, string>,
   refused: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (baseName(file) !== 'log.md' || refused.has(file)) {
         continue
      }
      const text = files.get(file)!
      const [head, rest] = splitFrontmatter(text)
      if (head === '') {
         continue
      }
      files.set(file, rest.replace(/^(?:[ \t]*\r?\n)+/, ''))
      findings.push({
         code: 'C005',
         level: 'info',
         file,
         message: 'removed frontmatter from log.md (section 9)',
      })
   }
}

function spliceRootFrontmatter(
   current: string,
   options: OkfConvertOptionsInterface
):
   | { ok: true; text: string; findings: OkfFindingInterface[] }
   | { ok: false; key: string; reason: string } {
   const parts = splitExactFrontmatter(current)
   if (!parts) {
      return { ok: false, key: 'okf_version', reason: 'non-standard frontmatter fence' }
   }
   const initialParsed = parseDocument(parts.block, YAML_PARSE_OPTIONS)
   if (initialParsed.errors.length > 0) {
      return { ok: false, key: 'okf_version', reason: 'frontmatter could not be parsed' }
   }
   if (initialParsed.contents !== null && !isMap(initialParsed.contents)) {
      return { ok: false, key: 'okf_version', reason: 'frontmatter is not a mapping' }
   }
   if (isMap(initialParsed.contents) && initialParsed.contents.flow) {
      return { ok: false, key: 'okf_version', reason: 'inside a flow mapping' }
   }
   if (isMap(initialParsed.contents) && isRootMapIndented(parts.block, initialParsed.contents)) {
      return { ok: false, key: 'okf_version', reason: 'root mapping is indented' }
   }

   let currentBlock = parts.block
   const findings: OkfFindingInterface[] = []

   const initialMap = isMap(initialParsed.contents) ? initialParsed.contents : undefined
   const versionPair = initialMap ? findMapPair(initialMap, 'okf_version') : undefined
   if (versionPair) {
      const located = locateSingleLineScalar(currentBlock, versionPair.value)
      if (!located.ok) {
         return { ok: false, key: 'okf_version', reason: located.reason }
      }
      const replacement = formatScalarValue('0.3', located.scalar.style)
      if (currentBlock.slice(located.scalar.start, located.scalar.end) !== replacement) {
         const nextBlock =
            currentBlock.slice(0, located.scalar.start) +
            replacement +
            currentBlock.slice(located.scalar.end)
         if (!verifyTopLevelSplice(currentBlock, nextBlock, 'okf_version', '0.3')) {
            return {
               ok: false,
               key: 'okf_version',
               reason: 'edited frontmatter did not reparse as expected',
            }
         }
         currentBlock = nextBlock
      }
   } else {
      const nextBlock = `okf_version: ${formatScalarValue('0.3')}${parts.eol}${currentBlock}`
      if (!verifyTopLevelSplice(currentBlock, nextBlock, 'okf_version', '0.3')) {
         return {
            ok: false,
            key: 'okf_version',
            reason: 'edited frontmatter did not reparse as expected',
         }
      }
      currentBlock = nextBlock
   }

   for (const key of ['title', 'description', 'license'] as const) {
      const parsed = parseDocument(currentBlock, YAML_PARSE_OPTIONS)
      if (parsed.errors.length > 0 || !isMap(parsed.contents)) {
         return { ok: false, key, reason: 'edited frontmatter did not reparse as expected' }
      }
      const rootMap = parsed.contents
      const existingData = (parsed.toJS() ?? {}) as Record<string, unknown>
      const override = options.root?.[key]
      const pair = findMapPair(rootMap, key)
      if (override !== undefined && override !== '') {
         if (pair) {
            const located = locateSingleLineScalar(currentBlock, pair.value)
            if (!located.ok) {
               return { ok: false, key, reason: located.reason }
            }
            if (!isScalar(pair.value) || pair.value.value !== override) {
               const replacement = formatScalarValue(override, located.scalar.style)
               const nextBlock =
                  currentBlock.slice(0, located.scalar.start) +
                  replacement +
                  currentBlock.slice(located.scalar.end)
               if (!verifyTopLevelSplice(currentBlock, nextBlock, key, override)) {
                  return {
                     ok: false,
                     key,
                     reason: 'edited frontmatter did not reparse as expected',
                  }
               }
               currentBlock = nextBlock
            }
         } else {
            const prefix =
               currentBlock !== '' && !currentBlock.endsWith('\n')
                  ? `${currentBlock}${parts.eol}`
                  : currentBlock
            const nextBlock = `${prefix}${key}: ${formatScalarValue(override)}${parts.eol}`
            if (!verifyTopLevelSplice(currentBlock, nextBlock, key, override)) {
               return {
                  ok: false,
                  key,
                  reason: 'edited frontmatter did not reparse as expected',
               }
            }
            currentBlock = nextBlock
         }
      } else if (isBlank(existingData[key])) {
         findings.push({
            code: 'C004',
            level: 'warning',
            file: 'index.md',
            key,
            message: `root index.md is missing '${key}'; provide options.root.${key} or add it by hand (section 8.1)`,
         })
      }
   }

   return {
      ok: true,
      text: parts.bom + parts.openLine + currentBlock + parts.closeLine + parts.body,
      findings,
   }
}

function collectRefusedFiles(
   files: Map<string, string>,
   dirs: Set<string>,
   options: OkfConvertOptionsInterface,
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): Set<string> {
   const refused = new Set<string>(malformed)

   const rootText = files.get('index.md')
   if (!refused.has('index.md') && rootText !== undefined && FRONTMATTER_START_RE.test(rootText)) {
      const rootResult = spliceRootFrontmatter(rootText, options)
      if (!rootResult.ok) {
         refused.add('index.md')
         findings.push({
            code: 'C010',
            level: 'error',
            file: 'index.md',
            key: rootResult.key,
            message: unupdatableMessage(rootResult.key, 'index.md', rootResult.reason),
         })
      }
   }

   for (const file of [...files.keys()].sort()) {
      if (!file.endsWith('.md') || refused.has(file) || !okfV0_3.isConceptFile(baseName(file))) {
         continue
      }
      const text = files.get(file)!
      let document: OkfDocumentInterface | undefined
      try {
         document = okfV0_3.parse(text)
      } catch (error) {
         if (!(error instanceof OkfFormatError)) {
            throw error
         }
      }
      if (!document) {
         continue
      }
      const dir = bundleDirname(file)
      const parts = splitExactFrontmatter(text)
      let currentBlock = parts ? parts.block : ''
      let unrewritable = false

      for (const [field, value] of pathFieldValues(document)) {
         const resolution = rewritePathValue(files, dirs, dir, value)
         if (resolution.status !== 'ok' || !resolution.changed) {
            continue
         }
         const located = parts ? locatePathFieldScalar(currentBlock, field, value) : undefined
         if (!located) {
            findings.push({
               code: 'C013',
               level: 'warning',
               file,
               key: field,
               message: `path field ${field} could not be rewritten in place; fix it by hand`,
            })
            unrewritable = true
            continue
         }
         const replacement = formatScalarValue(resolution.value, located.style)
         const nextBlock =
            currentBlock.slice(0, located.start) + replacement + currentBlock.slice(located.end)
         if (!verifyPathFieldSplice(currentBlock, nextBlock, field, resolution.value)) {
            findings.push({
               code: 'C013',
               level: 'warning',
               file,
               key: field,
               message: `path field ${field} could not be rewritten in place; fix it by hand`,
            })
            unrewritable = true
            continue
         }
         currentBlock = nextBlock
      }

      if (unrewritable) {
         refused.add(file)
      }
   }

   return refused
}

function updateRootIndex(
   files: Map<string, string>,
   dirs: Set<string>,
   options: OkfConvertOptionsInterface,
   refused: Set<string>,
   findings: OkfFindingInterface[]
): void {
   if (refused.has('index.md')) {
      return
   }
   const current = files.get('index.md')

   if (current === undefined) {
      const fmLines = [`okf_version: ${formatScalarValue('0.3')}`]
      for (const key of ['title', 'description', 'license'] as const) {
         const value = options.root?.[key]
         if (value !== undefined && value !== '') {
            fmLines.push(`${key}: ${formatScalarValue(value)}`)
         } else {
            findings.push({
               code: 'C004',
               level: 'warning',
               file: 'index.md',
               key,
               message: `root index.md is missing '${key}'; provide options.root.${key} or add it by hand (section 8.1)`,
            })
         }
      }
      files.set('index.md', `---\n${fmLines.join('\n')}\n---\n\n# Contents\n`)
      addDirectoryPrefixes(dirs, 'index.md')
      return
   }

   if (!FRONTMATTER_START_RE.test(current)) {
      const bom = current.startsWith('\ufeff') ? '\ufeff' : ''
      const eol = current.includes('\r\n') ? '\r\n' : '\n'
      const rest = current.slice(bom.length)
      const fmLines = [`okf_version: ${formatScalarValue('0.3')}`]
      for (const key of ['title', 'description', 'license'] as const) {
         const value = options.root?.[key]
         if (value !== undefined && value !== '') {
            fmLines.push(`${key}: ${formatScalarValue(value)}`)
         } else {
            findings.push({
               code: 'C004',
               level: 'warning',
               file: 'index.md',
               key,
               message: `root index.md is missing '${key}'; provide options.root.${key} or add it by hand (section 8.1)`,
            })
         }
      }
      const sep = rest === '' || rest.startsWith('\n') || rest.startsWith('\r\n') ? '' : eol
      files.set('index.md', `${bom}---${eol}${fmLines.join(eol)}${eol}---${eol}${sep}${rest}`)
      addDirectoryPrefixes(dirs, 'index.md')
      return
   }

   const result = spliceRootFrontmatter(current, options)
   if (!result.ok) {
      findings.push({
         code: 'C010',
         level: 'error',
         file: 'index.md',
         key: result.key,
         message: unupdatableMessage(result.key, 'index.md', result.reason),
      })
      return
   }
   findings.push(...result.findings)
   files.set('index.md', result.text)
   addDirectoryPrefixes(dirs, 'index.md')
}

/** Conversion step from OKF v0.2 to OKF v0.3. */
export const v0_2ToV0_3: OkfConversionInterface = {
   from: '0.2',
   to: '0.3',
   convert(
      files: Map<string, string>,
      options: OkfConvertOptionsInterface,
      _ctx: OkfActionContextInterface
   ): OkfFindingInterface[] {
      const findings: OkfFindingInterface[] = []
      const dirs = buildDirectorySet(files)
      const malformed = collectMalformedFrontmatter(files, findings)
      const refused = collectRefusedFiles(files, dirs, options, malformed, findings)
      rewritePaths(files, dirs, refused, findings)
      checkVerifications(files, refused, findings)
      cleanSubdirectoryIndexes(files, dirs, refused, findings)
      cleanLogs(files, refused, findings)
      updateRootIndex(files, dirs, options, refused, findings)
      return findings
   },
}
