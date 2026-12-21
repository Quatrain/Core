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

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const INLINE_CODE_RE = /`[^`]*`/g
const LINK_PARTS_RE = /(?<!!)(\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+"[^"]*")?\s*\))/g
const BULLET_RE = /^(\s*[*-]\s+)\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)(.*)$/

function existsInBundle(files: Map<string, string>, path: string): boolean {
   if (path === '' || files.has(path)) {
      return true
   }
   const prefix = `${path}/`
   for (const file of files.keys()) {
      if (file.startsWith(prefix)) {
         return true
      }
   }
   return false
}

function splitFrontmatter(text: string): [string, string] {
   if (!/^\ufeff?---\r?\n/.test(text)) {
      return ['', text]
   }
   const lines = text.split('\n')
   for (let index = 1; index < lines.length; index += 1) {
      if (lines[index].replace(/\r$/, '') === '---') {
         const head = lines.slice(0, index + 1).join('\n') + '\n'
         return [head, text.slice(head.length)]
      }
   }
   return ['', text]
}

function escapeLabel(text: string): string {
   return text.replace(/([\\\[\]])/g, '\\$1').replace(/\s+/g, ' ').trim()
}

function encodePath(path: string): string {
   return path.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')
}

function rewritePathValue(
   files: Map<string, string>,
   dir: string,
   value: string
): { value: string; changed: boolean; broken: boolean } {
   if (value.startsWith('/') || value.startsWith('#') || SCHEME_RE.test(value)) {
      return { value, changed: false, broken: false }
   }
   const fromDir = resolveBundleValue(dir, value)
   if (fromDir.kind === 'bundle' && existsInBundle(files, fromDir.path)) {
      return { value, changed: false, broken: false }
   }
   const fromRoot = resolveBundleValue('', value)
   if (fromRoot.kind === 'bundle' && existsInBundle(files, fromRoot.path)) {
      return { value: `/${value}`, changed: true, broken: false }
   }
   return { value, changed: false, broken: true }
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
   findings: OkfFindingInterface[]
): { body: string; changed: boolean } {
   const lines = body.split('\n')
   let changed = false
   for (const [offset] of proseLines(body)) {
      const original = lines[offset]
      const updated = rewriteLineLinks(original, (target) => {
         const resolution = rewritePathValue(files, dir, target)
         if (resolution.broken) {
            findings.push({
               code: 'C001',
               level: 'warning',
               file,
               line: bodyLine + offset,
               message: `link target '${target}' resolves neither from '${dir || '.'}' nor from the bundle root`,
            })
            return target
         }
         return resolution.value
      })
      if (updated !== original) {
         lines[offset] = updated
         changed = true
      }
   }
   return { body: changed ? lines.join('\n') : body, changed }
}

function rewritePaths(files: Map<string, string>, findings: OkfFindingInterface[]): void {
   for (const file of [...files.keys()].sort()) {
      if (!file.endsWith('.md')) {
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
               const resolution = rewritePathValue(files, dir, value)
               if (resolution.broken) {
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
            const bodyResult = rewriteBodyLinks(document.body, bodyLine, file, dir, files, findings)
            if (frontmatterChanged || bodyResult.changed) {
               document.body = bodyResult.body
               files.set(file, okfV0_3.serialize(document))
            }
            continue
         }
      }

      const [head, body] = splitFrontmatter(text)
      const headLines = head === '' ? 0 : head.split('\n').length - 1
      const bodyResult = rewriteBodyLinks(body, headLines + 1, file, dir, files, findings)
      if (bodyResult.changed) {
         files.set(file, head + bodyResult.body)
      }
   }
}

function checkVerifications(files: Map<string, string>, findings: OkfFindingInterface[]): void {
   for (const file of [...files.keys()].sort()) {
      if (!okfV0_3.isConceptFile(baseName(file))) {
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

function updateParentIndexEntry(
   files: Map<string, string>,
   subIndexFile: string,
   title: string | undefined,
   description: string | undefined
): void {
   const dir = bundleDirname(subIndexFile)
   const parentDir = bundleDirname(dir)
   const dirName = baseName(dir)
   const parentIndex = parentDir === '' ? 'index.md' : `${parentDir}/index.md`
   const descSuffix = description ? ` - ${description.replace(/\s+/g, ' ').trim()}` : ''
   const newBullet = `* [${escapeLabel(title ?? dirName)}](${encodePath(dirName)}/)${descSuffix}`

   if (!files.has(parentIndex)) {
      files.set(parentIndex, `# Contents\n\n${newBullet}\n`)
      return
   }

   const parentText = files.get(parentIndex)!
   const [parentHead, parentBody] = splitFrontmatter(parentText)
   const lines = parentBody.split('\n')
   let updated = false

   for (let index = 0; index < lines.length; index += 1) {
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
         const label = title ? escapeLabel(title) : existingLabel
         const afterLink = description ? descSuffix : trailing
         lines[index] = `${prefix}[${label}](${href})${afterLink}${cr}`
         updated = true
         break
      }
   }

   let nextBody = lines.join('\n')
   if (!updated) {
      nextBody = nextBody === '' ? `${newBullet}\n` : `${nextBody.replace(/\n*$/, '\n')}${newBullet}\n`
   }
   files.set(parentIndex, parentHead + nextBody)
}

function cleanSubdirectoryIndexes(files: Map<string, string>, findings: OkfFindingInterface[]): void {
   for (const file of [...files.keys()].sort()) {
      if (file === 'index.md' || baseName(file) !== 'index.md') {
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
      const title =
         typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim() : undefined
      const description =
         typeof meta.description === 'string' && meta.description.trim() !== ''
            ? meta.description.trim()
            : undefined

      files.set(file, rest.replace(/^(?:[ \t]*\r?\n)+/, ''))
      if (title !== undefined || description !== undefined) {
         updateParentIndexEntry(files, file, title, description)
      }
      findings.push({
         code: 'C003',
         level: 'info',
         file,
         message: 'removed frontmatter from sub-directory index.md (section 8)',
      })
   }
}

function cleanLogs(files: Map<string, string>, findings: OkfFindingInterface[]): void {
   for (const file of [...files.keys()].sort()) {
      if (baseName(file) !== 'log.md') {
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
   options: OkfConvertOptionsInterface,
   findings: OkfFindingInterface[]
): void {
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
      rewritePaths(files, findings)
      checkVerifications(files, findings)
      cleanSubdirectoryIndexes(files, findings)
      cleanLogs(files, findings)
      updateRootIndex(files, options, findings)
      return findings
   },
}
