/**
 * @quatrain/okf-content - Preservation property tests for 0.2 -> 0.3 conversion
 * @description Span-recording oracle (P-SPANS, P5, P6) across 300 randomised bundles
 * @license AGPL-3.0-only
 */

import { OkfFormatError } from '@quatrain/okf'
import { isMap, parseDocument } from 'yaml'
import {
   bundleDirname,
   contentHashKey,
   MemoryBundleFileSystem,
   OkfActionContextInterface,
   OkfContent,
   OkfFindingInterface,
   okfV0_3,
   resolveBundleValue,
} from '../../index'

const CTX: OkfActionContextInterface = {
   by: 'agent/property-test-1',
   now: new Date('2026-07-02T08:00:00Z'),
   contentHash: false,
}

const CTX_WITH_HASH: OkfActionContextInterface = {
   by: 'agent/property-test-1',
   now: new Date('2026-07-02T08:00:00Z'),
}

const FRONTMATTER_START_RE = /^\ufeff?---[ \t]*\r?\n/
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const NUMBER_OR_BOOL_STRINGS = ['.5', '12.', '1e3', 'true', '0x1F'] as const
const NUMBER_OR_BOOL_ASSET_FILES = ['12.', '1e3', 'true', '0x1F'] as const

function readsBackAsPlainString(value: string): boolean {
   if (
      value === '' ||
      /[\r\n\u0085\u2028\u2029\x00-\x1f\x7f]/.test(value) ||
      value.trim() !== value
   ) {
      return false
   }
   const doc = parseDocument(`k: ${value}\n`, {
      version: '1.2',
      schema: 'core',
      uniqueKeys: true,
      prettyErrors: false,
   })
   if (doc.errors.length > 0 || !isMap(doc.contents)) {
      return false
   }
   const data = doc.toJS() as Record<string, unknown>
   return typeof data?.k === 'string' && data.k === value
}

interface ExpectedSpanInterface {
   start: number
   end: number
   kind: 'target' | 'strip' | 'root-version' | 'root-meta' | 'hash' | 'parent-bullet'
   /** kind 'target': bundle path the author meant (the file the generator linked to),
    *  or null when the generator deliberately wrote a missing, escaping or external value. */
   intended?: string | null
   /** kind 'root-meta': expected unquoted string value after conversion. */
   expectedValue?: string
   /** kind 'parent-bullet': expected replacement text when the sub-index is stripped. */
   expectedBullet?: string
   /** kind 'parent-bullet': sub-index path whose stripping triggers this bullet change. */
   subIndexFile?: string
   /** kind 'strip': true when a sub-directory index frontmatter carries title or description to move. */
   hasMovableMeta?: boolean
}

interface GeneratedFileInterface {
   text: string
   spans: ExpectedSpanInterface[]
   requiredFindings?: string[]
}

interface GeneratedBundleInterface {
   files: Record<string, string>
   spansByFile: Record<string, ExpectedSpanInterface[]>
   requiredFindingsByFile: Record<string, string[]>
   rootOptions: { title: string; description: string; license: string }
}

interface CheckFileContextInterface {
   hashEnabled: boolean
   allSpans: Map<string, ExpectedSpanInterface[]>
   convertedFiles: Map<string, string>
   originalFiles?: Map<string, string>
   requiredFindings?: readonly string[]
   rootOptions?: { title: string; description: string; license: string }
}

interface PickedTargetInterface {
   raw: string
   intended: string | null
}

/**
 * Accumulates file text while recording the exact byte spans that conversion is allowed to alter.
 */
class SpanBuilder {
   private text = ''
   public readonly spans: ExpectedSpanInterface[] = []

   append(chunk: string): this {
      this.text += chunk
      return this
   }

   addSpan(
      chunk: string,
      kind: ExpectedSpanInterface['kind'],
      extra?: {
         intended?: string | null
         expectedValue?: string
         expectedBullet?: string
         subIndexFile?: string
         hasMovableMeta?: boolean
      }
   ): this {
      const start = this.text.length
      this.text += chunk
      const end = this.text.length
      this.spans.push({ start, end, kind, ...extra })
      return this
   }

   build(): GeneratedFileInterface {
      return { text: this.text, spans: this.spans }
   }
}

/**
 * Deterministic PRNG (mulberry32) so every generated bundle is reproducible by seed.
 *
 * @param seed - Unsigned integer seed.
 * @returns Function producing floats in [0, 1).
 */
function mulberry32(seed: number): () => number {
   let state = seed >>> 0
   return () => {
      state = (state + 0x6d2b79f5) >>> 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
   }
}

function randInt(rng: () => number, min: number, max: number): number {
   return min + Math.floor(rng() * (max - min + 1))
}

function pick<T>(rng: () => number, items: readonly T[]): T {
   return items[Math.floor(rng() * items.length)]
}

function chance(rng: () => number, probability: number): boolean {
   return rng() < probability
}

function firstDiffOffset(a: string, b: string): number {
   const limit = Math.min(a.length, b.length)
   for (let i = 0; i < limit; i += 1) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) {
         return i
      }
   }
   return limit
}

function quoteKey(rng: () => number, key: string): string {
   const style = randInt(rng, 0, 2)
   if (style === 1) {
      return `"${key}"`
   }
   if (style === 2) {
      return `'${key}'`
   }
   return key
}

function pickTarget(
   rng: () => number,
   fileDir: string,
   sameDirNames: string[],
   otherPaths: string[],
   ambiguousName?: string
): PickedTargetInterface {
   const suffix = pick(rng, ['', '#sec', '?q=1', '?q=1#sec'])
   const kind = randInt(rng, 0, 8)
   if (kind === 0 && sameDirNames.length > 0) {
      const name = pick(rng, sameDirNames)
      return {
         raw: `${name}${suffix}`,
         intended: fileDir === '' ? name : `${fileDir}/${name}`,
      }
   }
   if (kind === 1 && otherPaths.length > 0) {
      const targetPath = pick(rng, otherPaths)
      return { raw: `${targetPath}${suffix}`, intended: targetPath }
   }
   if (kind === 2) {
      return { raw: `missing/item-${randInt(rng, 1, 9)}.md${suffix}`, intended: null }
   }
   if (kind === 3) {
      return { raw: `${pick(rng, ['../../outside.md', '/../outside.md'])}${suffix}`, intended: null }
   }
   if (kind === 4) {
      return { raw: `https://example.org/${fileDir || 'root'}/doc${suffix}`, intended: null }
   }
   if (kind === 5) {
      return { raw: `#anchor-${randInt(rng, 1, 5)}`, intended: null }
   }
   if (kind === 6 && ambiguousName !== undefined && fileDir !== '') {
      return { raw: `${ambiguousName}${suffix}`, intended: ambiguousName }
   }
   if (kind === 7) {
      const special = pick(rng, NUMBER_OR_BOOL_STRINGS)
      if (special === '.5') {
         return { raw: 'references/schema.sql?v=.5', intended: 'references/schema.sql' }
      }
      return { raw: `${special}${suffix}`, intended: special }
   }
   if (otherPaths.length > 0) {
      const targetPath = pick(rng, otherPaths)
      return { raw: `./${targetPath}${suffix}`, intended: targetPath }
   }
   return { raw: `missing.md${suffix}`, intended: null }
}

function makeCodeSpanWithNestedRuns(rng: () => number, target: string, index: number): string {
   const outerLen = randInt(rng, 1, 5)
   const outer = '`'.repeat(outerLen)
   if (outerLen === 1) {
      return `${outer}[code ${index}](${target})${outer}`
   }
   const innerLen = randInt(rng, 1, outerLen - 1)
   const inner = '`'.repeat(innerLen)
   return `${outer}a${inner}[code ${index}](${target})${inner}b${outer}`
}

function appendYamlTargetScalar(
   b: SpanBuilder,
   rng: () => number,
   target: PickedTargetInterface
): void {
   const canBePlain = readsBackAsPlainString(target.raw)
   const style = canBePlain ? randInt(rng, 0, 2) : randInt(rng, 1, 2)
   if (style === 0) {
      b.addSpan(target.raw, 'target', { intended: target.intended })
   } else if (style === 1) {
      b.append('"')
      b.addSpan(target.raw, 'target', { intended: target.intended })
      b.append('"')
   } else {
      b.append("'")
      b.addSpan(target.raw, 'target', { intended: target.intended })
      b.append("'")
   }
}

function appendBody(
   b: SpanBuilder,
   rng: () => number,
   fileDir: string,
   sameDirNames: string[],
   otherPaths: string[],
   ambiguousName: string | undefined,
   eol: string,
   withFinalNewline: boolean
): void {
   const nextTarget = (): PickedTargetInterface =>
      pickTarget(rng, fileDir, sameDirNames, otherPaths, ambiguousName)

   if (chance(rng, 0.4)) {
      b.append(`<!-- generated comment -->${eol}${eol}`)
   }

   const blockCount = randInt(rng, 2, 5)
   for (let i = 0; i < blockCount; i += 1) {
      const kind = randInt(rng, 0, 9)
      if (kind === 0) {
         const t = nextTarget()
         b.append(`See [item ${i}](`)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(`) and trailing text.`)
      } else if (kind === 1) {
         const t = nextTarget()
         b.append(`Diagram ![fig ${i}](`)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(`) in prose.`)
      } else if (kind === 2) {
         const t = nextTarget()
         const q = chance(rng, 0.5) ? `"Title ${i}"` : `'Title ${i}'`
         b.append(`Titled [doc ${i}](`)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(` ${q}) after.`)
      } else if (kind === 3) {
         const t = nextTarget()
         const spanText = makeCodeSpanWithNestedRuns(rng, t.raw, i)
         if (chance(rng, 0.4)) {
            b.append(spanText)
         } else {
            b.append(`Code ${spanText} end.`)
         }
      } else if (kind === 4) {
         const t = nextTarget()
         const fence = chance(rng, 0.5) ? '```' : '~~~'
         b.append(`${fence}markdown${eol}---${eol}[fenced ${i}](${t.raw})${eol}${fence}`)
      } else if (kind === 5) {
         const t = nextTarget()
         b.append(`| Name | Target |${eol}| --- | --- |${eol}| Row ${i} | [cell](`)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(`) |`)
      } else if (kind === 6) {
         b.append('---')
      } else if (kind === 7) {
         const t = nextTarget()
         const title = chance(rng, 0.5) ? ` "Ref ${i}"` : ''
         b.append(`[ref-${i}]: `)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(title)
      } else if (kind === 8) {
         const t = nextTarget()
         b.append(`Unclosed \`\` before [lit ${i}](`)
         b.addSpan(t.raw, 'target', { intended: t.intended })
         b.append(`) text.`)
      } else {
         b.append(`Plain paragraph ${i} with no links.`)
      }

      if (i + 1 < blockCount) {
         b.append(`${eol}${eol}`)
      } else if (withFinalNewline) {
         b.append(`${eol}${eol}`)
      }
   }
}

function generateConceptFile(
   rng: () => number,
   title: string,
   fileDir: string,
   sameDirNames: string[],
   otherPaths: string[],
   ambiguousName: string | undefined,
   withHashSpan: boolean
): GeneratedFileInterface {
   const b = new SpanBuilder()
   const eol = chance(rng, 0.35) ? '\r\n' : '\n'
   const bom = chance(rng, 0.2) ? '\ufeff' : ''
   const finalNewline = chance(rng, 0.8)

   b.append(bom)

   // Plain markdown file (no frontmatter)
   if (chance(rng, 0.1)) {
      appendBody(b, rng, fileDir, sameDirNames, otherPaths, ambiguousName, eol, finalNewline)
      return b.build()
   }

   const fence = chance(rng, 0.08) ? '--- ' : '---'
   const malformed = chance(rng, 0.06)
   if (malformed) {
      b.append(`${fence}${eol}type: Table${eol}title: [unclosed${eol}${fence}${eol}${eol}`)
      appendBody(b, rng, fileDir, sameDirNames, otherPaths, ambiguousName, eol, finalNewline)
      return b.build()
   }

   const resourceTarget = chance(rng, 0.65)
      ? pickTarget(rng, fileDir, sameDirNames, otherPaths, ambiguousName)
      : undefined
   const sourceTarget = chance(rng, 0.35)
      ? pickTarget(rng, fileDir, sameDirNames, otherPaths, ambiguousName)
      : undefined

   // Uneditable rewritable path field: plain preserved text + required C013
   if (otherPaths.length > 0 && chance(rng, 0.14)) {
      const targetPath = pick(rng, otherPaths)
      const uneditableKind = randInt(rng, 0, 4)
      b.append(`---${eol}`)
      if (uneditableKind === 0) {
         b.append(`# flow mapping note${eol}`)
         b.append(
            `{ ${quoteKey(rng, 'type')}: Table, ${quoteKey(rng, 'title')}: "${title}", ${quoteKey(rng, 'resource')}: ${JSON.stringify(targetPath)} } # flow comment${eol}`
         )
      } else if (uneditableKind === 1) {
         b.append(`  type: Table${eol}`)
         b.append(`  title: "${title}"${eol}`)
         b.append(`  resource: ${JSON.stringify(targetPath)}${eol}`)
         b.append(`  generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableKind === 2) {
         b.append(`type: Table${eol}`)
         b.append(`title: "${title}"${eol}`)
         b.append(`resource: &ref ${JSON.stringify(targetPath)}${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableKind === 3) {
         b.append(`type: Table${eol}`)
         b.append(`title: "${title}"${eol}`)
         b.append(`x-acme-ref: &ref ${JSON.stringify(targetPath)}${eol}`)
         b.append(`resource: *ref${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else {
         b.append(`type: Table${eol}`)
         b.append(`title: "${title}"${eol}`)
         b.append(`resource: |-${eol}`)
         b.append(`  ${targetPath}${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      }
      b.append(`---${eol}${eol}See [target](${targetPath}).${finalNewline ? eol : ''}`)
      return { ...b.build(), requiredFindings: ['C013'] }
   }

   // Uneditable content hash on a modified concept: plain preserved text + required C010
   if (withHashSpan && otherPaths.length > 0 && chance(rng, 0.16)) {
      const targetPath = pick(rng, otherPaths)
      const hashKey = contentHashKey()
      const dummyHash = 'sha256:0000000000000000000000000000000000000000000000000000000000000000'
      const uneditableHashKind = randInt(rng, 0, 5)
      b.append(`---${eol}`)
      if (uneditableHashKind === 0) {
         b.append(`type: Table${eol}title: "${title}"${eol}${hashKey}:${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableHashKind === 1) {
         b.append(`type: Table${eol}title: "${title}"${eol}${hashKey}: # empty hash${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableHashKind === 2) {
         b.append(`type: Table${eol}title: "${title}"${eol}${hashKey}: &ref "${dummyHash}"${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableHashKind === 3) {
         b.append(
            `type: Table${eol}title: "${title}"${eol}x-acme-ref: &ref "${dummyHash}"${eol}${hashKey}: *ref${eol}`
         )
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else if (uneditableHashKind === 4) {
         b.append(`type: Table${eol}title: "${title}"${eol}${hashKey}: |-${eol}  ${dummyHash}${eol}`)
         b.append(`generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      } else {
         b.append(`  type: Table${eol}  title: "${title}"${eol}`)
         b.append(`  generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`)
      }
      b.append(`---${eol}${eol}See [target](${targetPath}).${finalNewline ? eol : ''}`)
      return { ...b.build(), requiredFindings: ['C010'] }
   }

   b.append(`${fence}${eol}`)
   if (chance(rng, 0.35)) {
      b.append(`# concept frontmatter comment${eol}`)
   }
   b.append(`${quoteKey(rng, 'type')}: Table${eol}`)
   b.append(`${quoteKey(rng, 'title')}: "${title}"${chance(rng, 0.3) ? ' # title note' : ''}${eol}`)

   if (resourceTarget !== undefined) {
      b.append(`${quoteKey(rng, 'resource')}: `)
      appendYamlTargetScalar(b, rng, resourceTarget)
      b.append(`${chance(rng, 0.6) ? ' # resource note' : ''}${eol}`)
   }

   if (sourceTarget !== undefined) {
      b.append(`${quoteKey(rng, 'sources')}:${eol}`)
      b.append(`  - title: Src${eol}`)
      b.append(`    resource: `)
      appendYamlTargetScalar(b, rng, sourceTarget)
      b.append(`${chance(rng, 0.5) ? ' # source note' : ''}${eol}`)
   }

   if (chance(rng, 0.5)) {
      b.append(`${quoteKey(rng, 'x-acme-count')}: ${randInt(rng, 0, 100)}${eol}`)
   }
   if (chance(rng, 0.4)) {
      b.append(`${quoteKey(rng, 'x-acme-tags')}: [alpha, beta] # inline list${eol}`)
   }
   if (chance(rng, 0.4)) {
      b.append(`${quoteKey(rng, 'x-acme-nested')}:${eol}`)
      b.append(`  owner: team-a${eol}`)
      b.append(`  resource: not-a-path-field.sql${eol}`)
      b.append(`  meta: { level: ${randInt(rng, 1, 5)}, active: true }${eol}`)
   }
   if (chance(rng, 0.35)) {
      b.append(`"x-acme-\\"escaped\\"": "kept"${eol}`)
   }
   if (chance(rng, 0.3)) {
      b.append(`${quoteKey(rng, 'x-acme-empty')}: ${chance(rng, 0.5) ? 'null' : '~'}${eol}`)
   }
   if (chance(rng, 0.3)) {
      b.append(`${quoteKey(rng, 'x-acme-blank')}:${eol}`)
   }
   if (chance(rng, 0.3)) {
      b.append(`${quoteKey(rng, 'x-acme-blank-note')}: # empty scalar comment${eol}`)
   }
   if (chance(rng, 0.3)) {
      b.append(`x-acme-anchor: &ref "anchored"${eol}`)
      b.append(`x-acme-alias: *ref${eol}`)
   }
   b.append(
      `${quoteKey(rng, 'generated')}: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }${eol}`
   )
   if (withHashSpan) {
      b.addSpan('', 'hash')
   }
   b.append(`${fence}${eol}${eol}`)
   appendBody(b, rng, fileDir, sameDirNames, otherPaths, ambiguousName, eol, finalNewline)
   return b.build()
}

function generateBundle(seed: number, withHashSpan: boolean): GeneratedBundleInterface {
   const rng = mulberry32(seed)
   const files: Record<string, string> = {}
   const spansByFile: Record<string, ExpectedSpanInterface[]> = {}
   const requiredFindingsByFile: Record<string, string[]> = {}
   const dirPool = ['tables', 'guides']
   const dirCount = randInt(rng, 1, 2)
   const dirs = dirPool.slice(0, dirCount)
   const conceptCount = randInt(rng, 3, 6)

   const conceptsByDir = new Map<string, string[]>()
   for (const dir of dirs) {
      conceptsByDir.set(dir, [])
   }
   for (let i = 0; i < conceptCount; i += 1) {
      const dir = dirs[i % dirs.length]
      conceptsByDir.get(dir)!.push(`item-${i + 1}.md`)
   }

   const assetPath = 'references/schema.sql'
   files[assetPath] = 'SELECT 1;\n'
   spansByFile[assetPath] = []
   for (const specialAsset of NUMBER_OR_BOOL_ASSET_FILES) {
      files[specialAsset] = `asset ${specialAsset}\n`
      spansByFile[specialAsset] = []
   }

   // Ambiguous target fixture: shared.md exists at root AND in each sub-directory
   const ambiguousName = 'shared.md'
   files[ambiguousName] = '---\ntype: Note\ntitle: Root Shared\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\n---\n\nRoot shared.\n'
   spansByFile[ambiguousName] = withHashSpan
      ? [
           {
              start: files[ambiguousName].indexOf('\n---\n') + 1,
              end: files[ambiguousName].indexOf('\n---\n') + 1,
              kind: 'hash',
           },
        ]
      : []

   for (const dir of dirs) {
      const subShared = `${dir}/${ambiguousName}`
      files[subShared] = `---\ntype: Note\ntitle: ${dir} Shared\ngenerated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }\n---\n\nLocal shared.\n`
      spansByFile[subShared] = withHashSpan
         ? [
              {
                 start: files[subShared].indexOf('\n---\n') + 1,
                 end: files[subShared].indexOf('\n---\n') + 1,
                 kind: 'hash',
              },
           ]
         : []
   }

   const allConceptPaths: string[] = []
   for (const [dir, names] of conceptsByDir.entries()) {
      for (const name of names) {
         allConceptPaths.push(`${dir}/${name}`)
      }
   }

   const rootOptions = {
      title: chance(rng, 0.4) ? pick(rng, NUMBER_OR_BOOL_STRINGS) : `Acme ${seed}`,
      description: chance(rng, 0.3) ? pick(rng, NUMBER_OR_BOOL_STRINGS) : `Bundle ${seed}.`,
      license: 'CC-BY-4.0',
   }

   // Sub-directory indexes (build first so we know their title/description for root parent-bullet spans)
   const subIndexMeta = new Map<string, { title?: string; description?: string }>()
   for (const dir of dirs) {
      const subEol = chance(rng, 0.35) ? '\r\n' : '\n'
      const subBom = chance(rng, 0.15) ? '\ufeff' : ''
      const subFinalNewline = chance(rng, 0.8)
      const names = conceptsByDir.get(dir)!
      const subLines = [`# ${dir}`, '', ...names.map((n) => `* [${n}](${n})`), '']
      const subBodyRaw = subLines.join(subEol)
      const subBody = subFinalNewline ? subBodyRaw : subBodyRaw.replace(/(?:\r?\n)+$/, '')

      const b = new SpanBuilder()
      const subKind = randInt(rng, 0, 5)
      if (subKind === 0) {
         b.append(`${subBom}${subBody}`)
      } else if (subKind === 1) {
         b.append(`${subBom}---${subEol}title: [unclosed${subEol}---${subEol}${subEol}${subBody}`)
      } else if (subKind === 2) {
         b.append(
            `${subBom}---${subEol}title: ${dir}${subEol}x-acme-owner: team${subEol}---${subEol}${subEol}`
         )
         b.append(subBody)
         requiredFindingsByFile[`${dir}/index.md`] = ['C009']
      } else {
         const subFence = chance(rng, 0.06) ? '--- ' : '---'
         const subTitle = dir.toUpperCase()
         const hasDesc = chance(rng, 0.6)
         const subDesc = hasDesc ? `All ${dir}.` : undefined
         const subFmLines = [`${quoteKey(rng, 'title')}: "${subTitle}"`]
         if (subDesc !== undefined) {
            subFmLines.push(`${quoteKey(rng, 'description')}: "${subDesc}"`)
         }
         const hasMovableMeta = subFence === '---'
         b.addSpan(
            `${subBom}${subFence}${subEol}${subFmLines.join(subEol)}${subEol}${subFence}${subEol}${subEol}`,
            'strip',
            hasMovableMeta ? { hasMovableMeta: true } : undefined
         )
         b.append(subBody)
         if (hasMovableMeta) {
            subIndexMeta.set(dir, { title: subTitle, description: subDesc })
         }
      }
      const built = b.build()
      files[`${dir}/index.md`] = built.text
      spansByFile[`${dir}/index.md`] = built.spans
   }

   // Root index.md
   const rootBuilder = new SpanBuilder()
   const rootEol = chance(rng, 0.3) ? '\r\n' : '\n'
   const rootBom = chance(rng, 0.15) ? '\ufeff' : ''
   const rootKind = randInt(rng, 0, 7)

   rootBuilder.append(rootBom)
   if (rootKind === 0) {
      // Malformed root frontmatter
      rootBuilder.append(`---${rootEol}title: [unclosed${rootEol}---${rootEol}${rootEol}`)
   } else if (rootKind === 1) {
      // Flow-mapping root frontmatter (triggers C010)
      rootBuilder.append(
         `---${rootEol}{ okf_version: "0.2", title: ${JSON.stringify(rootOptions.title)} } # flow${rootEol}---${rootEol}${rootEol}`
      )
      requiredFindingsByFile['index.md'] = ['C010']
   } else if (rootKind === 2) {
      // Indented root mapping (triggers C010)
      rootBuilder.append(
         `---${rootEol}  okf_version: "0.2"${rootEol}  title: "Old Title"${rootEol}  description: "Old desc."${rootEol}  license: CC-BY-4.0${rootEol}---${rootEol}${rootEol}`
      )
      requiredFindingsByFile['index.md'] = ['C010']
   } else if (rootKind === 3) {
      // Uneditable root scalar (empty, anchor, alias, or block scalar -> triggers C010)
      const uneditableRootKind = randInt(rng, 0, 4)
      rootBuilder.append(`---${rootEol}okf_version: "0.2"${rootEol}`)
      if (uneditableRootKind === 0) {
         rootBuilder.append(`title:${rootEol}`)
      } else if (uneditableRootKind === 1) {
         rootBuilder.append(`title: # empty title${rootEol}`)
      } else if (uneditableRootKind === 2) {
         rootBuilder.append(`title: &ref "Old Title"${rootEol}`)
      } else if (uneditableRootKind === 3) {
         rootBuilder.append(`x-acme-ref: &ref "Old Title"${rootEol}title: *ref${rootEol}`)
      } else {
         rootBuilder.append(`title: |-${rootEol}  Old Title${rootEol}`)
      }
      rootBuilder.append(`description: "Old desc."${rootEol}license: CC-BY-4.0${rootEol}---${rootEol}${rootEol}`)
      requiredFindingsByFile['index.md'] = ['C010']
   } else if (rootKind === 4 || rootKind === 5) {
      // Valid block frontmatter (with or without okf_version)
      rootBuilder.append(`---${rootEol}`)
      if (rootKind === 4) {
         const verStyle = randInt(rng, 0, 2)
         const verRaw = verStyle === 0 ? '"0.2"' : verStyle === 1 ? "'0.2'" : '0.2'
         rootBuilder.append(`${quoteKey(rng, 'okf_version')}: `)
         rootBuilder.addSpan(verRaw, 'root-version')
         rootBuilder.append(`${chance(rng, 0.5) ? ' # spec version' : ''}${rootEol}`)
      } else {
         rootBuilder.addSpan('', 'root-version')
      }
      if (chance(rng, 0.6)) {
         const titleStyle = randInt(rng, 0, 2)
         const oldTitle = titleStyle === 0 ? 'Old Title' : titleStyle === 1 ? "'Old Title'" : '"Old Title"'
         rootBuilder.append(`${quoteKey(rng, 'title')}: `)
         rootBuilder.addSpan(oldTitle, 'root-meta', { expectedValue: rootOptions.title })
         rootBuilder.append(`${chance(rng, 0.4) ? ' # title' : ''}${rootEol}`)
      } else {
         rootBuilder.append(
            `${quoteKey(rng, 'title')}: ${JSON.stringify(rootOptions.title)}${chance(rng, 0.4) ? ' # title' : ''}${rootEol}`
         )
      }
      if (chance(rng, 0.5)) {
         const descStyle = randInt(rng, 0, 2)
         const oldDesc = descStyle === 0 ? 'Old desc.' : descStyle === 1 ? "'Old desc.'" : '"Old desc."'
         rootBuilder.append(`${quoteKey(rng, 'description')}: `)
         rootBuilder.addSpan(oldDesc, 'root-meta', { expectedValue: rootOptions.description })
         rootBuilder.append(rootEol)
      } else {
         rootBuilder.append(`${quoteKey(rng, 'description')}: ${JSON.stringify(rootOptions.description)}${rootEol}`)
      }
      rootBuilder.append(`${quoteKey(rng, 'license')}: ${rootOptions.license}${rootEol}`)
      if (chance(rng, 0.6)) {
         rootBuilder.append(`x-acme-custom: ${randInt(rng, 1, 50)} # custom root key${rootEol}`)
         rootBuilder.append(`"x-acme-\\"quoted\\"": "root-val"${rootEol}`)
      }
      if (chance(rng, 0.3)) {
         rootBuilder.append(`x-acme-blank:${rootEol}x-acme-blank-note: # empty${rootEol}`)
      }
      if (chance(rng, 0.3)) {
         rootBuilder.append(`x-acme-anchor: &ref "root-anchored"${rootEol}x-acme-alias: *ref${rootEol}`)
      }
      rootBuilder.append(`---${rootEol}${rootEol}`)
   } else {
      // No frontmatter
      rootBuilder.addSpan('', 'root-version')
   }

   rootBuilder.append(`# Contents${rootEol}${rootEol}`)
   if (chance(rng, 0.5)) {
      rootBuilder.append(`* [Schema](`)
      rootBuilder.addSpan(assetPath, 'target', { intended: assetPath })
      rootBuilder.append(`) - Custom root bullet${rootEol}`)
   }

   const omittedDirs: string[] = []
   for (const dir of dirs) {
      const bulletStyle = randInt(rng, 0, 3)
      const moved = subIndexMeta.get(dir)
      const expectedLine = moved
         ? `* [${moved.title ?? dir}](${dir}/)${moved.description ? ` - ${moved.description}` : ''}`
         : undefined

      if (bulletStyle === 0) {
         if (expectedLine !== undefined) {
            rootBuilder.addSpan(`* [${dir}](${dir}/)`, 'parent-bullet', {
               expectedBullet: expectedLine,
               subIndexFile: `${dir}/index.md`,
            })
            rootBuilder.append(rootEol)
         } else {
            rootBuilder.append(`* [${dir}](${dir}/)${rootEol}`)
         }
      } else if (bulletStyle === 1) {
         rootBuilder.append(`* [${dir}](${dir}/) - Custom note with [link](`)
         rootBuilder.addSpan(assetPath, 'target', { intended: assetPath })
         rootBuilder.append(`)${rootEol}`)
      } else if (bulletStyle === 2) {
         rootBuilder.append(`* [${dir}](${dir}/)${rootEol}`)
         rootBuilder.append(`* [${dir}](${dir}/index.md)${rootEol}`)
      } else if (expectedLine !== undefined) {
         omittedDirs.push(dir)
      }
   }
   rootBuilder.append(rootEol)

   // Zero-width spans at EOF for any omitted sub-directory bullets that may be appended in sorted order
   for (const dir of [...omittedDirs].sort()) {
      const moved = subIndexMeta.get(dir)!
      const expectedLine = `* [${moved.title ?? dir}](${dir}/)${moved.description ? ` - ${moved.description}` : ''}${rootEol}`
      rootBuilder.addSpan('', 'parent-bullet', {
         expectedBullet: expectedLine,
         subIndexFile: `${dir}/index.md`,
      })
   }

   const rootBuilt = rootBuilder.build()
   files['index.md'] = rootBuilt.text
   spansByFile['index.md'] = rootBuilt.spans

   // Concept files
   for (const [dir, names] of conceptsByDir.entries()) {
      for (const name of names) {
         const path = `${dir}/${name}`
         const sameDirNames = names.filter((n) => n !== name)
         const otherPaths = [
            assetPath,
            ...NUMBER_OR_BOOL_ASSET_FILES,
            ...allConceptPaths.filter((p) => !p.startsWith(`${dir}/`)),
         ]
         const concept = generateConceptFile(
            rng,
            `Title ${name}`,
            dir,
            sameDirNames,
            otherPaths,
            ambiguousName,
            withHashSpan
         )
         files[path] = concept.text
         spansByFile[path] = concept.spans
         if (concept.requiredFindings && concept.requiredFindings.length > 0) {
            requiredFindingsByFile[path] = concept.requiredFindings
         }
      }
   }

   // Optional log.md
   if (chance(rng, 0.5)) {
      const logEol = chance(rng, 0.35) ? '\r\n' : '\n'
      const logBom = chance(rng, 0.15) ? '\ufeff' : ''
      const logFinalNewline = chance(rng, 0.8)
      const logBodyRaw = ['# Log', '', '## 2026-06-20', '* Initial.', ''].join(logEol)
      const logBody = logFinalNewline ? logBodyRaw : logBodyRaw.replace(/(?:\r?\n)+$/, '')
      const logKind = randInt(rng, 0, 3)
      const b = new SpanBuilder()
      if (logKind === 0) {
         b.append(`${logBom}${logBody}`)
      } else if (logKind === 1) {
         b.append(`${logBom}---${logEol}title: [unclosed${logEol}---${logEol}${logEol}${logBody}`)
      } else {
         const logFence = chance(rng, 0.06) ? '--- ' : '---'
         b.addSpan(
            `${logBom}${logFence}${logEol}title: Log${logEol}${logFence}${logEol}${logEol}`,
            'strip'
         )
         b.append(logBody)
      }
      const built = b.build()
      files['log.md'] = built.text
      spansByFile['log.md'] = built.spans
   }

   return { files, spansByFile, requiredFindingsByFile, rootOptions }
}

function fail(seed: number, message: string): never {
   throw new Error(`[seed ${seed}] ${message}`)
}

function extractSpanReplacements(
   path: string,
   before: string,
   after: string,
   spans: ExpectedSpanInterface[]
): { replacements: string[] } | { error: string } {
   if (spans.length === 0) {
      if (after !== before) {
         const offset = firstDiffOffset(before, after)
         return {
            error: `P-SPANS failed on ${path} (first diff at offset ${offset}): file has no editable spans but changed`,
         }
      }
      return { replacements: [] }
   }

   const outsides: string[] = []
   let prevEnd = 0
   for (const span of spans) {
      outsides.push(before.slice(prevEnd, span.start))
      prevEnd = span.end
   }
   outsides.push(before.slice(prevEnd))

   const replacements: string[] = []
   const firstOutside = outsides[0]
   if (!after.startsWith(firstOutside)) {
      const offset = firstDiffOffset(firstOutside, after)
      return {
         error: `P-SPANS failed on ${path} (first diff at offset ${offset}): prefix outside0 was modified`,
      }
   }

   let pos = firstOutside.length
   const lastOutside = outsides[outsides.length - 1]
   const tailStart = after.length - lastOutside.length
   if (tailStart < pos || after.slice(tailStart) !== lastOutside) {
      const offset =
         tailStart < pos ? pos : tailStart + firstDiffOffset(lastOutside, after.slice(tailStart))
      return {
         error: `P-SPANS failed on ${path} (first diff at offset ${offset}): suffix outside${spans.length} was modified`,
      }
   }

   for (let i = 1; i < outsides.length - 1; i += 1) {
      const outside = outsides[i]
      if (outside === '') {
         // Adjacent zero-width spans (e.g. multiple appended parent-bullets at EOF)
         const nextSpan = spans[i - 1]
         if (
            nextSpan.kind === 'parent-bullet' &&
            nextSpan.expectedBullet &&
            after.startsWith(nextSpan.expectedBullet, pos)
         ) {
            replacements.push(nextSpan.expectedBullet)
            pos += nextSpan.expectedBullet.length
         } else {
            replacements.push('')
         }
         continue
      }
      const found = after.indexOf(outside, pos)
      if (found < 0 || found > tailStart) {
         return {
            error: `P-SPANS failed on ${path} (first diff at offset ${pos}): outside${i} was not preserved byte for byte`,
         }
      }
      replacements.push(after.slice(pos, found))
      pos = found + outside.length
   }

   replacements.push(after.slice(pos, tailStart))
   return { replacements }
}

function checkFile(
   path: string,
   original: string,
   spans: ExpectedSpanInterface[],
   converted: string,
   findings: OkfFindingInterface[],
   context: CheckFileContextInterface
): string | undefined {
   const fileFindings = findings.filter((f) => f.file === path)

   if (context.requiredFindings) {
      for (const code of context.requiredFindings) {
         if (!fileFindings.some((f) => f.code === code)) {
            return `P-SPANS failed on ${path}: missing required finding ${code}`
         }
      }
   }

   const refusal = fileFindings.find(
      (f) => f.code === 'C006' || f.code === 'C010' || f.code === 'C013'
   )
   if (refusal !== undefined) {
      if (converted !== original) {
         const offset = firstDiffOffset(original, converted)
         return `P-SPANS failed on ${path} (first diff at offset ${offset}): file refused with ${refusal.code} must be unchanged byte for byte`
      }
      return undefined
   }

   const extracted = extractSpanReplacements(path, original, converted, spans)
   if ('error' in extracted) {
      return extracted.error
   }
   const { replacements } = extracted
   const dir = bundleDirname(path)

   for (let i = 0; i < spans.length; i += 1) {
      const span = spans[i]
      const orig = original.slice(span.start, span.end)
      const actual = replacements[i]

      if (span.kind === 'target') {
         if (actual === orig) {
            if (!orig.startsWith('#') && !SCHEME_RE.test(orig)) {
               const v03 = resolveBundleValue(dir, orig)
               const v03Path = v03.kind === 'bundle' ? v03.path : null
               const differs = span.intended === null || v03Path !== span.intended
               if (differs) {
                  const hasFinding = fileFindings.some(
                     (f) =>
                        f.code === 'C001' ||
                        f.code === 'C007' ||
                        f.code === 'C010' ||
                        f.code === 'C012' ||
                        f.code === 'C013'
                  )
                  if (!hasFinding) {
                     return `P-SPANS failed on ${path} (offset ${span.start}): kept target '${orig}' resolves to '${v03Path}' != intended '${span.intended}' without C001/C007/C010/C012/C013`
                  }
               }
            }
            continue
         }

         if (!actual.startsWith('/')) {
            return `P-SPANS failed on ${path} (offset ${span.start}): rewritten target '${actual}' does not start with '/'`
         }
         const origSuffixAt = orig.search(/[#?]/)
         const origSuffix = origSuffixAt < 0 ? '' : orig.slice(origSuffixAt)
         const actualSuffixAt = actual.search(/[#?]/)
         const actualSuffix = actualSuffixAt < 0 ? '' : actual.slice(actualSuffixAt)
         if (actualSuffix !== origSuffix) {
            return `P-SPANS failed on ${path} (offset ${span.start}): suffix '${actualSuffix}' != original '${origSuffix}'`
         }
         const resolved = resolveBundleValue('', actual)
         if (resolved.kind !== 'bundle' || resolved.path !== span.intended) {
            return `P-SPANS failed on ${path} (offset ${span.start}): rewritten target '${actual}' resolves to '${resolved.kind === 'bundle' ? resolved.path : 'external'}' != intended '${span.intended}'`
         }
      } else if (span.kind === 'strip') {
         if (actual === '') {
            if (span.hasMovableMeta) {
               const parentDir = bundleDirname(dir)
               const parentIndex = parentDir === '' ? 'index.md' : `${parentDir}/index.md`
               const parentSpans = context.allSpans.get(parentIndex) ?? []
               const bulletIdx = parentSpans.findIndex(
                  (s) => s.kind === 'parent-bullet' && s.subIndexFile === path
               )
               if (bulletIdx < 0) {
                  return `P-SPANS failed on ${path} (offset ${span.start}): stripped sub-index with movable metadata has no parent-bullet span in ${parentIndex}`
               }
               const bulletSpan = parentSpans[bulletIdx]
               if (bulletSpan.expectedBullet === undefined) {
                  return `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet span in ${parentIndex} has no expectedBullet`
               }
               const parentConverted = context.convertedFiles.get(parentIndex)
               if (parentConverted === undefined) {
                  return `P-SPANS failed on ${path} (offset ${span.start}): parent index ${parentIndex} is missing from convertedFiles`
               }
               if (context.originalFiles?.has(parentIndex)) {
                  const parentOriginal = context.originalFiles.get(parentIndex)!
                  const parentExtracted = extractSpanReplacements(
                     parentIndex,
                     parentOriginal,
                     parentConverted,
                     parentSpans
                  )
                  if ('error' in parentExtracted) {
                     return `P-SPANS failed on ${path} (offset ${span.start}): parent index ${parentIndex} failed span extraction (${parentExtracted.error})`
                  }
                  const actualBullet = parentExtracted.replacements[bulletIdx]
                  if (actualBullet !== bulletSpan.expectedBullet) {
                     return `P-SPANS failed on ${path} (offset ${span.start}): parent bullet in ${parentIndex} is '${actualBullet}' != expected '${bulletSpan.expectedBullet}'`
                  }
               } else {
                  const expectedLine = bulletSpan.expectedBullet.replace(/\r?\n$/, '')
                  const hasLine = parentConverted
                     .split('\n')
                     .some((line) => line.replace(/\r$/, '') === expectedLine)
                  if (!hasLine) {
                     return `P-SPANS failed on ${path} (offset ${span.start}): parent index ${parentIndex} does not contain expected bullet '${expectedLine}'`
                  }
               }
            }
            continue
         }
         if (actual === orig) {
            const hasFinding =
               fileFindings.some(
                  (f) => f.code === 'C006' || f.code === 'C008' || f.code === 'C011'
               ) ||
               findings.some((f) => f.file === 'index.md' && (f.code === 'C006' || f.code === 'C010'))
            if (!hasFinding) {
               return `P-SPANS failed on ${path} (offset ${span.start}): strip span kept without C006/C008/C011`
            }
            continue
         }
         return `P-SPANS failed on ${path} (offset ${span.start}): strip span had unexpected replacement '${actual}'`
      } else if (span.kind === 'root-version') {
         const hasC010 = fileFindings.some((f) => f.code === 'C010')
         if (hasC010) {
            if (actual !== orig) {
               return `P-SPANS failed on ${path} (offset ${span.start}): root-version changed despite C010`
            }
            continue
         }
         const bom = original.startsWith('\ufeff') ? '\ufeff' : ''
         const eol = original.includes('\r\n') ? '\r\n' : '\n'
         if (orig !== '') {
            const expected = orig.startsWith("'") ? "'0.3'" : '"0.3"'
            if (actual !== expected) {
               return `P-SPANS failed on ${path} (offset ${span.start}): root-version '${actual}' != expected '${expected}'`
            }
         } else if (span.start > bom.length) {
            const expected = `okf_version: "0.3"${eol}`
            if (actual !== expected) {
               return `P-SPANS failed on ${path} (offset ${span.start}): inserted root-version line was '${actual}' != expected '${expected}'`
            }
         } else {
            const rest = original.slice(bom.length)
            const sep = rest === '' || rest.startsWith('\n') || rest.startsWith('\r\n') ? '' : eol
            const fmLines = ['okf_version: "0.3"']
            if (context.rootOptions) {
               for (const key of ['title', 'description', 'license'] as const) {
                  const value = context.rootOptions[key]
                  if (value !== undefined && value !== '') {
                     fmLines.push(`${key}: ${JSON.stringify(value)}`)
                  }
               }
            }
            const expected = `---${eol}${fmLines.join(eol)}${eol}---${eol}${sep}`
            if (actual !== expected) {
               return `P-SPANS failed on ${path} (offset ${span.start}): inserted root frontmatter block was '${actual}' != expected '${expected}'`
            }
         }
      } else if (span.kind === 'root-meta') {
         const hasC010 = fileFindings.some((f) => f.code === 'C010')
         if (hasC010) {
            if (actual !== orig) {
               return `P-SPANS failed on ${path} (offset ${span.start}): root-meta changed despite C010`
            }
            continue
         }
         const expectedValue = span.expectedValue!
         let expected: string
         if (orig.startsWith("'") && !expectedValue.includes("'")) {
            expected = `'${expectedValue}'`
         } else if (
            !orig.startsWith('"') &&
            !orig.startsWith("'") &&
            readsBackAsPlainString(expectedValue)
         ) {
            expected = expectedValue
         } else {
            expected = JSON.stringify(expectedValue)
         }
         if (actual !== expected) {
            return `P-SPANS failed on ${path} (offset ${span.start}): root-meta '${actual}' != expected '${expected}'`
         }
      } else if (span.kind === 'hash') {
         if (actual === '') {
            continue
         }
         if (!context.hashEnabled) {
            return `P-SPANS failed on ${path} (offset ${span.start}): unexpected hash line when contentHash is false`
         }
         const hashRe = new RegExp(`^${contentHashKey()}: "sha256:[0-9a-f]{64}"\\r?\\n$`)
         if (!hashRe.test(actual)) {
            return `P-SPANS failed on ${path} (offset ${span.start}): unexpected hash insertion '${actual}'`
         }
      } else if (span.kind === 'parent-bullet') {
         if (actual === orig) {
            continue
         }
         if (actual !== span.expectedBullet) {
            return `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet '${actual}' != expected '${span.expectedBullet}'`
         }
         if (span.subIndexFile !== undefined) {
            const subConverted = context.convertedFiles.get(span.subIndexFile)
            const subSpans = context.allSpans.get(span.subIndexFile) ?? []
            const subStripIdx = subSpans.findIndex((s) => s.kind === 'strip')
            if (subConverted === undefined || subStripIdx < 0) {
               return `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet changed but ${span.subIndexFile} has no strip span`
            }
            const subOriginal = context.originalFiles?.get(span.subIndexFile)
            if (subOriginal !== undefined) {
               const subExtracted = extractSpanReplacements(
                  span.subIndexFile,
                  subOriginal,
                  subConverted,
                  subSpans
               )
               if ('error' in subExtracted) {
                  return `P-SPANS failed on ${path} (offset ${span.start}): sub-index ${span.subIndexFile} failed span extraction (${subExtracted.error})`
               }
               if (subExtracted.replacements[subStripIdx] !== '') {
                  return `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet changed while ${span.subIndexFile} strip span was kept`
               }
            } else if (FRONTMATTER_START_RE.test(subConverted)) {
               return `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet changed while ${span.subIndexFile} strip span was kept`
            }
         }
      }
   }

   return undefined
}

async function runOracleSuite(
   seedStart: number,
   seedEnd: number,
   ctx: OkfActionContextInterface,
   hashEnabled: boolean
): Promise<void> {
   for (let seed = seedStart; seed <= seedEnd; seed += 1) {
      const { files, spansByFile, requiredFindingsByFile, rootOptions } = generateBundle(
         seed,
         hashEnabled
      )
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3', root: rootOptions }, ctx)
      const changeMap = new Map(plan.changes.map((c) => [c.path, c]))

      // P1: plan never lists a file whose after === before
      for (const change of plan.changes) {
         if (change.after === change.before) {
            fail(seed, `P1 failed: ${change.path} is listed in plan.changes with after === before`)
         }
      }

      const allSpans = new Map<string, ExpectedSpanInterface[]>(Object.entries(spansByFile))
      const originalFiles = new Map<string, string>(Object.entries(files))
      const convertedFiles = new Map<string, string>()
      for (const [path, before] of Object.entries(files)) {
         const change = changeMap.get(path)
         const after = change ? change.after : before
         if (after === null) {
            fail(seed, `unexpected deletion of ${path}`)
         }
         convertedFiles.set(path, after)
      }

      for (const [path, before] of Object.entries(files)) {
         const change = changeMap.get(path)
         const after = convertedFiles.get(path)!

         // P5: file starting with a frontmatter fence rejected by v0.3 parser -> unchanged + C006
         if (path.endsWith('.md') && FRONTMATTER_START_RE.test(before)) {
            let parserRejected = false
            try {
               okfV0_3.parse(before)
            } catch (error) {
               if (error instanceof OkfFormatError) {
                  parserRejected = true
               } else {
                  throw error
               }
            }
            if (parserRejected) {
               if (change !== undefined) {
                  fail(seed, `P5 failed: malformed ${path} appears in plan.changes`)
               }
               const hasC006 = plan.findings.some((f) => f.code === 'C006' && f.file === path)
               if (!hasC006) {
                  fail(seed, `P5 failed: malformed ${path} has no C006 finding`)
               }
               continue
            }
         }

         // P-SPANS: every file (including root index.md) preserves every byte outside recorded spans
         const violation = checkFile(path, before, spansByFile[path] ?? [], after, plan.findings, {
            hashEnabled,
            allSpans,
            convertedFiles,
            originalFiles,
            requiredFindings: requiredFindingsByFile[path],
            rootOptions,
         })
         if (violation !== undefined) {
            fail(seed, violation)
         }
      }

      // P6: converting the applied result again gives an empty plan
      const hasBlocking = plan.findings.some((f) => f.code === 'C006' || f.code === 'C010')
      if (!hasBlocking) {
         const targetFs = new MemoryBundleFileSystem(files)
         await OkfContent.applyPlan(targetFs, plan)
         const secondPlan = await OkfContent.convert(targetFs, { to: '0.3' }, ctx)
         if (secondPlan.changes.length !== 0 || secondPlan.findings.length !== 0) {
            fail(
               seed,
               `P6 failed: second conversion returned ${secondPlan.changes.length} changes and ${secondPlan.findings.length} findings`
            )
         }
      }
   }
}

function isParserRejected(path: string, text: string): boolean {
   if (!path.endsWith('.md') || !FRONTMATTER_START_RE.test(text)) {
      return false
   }
   try {
      okfV0_3.parse(text)
      return false
   } catch (error) {
      if (error instanceof OkfFormatError) {
         return true
      }
      throw error
   }
}

function findMutationSeed(): number {
   for (let seed = 1; seed <= 5000; seed += 1) {
      const bundle = generateBundle(seed, false)
      const hasUnmovable = Object.values(bundle.requiredFindingsByFile).some((codes) =>
         codes.includes('C009')
      )
      const rootSpans = bundle.spansByFile['index.md'] ?? []
      const rootText = bundle.files['index.md'] ?? ''
      const rootBomLen = rootText.startsWith('\ufeff') ? 1 : 0
      const hasInsertedRootBlock = rootSpans.some(
         (s) => s.kind === 'root-version' && s.start === s.end && s.start === rootBomLen
      )
      const hasStrippableSub = rootSpans.some(
         (s) => s.kind === 'parent-bullet' && s.subIndexFile !== undefined
      )
      if (!hasUnmovable || !hasInsertedRootBlock || !hasStrippableSub) {
         continue
      }
      const hasMalformed = Object.entries(bundle.files).some(([p, text]) =>
         isParserRejected(p, text)
      )
      if (!hasMalformed) {
         return seed
      }
   }
   throw new Error('Could not find a seed matching all oracle mutation preconditions')
}

describe('0.2 -> 0.3 preservation oracle (seeds 1..300)', () => {
   it('satisfies P-SPANS, P5, and P6 across 300 randomised bundles', async () => {
      await runOracleSuite(1, 300, CTX, false)
   })

   it('satisfies P-SPANS with content hash enabled across seeds 1..30', async () => {
      await runOracleSuite(1, 30, CTX_WITH_HASH, true)
   })
})

describe('oracle mutations', () => {
   it('accepts the real conversion and rejects all three oracle blind-spot mutations', async () => {
      const seed = findMutationSeed()
      const bundle = generateBundle(seed, false)
      const fs = new MemoryBundleFileSystem(bundle.files)
      const plan = await OkfContent.convert(fs, { to: '0.3', root: bundle.rootOptions }, CTX)
      const changeMap = new Map(plan.changes.map((c) => [c.path, c]))

      const allSpans = new Map<string, ExpectedSpanInterface[]>(Object.entries(bundle.spansByFile))
      const originalFiles = new Map<string, string>(Object.entries(bundle.files))
      const convertedFiles = new Map<string, string>()
      for (const [path, before] of Object.entries(bundle.files)) {
         const change = changeMap.get(path)
         convertedFiles.set(path, change && change.after !== null ? change.after : before)
      }

      // Real conversion must pass checkFile for every file in the bundle
      for (const [path, before] of Object.entries(bundle.files)) {
         const violation = checkFile(
            path,
            before,
            bundle.spansByFile[path] ?? [],
            convertedFiles.get(path)!,
            plan.findings,
            {
               hashEnabled: false,
               allSpans,
               convertedFiles,
               originalFiles,
               requiredFindings: bundle.requiredFindingsByFile[path],
               rootOptions: bundle.rootOptions,
            }
         )
         expect(violation).toBeUndefined()
      }

      // Mutation 1: sub-index with x-acme-owner stripped of its whole frontmatter
      const unmovablePath = Object.entries(bundle.requiredFindingsByFile).find(([, codes]) =>
         codes.includes('C009')
      )![0]
      const unmovableOriginal = bundle.files[unmovablePath]
      const strippedUnmovable = unmovableOriginal.replace(/^\ufeff?---[\s\S]*?---(?:\r?\n)+/, '')
      expect(strippedUnmovable).not.toBe(unmovableOriginal)
      const mutation1 = checkFile(
         unmovablePath,
         unmovableOriginal,
         bundle.spansByFile[unmovablePath] ?? [],
         strippedUnmovable,
         plan.findings,
         {
            hashEnabled: false,
            allSpans,
            convertedFiles,
            originalFiles,
            requiredFindings: bundle.requiredFindingsByFile[unmovablePath],
            rootOptions: bundle.rootOptions,
         }
      )
      expect(mutation1).toBeDefined()

      // Mutation 2: sub-index stripped while the parent bullet is left unchanged
      const rootSpans = bundle.spansByFile['index.md'] ?? []
      const bulletSpan = rootSpans.find(
         (s) => s.kind === 'parent-bullet' && s.subIndexFile !== undefined
      )!
      const strippablePath = bulletSpan.subIndexFile!
      const origBullet = bundle.files['index.md'].slice(bulletSpan.start, bulletSpan.end)
      const realRootConverted = convertedFiles.get('index.md')!
      const unchangedBulletRoot = realRootConverted.replace(bulletSpan.expectedBullet!, origBullet)
      expect(unchangedBulletRoot).not.toBe(realRootConverted)
      const mutatedConvertedFiles = new Map(convertedFiles)
      mutatedConvertedFiles.set('index.md', unchangedBulletRoot)
      const mutation2 = checkFile(
         strippablePath,
         bundle.files[strippablePath],
         bundle.spansByFile[strippablePath] ?? [],
         convertedFiles.get(strippablePath)!,
         plan.findings,
         {
            hashEnabled: false,
            allSpans,
            convertedFiles: mutatedConvertedFiles,
            originalFiles,
            requiredFindings: bundle.requiredFindingsByFile[strippablePath],
            rootOptions: bundle.rootOptions,
         }
      )
      expect(mutation2).toBeDefined()

      // Mutation 3: root frontmatter block inserted without its closing fence
      const rootEol = bundle.files['index.md'].includes('\r\n') ? '\r\n' : '\n'
      const closingFence = `${rootEol}---${rootEol}`
      const closingAt = realRootConverted.indexOf(closingFence)
      expect(closingAt).toBeGreaterThan(0)
      const rootWithoutClosingFence =
         realRootConverted.slice(0, closingAt) +
         rootEol +
         realRootConverted.slice(closingAt + closingFence.length)
      const mutation3 = checkFile(
         'index.md',
         bundle.files['index.md'],
         rootSpans,
         rootWithoutClosingFence,
         plan.findings,
         {
            hashEnabled: false,
            allSpans,
            convertedFiles,
            originalFiles,
            requiredFindings: bundle.requiredFindingsByFile['index.md'],
            rootOptions: bundle.rootOptions,
         }
      )
      expect(mutation3).toBeDefined()
   })

   it('rejects a C010 refused root whose body link was rewritten to /...', async () => {
      const rootBuilder = new SpanBuilder()
      rootBuilder.append(
         '---\nokf_version: "0.2"\ntitle: &a Acme\ndescription: Desc.\nlicense: CC-BY-4.0\n---\n\n# Contents\n\nSee [a]('
      )
      rootBuilder.addSpan('tables/a.md', 'target', { intended: 'tables/a.md' })
      rootBuilder.append(').\n')
      const root = rootBuilder.build()

      const files: Record<string, string> = {
         'index.md': root.text,
         'tables/a.md': [
            '---',
            'type: Table',
            'title: A',
            'generated: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }',
            '---',
            '',
            'Table A.',
            '',
         ].join('\n'),
      }
      const rootOptions = { title: 'New Acme', description: 'Desc.', license: 'CC-BY-4.0' }
      const plan = await OkfContent.convert(
         new MemoryBundleFileSystem(files),
         { to: '0.3', root: rootOptions },
         CTX
      )

      expect(plan.findings.some((f) => f.code === 'C010' && f.file === 'index.md')).toBe(true)
      expect(plan.changes.find((c) => c.path === 'index.md')).toBeUndefined()

      const allSpans = new Map<string, ExpectedSpanInterface[]>([['index.md', root.spans]])
      const originalFiles = new Map<string, string>(Object.entries(files))
      const convertedFiles = new Map<string, string>(Object.entries(files))

      const realViolation = checkFile('index.md', root.text, root.spans, root.text, plan.findings, {
         hashEnabled: false,
         allSpans,
         convertedFiles,
         originalFiles,
         requiredFindings: ['C010'],
         rootOptions,
      })
      expect(realViolation).toBeUndefined()

      const mutatedRoot = root.text.replace('[a](tables/a.md)', '[a](/tables/a.md)')
      expect(mutatedRoot).not.toBe(root.text)
      const mutatedConvertedFiles = new Map(convertedFiles)
      mutatedConvertedFiles.set('index.md', mutatedRoot)
      const mutationViolation = checkFile(
         'index.md',
         root.text,
         root.spans,
         mutatedRoot,
         plan.findings,
         {
            hashEnabled: false,
            allSpans,
            convertedFiles: mutatedConvertedFiles,
            originalFiles,
            requiredFindings: ['C010'],
            rootOptions,
         }
      )
      expect(mutationViolation).toBeDefined()
   })
})
