/**
 * @quatrain/okf-content - OKF v0.2 to v0.3 conversion
 * @description Rewrites paths, checks verifications, cleans reserved files and root metadata
 * @license AGPL-3.0-only
 */

import { OkfDocumentInterface, OkfFormatError } from '@quatrain/okf'
import { stringify } from 'yaml'
import { baseName } from '../bundle/OkfBundle'
import { bundleDirname, resolveBundleValue } from '../common/paths'
import { isBlank, isMapping } from '../common/values'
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
import { proseLines } from '../versions/v0_3/validate'

const FRONTMATTER_START_RE = /^\ufeff?---[ \t]*\r?\n/
const FRONTMATTER_END_RE = /^---[ \t]*\r?$/
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const INLINE_CODE_RE = /`[^`]*`/g
const LINK_PARTS_RE = /(!?\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+"[^"]*")?\s*\))/g
const REF_DEF_RE = /^( {0,3}\[(?!\^)[^\]]+\]:\s*<?)([^>\s]+)(>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\r?)$/
const BULLET_RE = /^(\s*[*-]\s+)\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)(.*)$/
const UNSAFE_TRAILING_RE = /[[\]()`]/
const MALFORMED_FRONTMATTER_MESSAGE =
   'frontmatter cannot be parsed: file left unchanged, fix it and convert again'
const UNSAFE_PARENT_ENTRY_MESSAGE =
   'the parent index entry has content the converter would overwrite; move the title and description by hand'

type PathRewriteResultType =
   | { status: 'ok'; value: string; changed: boolean }
   | { status: 'unresolved'; value: string }
   | { status: 'escapes'; value: string }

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

function setPathField(meta: Record<string, unknown>, field: string, value: string): void {
   if (field === 'resource' || field === 'superseded_by' || field === 'computation') {
      meta[field] = value
      return
   }
   if (field === 'executor.resource' || field === 'attester.resource') {
      const parent = field.slice(0, field.indexOf('.'))
      const mapping = meta[parent]
      if (isMapping(mapping)) {
         meta[parent] = { ...mapping, resource: value }
      }
      return
   }
   const sourceMatch = /^sources\[(\d+)\]\.resource$/.exec(field)
   if (sourceMatch) {
      const index = Number(sourceMatch[1])
      if (Array.isArray(meta.sources)) {
         meta.sources = meta.sources.map((entry, idx) =>
            idx === index && isMapping(entry) ? { ...entry, resource: value } : entry
         )
      } else if (index === 0 && isMapping(meta.sources)) {
         meta.sources = { ...meta.sources, resource: value }
      }
   }
}

function rewriteLineLinks(line: string, rewrite: (target: string) => string): string {
   let result = ''
   let last = 0
   for (const match of line.matchAll(INLINE_CODE_RE)) {
      const start = match.index!
      result += line
         .slice(last, start)
         .replace(LINK_PARTS_RE, (_full, prefix: string, target: string, suffix: string) => {
            return `${prefix}${rewrite(target)}${suffix}`
         })
      result += match[0]
      last = start + match[0].length
   }
   result += line
      .slice(last)
      .replace(LINK_PARTS_RE, (_full, prefix: string, target: string, suffix: string) => {
         return `${prefix}${rewrite(target)}${suffix}`
      })
   return result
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
      return resolution.value
   }
   for (const [offset] of proseLines(body)) {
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
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (!file.endsWith('.md') || malformed.has(file)) {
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
            const meta = document.frontmatter as Record<string, unknown>
            let frontmatterChanged = false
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
               } else if (resolution.changed) {
                  setPathField(meta, field, resolution.value)
                  frontmatterChanged = true
               }
            }
            const bodyLine = bodyLineOf(document) ?? 1
            const bodyResult = rewriteBodyLinks(document.body, bodyLine, file, dir, files, dirs, findings)
            if (frontmatterChanged || bodyResult.changed) {
               document.body = bodyResult.body
               files.set(file, okfV0_3.serialize(document))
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
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (!okfV0_3.isConceptFile(baseName(file)) || malformed.has(file)) {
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
   malformed: Set<string>,
   subIndexFile: string,
   title: string | undefined,
   description: string | undefined
): boolean {
   const dir = bundleDirname(subIndexFile)
   const parentDir = bundleDirname(dir)
   const dirName = baseName(dir)
   const parentIndex = parentDir === '' ? 'index.md' : `${parentDir}/index.md`
   if (malformed.has(parentIndex)) {
      return false
   }
   const descSuffix = description ? ` - ${normalizeInlineText(description)}` : ''
   const newBullet = `* [${escapeLabel(title ?? dirName)}](${encodePath(dirName)}/)${descSuffix}`

   if (!files.has(parentIndex)) {
      files.set(parentIndex, `# Contents\n\n${newBullet}\n`)
      addDirectoryPrefixes(dirs, parentIndex)
      return true
   }

   const parentText = files.get(parentIndex)!
   const [parentHead, parentBody] = splitFrontmatter(parentText)
   const lines = parentBody.split('\n')
   let updated = false

   for (const [index] of proseLines(parentBody)) {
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
         if (!isSafeParentBullet(existingLabel, trailing, dirName, title, description)) {
            return false
         }
         const label = title ? escapeLabel(title) : existingLabel
         const afterLink = description ? descSuffix : trailing
         lines[index] = `${prefix}[${label}](${href})${afterLink}${cr}`
         updated = true
         break
      }
   }

   let nextBody = lines.join('\n')
   if (!updated) {
      if (nextBody === '') {
         const sep = parentHead !== '' && !parentHead.endsWith('\n') ? '\n' : ''
         nextBody = `${sep}${newBullet}\n`
      } else {
         nextBody = `${nextBody.replace(/\n*$/, '\n')}${newBullet}\n`
      }
   }
   files.set(parentIndex, parentHead + nextBody)
   return true
}

function cleanSubdirectoryIndexes(
   files: Map<string, string>,
   dirs: Set<string>,
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (file === 'index.md' || baseName(file) !== 'index.md' || malformed.has(file)) {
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
         const parentDir = bundleDirname(bundleDirname(file))
         const parentIndex = parentDir === '' ? 'index.md' : `${parentDir}/index.md`
         if (malformed.has(parentIndex)) {
            continue
         }
         if (!updateParentIndexEntry(files, dirs, malformed, file, title, description)) {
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
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): void {
   for (const file of [...files.keys()].sort()) {
      if (baseName(file) !== 'log.md' || malformed.has(file)) {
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

function updateRootIndex(
   files: Map<string, string>,
   dirs: Set<string>,
   options: OkfConvertOptionsInterface,
   malformed: Set<string>,
   findings: OkfFindingInterface[]
): void {
   if (malformed.has('index.md')) {
      return
   }
   const current = files.get('index.md')
   let existing: Record<string, unknown> = {}
   let body: string
   if (current === undefined) {
      body = '\n# Contents\n'
   } else {
      const [head, rest] = splitFrontmatter(current)
      if (head !== '') {
         try {
            existing = okfV0_3.parse(current).frontmatter as Record<string, unknown>
         } catch (error) {
            if (!(error instanceof OkfFormatError)) {
               throw error
            }
         }
         body = rest
      } else {
         body = rest === '' || rest.startsWith('\n') || rest.startsWith('\r\n') ? rest : `\n${rest}`
      }
   }

   const restMeta: Record<string, unknown> = {}
   for (const [key, value] of Object.entries(existing)) {
      if (key !== 'okf_version') {
         restMeta[key] = value
      }
   }
   for (const key of ['title', 'description', 'license'] as const) {
      const value = options.root?.[key]
      if (value !== undefined && value !== '') {
         restMeta[key] = value
      }
   }
   for (const key of ['title', 'description', 'license'] as const) {
      if (isBlank(restMeta[key])) {
         findings.push({
            code: 'C004',
            level: 'warning',
            file: 'index.md',
            key,
            message: `root index.md is missing '${key}'; provide options.root.${key} or add it by hand (section 8.1)`,
         })
      }
   }

   const extraYaml = Object.keys(restMeta).length > 0 ? stringify(restMeta, { lineWidth: 0 }) : ''
   files.set('index.md', `---\nokf_version: "0.3"\n${extraYaml}---\n${body}`)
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
      rewritePaths(files, dirs, malformed, findings)
      checkVerifications(files, malformed, findings)
      cleanSubdirectoryIndexes(files, dirs, malformed, findings)
      cleanLogs(files, malformed, findings)
      updateRootIndex(files, dirs, options, malformed, findings)
      return findings
   },
}
