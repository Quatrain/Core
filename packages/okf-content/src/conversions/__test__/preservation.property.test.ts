/**
 * @quatrain/okf-content - Preservation property tests for 0.2 -> 0.3 conversion
 * @description Span-recording oracle (P-SPANS, P5, P6) across 300 randomised bundles
 * @license AGPL-3.0-only
 */

import { OkfFormatError } from '@quatrain/okf'
import {
   bundleDirname,
   contentHashKey,
   MemoryBundleFileSystem,
   OkfActionContextInterface,
   OkfContent,
   OkfPlanInterface,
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
const YAML_PLAIN_UNSAFE_START_RE = /^[-?:,\[\]{}#&*!|>'"%@` ]/

interface ExpectedSpanInterface {
   start: number
   end: number
   kind: 'target' | 'strip' | 'root-version' | 'hash' | 'parent-bullet'
   /** kind 'target': bundle path the author meant (the file the generator linked to),
    *  or null when the generator deliberately wrote a missing, escaping or external value. */
   intended?: string | null
   /** kind 'parent-bullet': expected replacement text when the sub-index is stripped. */
   expectedBullet?: string
   /** kind 'parent-bullet': sub-index path whose stripping triggers this bullet change. */
   subIndexFile?: string
}

interface GeneratedFileInterface {
   text: string
   spans: ExpectedSpanInterface[]
}

interface GeneratedBundleInterface {
   files: Record<string, string>
   spansByFile: Record<string, ExpectedSpanInterface[]>
   rootOptions: { title: string; description: string; license: string }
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
      extra?: { intended?: string | null; expectedBullet?: string; subIndexFile?: string }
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
   const kind = randInt(rng, 0, 7)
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
   const canBePlain =
      target.raw.length > 0 &&
      !YAML_PLAIN_UNSAFE_START_RE.test(target.raw) &&
      !target.raw.includes(': ') &&
      !target.raw.includes(' #')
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

   // Top-level flow mapping with comments
   if (chance(rng, 0.12)) {
      b.append(`${fence}${eol}`)
      if (chance(rng, 0.5)) {
         b.append(`# flow mapping note${eol}`)
      }
      b.append(`{ ${quoteKey(rng, 'type')}: Table, ${quoteKey(rng, 'title')}: "${title}", ${quoteKey(rng, 'x-acme-rank')}: ${randInt(rng, 1, 99)}`)
      if (resourceTarget !== undefined) {
         b.append(`, ${quoteKey(rng, 'resource')}: "`)
         b.addSpan(resourceTarget.raw, 'target', { intended: resourceTarget.intended })
         b.append(`"`)
      }
      b.append(` } # flow comment${eol}`)
      if (withHashSpan) {
         b.addSpan('', 'hash')
      }
      b.append(`${fence}${eol}${eol}`)
      appendBody(b, rng, fileDir, sameDirNames, otherPaths, ambiguousName, eol, finalNewline)
      return b.build()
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
      title: `Acme ${seed}`,
      description: `Bundle ${seed}.`,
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
         b.addSpan(
            `${subBom}---${subEol}title: ${dir}${subEol}x-acme-owner: team${subEol}---${subEol}${subEol}`,
            'strip'
         )
         b.append(subBody)
      } else {
         const subFence = chance(rng, 0.06) ? '--- ' : '---'
         const subTitle = dir.toUpperCase()
         const hasDesc = chance(rng, 0.6)
         const subDesc = hasDesc ? `All ${dir}.` : undefined
         const subFmLines = [`${quoteKey(rng, 'title')}: "${subTitle}"`]
         if (subDesc !== undefined) {
            subFmLines.push(`${quoteKey(rng, 'description')}: "${subDesc}"`)
         }
         b.addSpan(
            `${subBom}${subFence}${subEol}${subFmLines.join(subEol)}${subEol}${subFence}${subEol}${subEol}`,
            'strip'
         )
         b.append(subBody)
         if (subFence === '---') {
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
   const rootKind = randInt(rng, 0, 5)

   rootBuilder.append(rootBom)
   if (rootKind === 0) {
      // Malformed root frontmatter
      rootBuilder.append(`---${rootEol}title: [unclosed${rootEol}---${rootEol}${rootEol}`)
   } else if (rootKind === 1) {
      // Flow-mapping root frontmatter (triggers C010)
      rootBuilder.append(`---${rootEol}{ okf_version: "0.2", title: "${rootOptions.title}" } # flow${rootEol}---${rootEol}${rootEol}`)
   } else if (rootKind === 2 || rootKind === 3) {
      // Valid block frontmatter (with or without okf_version)
      const rootFence = chance(rng, 0.05) ? '--- ' : '---'
      rootBuilder.append(`${rootFence}${rootEol}`)
      if (rootKind === 2) {
         const verStyle = randInt(rng, 0, 2)
         const verRaw = verStyle === 0 ? '"0.2"' : verStyle === 1 ? "'0.2'" : '0.2'
         rootBuilder.append(`${quoteKey(rng, 'okf_version')}: `)
         rootBuilder.addSpan(verRaw, 'root-version')
         rootBuilder.append(`${chance(rng, 0.5) ? ' # spec version' : ''}${rootEol}`)
      } else {
         rootBuilder.addSpan('', 'root-version')
      }
      rootBuilder.append(`${quoteKey(rng, 'title')}: "${rootOptions.title}"${chance(rng, 0.4) ? ' # title' : ''}${rootEol}`)
      rootBuilder.append(`${quoteKey(rng, 'description')}: "${rootOptions.description}"${rootEol}`)
      rootBuilder.append(`${quoteKey(rng, 'license')}: ${rootOptions.license}${rootEol}`)
      if (chance(rng, 0.6)) {
         rootBuilder.append(`x-acme-custom: ${randInt(rng, 1, 50)} # custom root key${rootEol}`)
         rootBuilder.append(`"x-acme-\\"quoted\\"": "root-val"${rootEol}`)
      }
      rootBuilder.append(`${rootFence}${rootEol}${rootEol}`)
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
         const otherPaths = [assetPath, ...allConceptPaths.filter((p) => !p.startsWith(`${dir}/`))]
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

   return { files, spansByFile, rootOptions }
}

function fail(seed: number, message: string): never {
   throw new Error(`[seed ${seed}] ${message}`)
}

function extractSpanReplacements(
   seed: number,
   path: string,
   before: string,
   after: string,
   spans: ExpectedSpanInterface[]
): string[] {
   if (spans.length === 0) {
      if (after !== before) {
         const offset = firstDiffOffset(before, after)
         fail(seed, `P-SPANS failed on ${path} (first diff at offset ${offset}): file has no editable spans but changed`)
      }
      return []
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
      fail(seed, `P-SPANS failed on ${path} (first diff at offset ${offset}): prefix outside0 was modified`)
   }

   let pos = firstOutside.length
   const lastOutside = outsides[outsides.length - 1]
   const tailStart = after.length - lastOutside.length
   if (tailStart < pos || after.slice(tailStart) !== lastOutside) {
      const offset = tailStart < pos ? pos : tailStart + firstDiffOffset(lastOutside, after.slice(tailStart))
      fail(seed, `P-SPANS failed on ${path} (first diff at offset ${offset}): suffix outside${spans.length} was modified`)
   }

   for (let i = 1; i < outsides.length - 1; i += 1) {
      const outside = outsides[i]
      if (outside === '') {
         // Adjacent zero-width spans (e.g. multiple appended parent-bullets at EOF)
         const nextSpan = spans[i - 1]
         if (nextSpan.kind === 'parent-bullet' && nextSpan.expectedBullet && after.startsWith(nextSpan.expectedBullet, pos)) {
            replacements.push(nextSpan.expectedBullet)
            pos += nextSpan.expectedBullet.length
         } else {
            replacements.push('')
         }
         continue
      }
      const found = after.indexOf(outside, pos)
      if (found < 0 || found > tailStart) {
         fail(
            seed,
            `P-SPANS failed on ${path} (first diff at offset ${pos}): outside${i} was not preserved byte for byte`
         )
      }
      replacements.push(after.slice(pos, found))
      pos = found + outside.length
   }

   replacements.push(after.slice(pos, tailStart))
   return replacements
}

function checkSpansProperty(
   seed: number,
   path: string,
   before: string,
   after: string,
   spans: ExpectedSpanInterface[],
   plan: OkfPlanInterface,
   hashEnabled: boolean
): void {
   const replacements = extractSpanReplacements(seed, path, before, after, spans)
   const dir = bundleDirname(path)
   const fileFindings = plan.findings.filter((f) => f.file === path)

   for (let i = 0; i < spans.length; i += 1) {
      const span = spans[i]
      const orig = before.slice(span.start, span.end)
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
                        f.code === 'C012' ||
                        f.code === 'C013'
                  )
                  if (!hasFinding) {
                     fail(
                        seed,
                        `P-SPANS failed on ${path} (offset ${span.start}): kept target '${orig}' resolves to '${v03Path}' != intended '${span.intended}' without C001/C007/C012/C013`
                     )
                  }
               }
            }
            continue
         }

         if (!actual.startsWith('/')) {
            fail(
               seed,
               `P-SPANS failed on ${path} (offset ${span.start}): rewritten target '${actual}' does not start with '/'`
            )
         }
         const origSuffixAt = orig.search(/[#?]/)
         const origSuffix = origSuffixAt < 0 ? '' : orig.slice(origSuffixAt)
         const actualSuffixAt = actual.search(/[#?]/)
         const actualSuffix = actualSuffixAt < 0 ? '' : actual.slice(actualSuffixAt)
         if (actualSuffix !== origSuffix) {
            fail(
               seed,
               `P-SPANS failed on ${path} (offset ${span.start}): suffix '${actualSuffix}' != original '${origSuffix}'`
            )
         }
         const resolved = resolveBundleValue('', actual)
         if (resolved.kind !== 'bundle' || resolved.path !== span.intended) {
            fail(
               seed,
               `P-SPANS failed on ${path} (offset ${span.start}): rewritten target '${actual}' resolves to '${resolved.kind === 'bundle' ? resolved.path : 'external'}' != intended '${span.intended}'`
            )
         }
      } else if (span.kind === 'strip') {
         if (actual === '') {
            continue
         }
         if (actual === orig) {
            const hasFinding =
               fileFindings.some(
                  (f) => f.code === 'C006' || f.code === 'C008' || f.code === 'C009' || f.code === 'C011'
               ) ||
               plan.findings.some((f) => f.file === 'index.md' && (f.code === 'C006' || f.code === 'C010'))
            if (!hasFinding) {
               fail(
                  seed,
                  `P-SPANS failed on ${path} (offset ${span.start}): strip span kept without C006/C008/C009/C011`
               )
            }
            continue
         }
         fail(
            seed,
            `P-SPANS failed on ${path} (offset ${span.start}): strip span had unexpected replacement '${actual}'`
         )
      } else if (span.kind === 'root-version') {
         const hasC010 = fileFindings.some((f) => f.code === 'C010')
         if (hasC010) {
            if (actual !== orig) {
               fail(
                  seed,
                  `P-SPANS failed on ${path} (offset ${span.start}): root-version changed despite C010`
               )
            }
            continue
         }
         if (orig !== '') {
            const expected = orig.startsWith("'") ? "'0.3'" : '"0.3"'
            if (actual !== expected) {
               fail(
                  seed,
                  `P-SPANS failed on ${path} (offset ${span.start}): root-version '${actual}' != expected '${expected}'`
               )
            }
         } else if (span.start > 1) {
            if (actual !== 'okf_version: "0.3"\n' && actual !== 'okf_version: "0.3"\r\n') {
               fail(
                  seed,
                  `P-SPANS failed on ${path} (offset ${span.start}): inserted root-version line was '${actual}'`
               )
            }
         } else {
            const validBlock =
               (actual.startsWith('---\nokf_version: "0.3"\n') ||
                  actual.startsWith('---\r\nokf_version: "0.3"\r\n')) &&
               actual.includes('---')
            if (!validBlock) {
               fail(
                  seed,
                  `P-SPANS failed on ${path} (offset ${span.start}): inserted root frontmatter block was '${actual}'`
               )
            }
         }
      } else if (span.kind === 'hash') {
         if (actual === '') {
            continue
         }
         if (!hashEnabled) {
            fail(seed, `P-SPANS failed on ${path} (offset ${span.start}): unexpected hash line when contentHash is false`)
         }
         const hashRe = new RegExp(`^${contentHashKey()}: sha256:[0-9a-f]{64}\\r?\\n$`)
         if (!hashRe.test(actual)) {
            fail(seed, `P-SPANS failed on ${path} (offset ${span.start}): unexpected hash insertion '${actual}'`)
         }
      } else if (span.kind === 'parent-bullet') {
         if (actual === orig) {
            continue
         }
         if (actual !== span.expectedBullet) {
            fail(
               seed,
               `P-SPANS failed on ${path} (offset ${span.start}): parent-bullet '${actual}' != expected '${span.expectedBullet}'`
            )
         }
      }
   }
}

async function runOracleSuite(
   seedStart: number,
   seedEnd: number,
   ctx: OkfActionContextInterface,
   hashEnabled: boolean
): Promise<void> {
   for (let seed = seedStart; seed <= seedEnd; seed += 1) {
      const { files, spansByFile, rootOptions } = generateBundle(seed, hashEnabled)
      const fs = new MemoryBundleFileSystem(files)
      const plan = await OkfContent.convert(fs, { to: '0.3', root: rootOptions }, ctx)
      const changeMap = new Map(plan.changes.map((c) => [c.path, c]))

      // P1: plan never lists a file whose after === before
      for (const change of plan.changes) {
         if (change.after === change.before) {
            fail(seed, `P1 failed: ${change.path} is listed in plan.changes with after === before`)
         }
      }

      for (const [path, before] of Object.entries(files)) {
         const change = changeMap.get(path)
         const after = change ? change.after : before
         if (after === null) {
            fail(seed, `unexpected deletion of ${path}`)
         }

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
         checkSpansProperty(seed, path, before, after, spansByFile[path] ?? [], plan, hashEnabled)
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

describe('0.2 -> 0.3 preservation oracle (seeds 1..300)', () => {
   it('satisfies P-SPANS, P5, and P6 across 300 randomised bundles', async () => {
      await runOracleSuite(1, 300, CTX, false)
   })

   it('satisfies P-SPANS with content hash enabled across seeds 1..30', async () => {
      await runOracleSuite(1, 30, CTX_WITH_HASH, true)
   })
})
