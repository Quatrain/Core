/**
 * @quatrain/okf-content - Preservation property tests for 0.2 -> 0.3 conversion
 * @description Seeded property-based checks (P1-P6) across 300 randomised bundles
 * @license AGPL-3.0-only
 */

import { OkfDocumentInterface, OkfFormatError } from '@quatrain/okf'
import {
   bundleDirname,
   MemoryBundleFileSystem,
   OkfActionContextInterface,
   OkfContent,
   okfV0_3,
   resolveBundleValue,
} from '../../index'
import { pathFieldValues } from '../../operations/references'

const CTX: OkfActionContextInterface = {
   by: 'agent/property-test-1',
   now: new Date('2026-07-02T08:00:00Z'),
   contentHash: false,
}

const FRONTMATTER_START_RE = /^\ufeff?---[ \t]*\r?\n/
const FRONTMATTER_END_RE = /^---[ \t]*\r?$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const LINK_PARTS_RE = /(!?\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))/g
const REF_DEF_RE =
   /^(\ufeff? {0,3}\[(?!\^)[^\]]+\]:\s*<?)([^>\s]+)(>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\r?)$/

const PATH_TOP_KEYS = new Set([
   'resource',
   'superseded_by',
   'computation',
   'executor',
   'attester',
   'sources',
])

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

/**
 * Masks every link, image, and reference-definition target on prose lines with `<T>`
 * and collects the extracted targets in order.
 *
 * @param body - Markdown body text.
 * @returns Masked body and ordered list of extracted targets.
 */
function maskAndExtractTargets(body: string): { masked: string; targets: string[] } {
   const lines = body.split('\n')
   const targets: string[] = []
   for (const offset of proseLineOffsets(body)) {
      const line = lines[offset]
      const refMatch = REF_DEF_RE.exec(line)
      if (refMatch) {
         targets.push(refMatch[2])
         lines[offset] = `${refMatch[1]}<T>${refMatch[3]}`
         continue
      }
      lines[offset] = splitInlineCode(line)
         .map((segment) => {
            if (segment.code) {
               return segment.text
            }
            return segment.text.replace(
               LINK_PARTS_RE,
               (_full, prefix: string, target: string, suffix: string) => {
                  targets.push(target)
                  return `${prefix}<T>${suffix}`
               }
            )
         })
         .join('')
   }
   return { masked: lines.join('\n'), targets }
}

function buildDirectorySet(files: Record<string, string>): Set<string> {
   const dirs = new Set<string>()
   for (const file of Object.keys(files)) {
      let slash = file.lastIndexOf('/')
      while (slash > 0) {
         const dir = file.slice(0, slash)
         dirs.add(dir)
         slash = dir.lastIndexOf('/')
      }
   }
   return dirs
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
   otherPaths: string[]
): string {
   const suffix = pick(rng, ['', '#sec', '?q=1', '?q=1#sec'])
   const kind = randInt(rng, 0, 6)
   if (kind === 0 && sameDirNames.length > 0) {
      return `${pick(rng, sameDirNames)}${suffix}`
   }
   if (kind === 1 && otherPaths.length > 0) {
      return `${pick(rng, otherPaths)}${suffix}`
   }
   if (kind === 2) {
      return `missing/item-${randInt(rng, 1, 9)}.md${suffix}`
   }
   if (kind === 3) {
      return pick(rng, ['../../outside.md', '/../outside.md']) + suffix
   }
   if (kind === 4) {
      return `https://example.org/${fileDir || 'root'}/doc${suffix}`
   }
   if (kind === 5) {
      return `#anchor-${randInt(rng, 1, 5)}`
   }
   return otherPaths.length > 0 ? `./${pick(rng, otherPaths)}${suffix}` : `missing.md${suffix}`
}

function generateBody(
   rng: () => number,
   fileDir: string,
   sameDirNames: string[],
   otherPaths: string[],
   eol: string,
   withFinalNewline: boolean
): string {
   const lines: string[] = []
   const nextTarget = (): string => pickTarget(rng, fileDir, sameDirNames, otherPaths)

   if (chance(rng, 0.4)) {
      lines.push('<!-- generated comment -->', '')
   }

   const blockCount = randInt(rng, 2, 5)
   for (let i = 0; i < blockCount; i += 1) {
      const kind = randInt(rng, 0, 9)
      if (kind === 0) {
         const t = nextTarget()
         lines.push(`See [item ${i}](${t}) and trailing text.`)
      } else if (kind === 1) {
         const t = nextTarget()
         lines.push(`Diagram ![fig ${i}](${t}) in prose.`)
      } else if (kind === 2) {
         const t = nextTarget()
         const q = chance(rng, 0.5) ? `"Title ${i}"` : `'Title ${i}'`
         lines.push(`Titled [doc ${i}](${t} ${q}) after.`)
      } else if (kind === 3) {
         const t = nextTarget()
         const ticks = pick(rng, ['`', '``', '```'])
         if (chance(rng, 0.4)) {
            lines.push(`${ticks}[code ${i}](${t})${ticks}`)
         } else {
            lines.push(`Code ${ticks}[code ${i}](${t})${ticks} end.`)
         }
      } else if (kind === 4) {
         const t = nextTarget()
         const fence = chance(rng, 0.5) ? '```' : '~~~'
         lines.push(`${fence}markdown`, '---', `[fenced ${i}](${t})`, fence)
      } else if (kind === 5) {
         const t = nextTarget()
         lines.push(`| Name | Target |`, `| --- | --- |`, `| Row ${i} | [cell](${t}) |`)
      } else if (kind === 6) {
         lines.push('---')
      } else if (kind === 7) {
         const t = nextTarget()
         const title = chance(rng, 0.5) ? ` "Ref ${i}"` : ''
         lines.push(`[ref-${i}]: ${t}${title}`)
      } else if (kind === 8) {
         const t = nextTarget()
         lines.push(`Unclosed \`\` before [lit ${i}](${t}) text.`)
      } else {
         lines.push(`Plain paragraph ${i} with no links.`)
      }
      lines.push('')
   }

   const joined = lines.join(eol)
   return withFinalNewline ? joined : joined.replace(/(?:\r?\n)+$/, '')
}

function generateConceptText(
   rng: () => number,
   title: string,
   fileDir: string,
   sameDirNames: string[],
   otherPaths: string[]
): string {
   const eol = chance(rng, 0.35) ? '\r\n' : '\n'
   const bom = chance(rng, 0.2) ? '\ufeff' : ''
   const finalNewline = chance(rng, 0.8)
   const body = generateBody(rng, fileDir, sameDirNames, otherPaths, eol, finalNewline)

   // Occasionally generate a plain markdown file (no frontmatter)
   if (chance(rng, 0.1)) {
      return `${bom}${body}`
   }

   const fence = chance(rng, 0.08) ? '--- ' : '---'
   const malformed = chance(rng, 0.06)
   if (malformed) {
      return `${bom}${fence}${eol}type: Table${eol}title: [unclosed${eol}${fence}${eol}${eol}${body}`
   }

   const resourceTarget = chance(rng, 0.65)
      ? pickTarget(rng, fileDir, sameDirNames, otherPaths)
      : undefined
   const sourceTarget = chance(rng, 0.35)
      ? pickTarget(rng, fileDir, sameDirNames, otherPaths)
      : undefined

   // Occasionally generate a top-level flow mapping
   if (chance(rng, 0.12)) {
      const pairs: string[] = [
         `${quoteKey(rng, 'type')}: Table`,
         `${quoteKey(rng, 'title')}: "${title}"`,
         `${quoteKey(rng, 'x-acme-rank')}: ${randInt(rng, 1, 99)}`,
      ]
      if (resourceTarget !== undefined) {
         pairs.push(`${quoteKey(rng, 'resource')}: "${resourceTarget}"`)
      }
      return `${bom}${fence}${eol}{ ${pairs.join(', ')} }${eol}${fence}${eol}${eol}${body}`
   }

   const fmLines: string[] = [
      `${quoteKey(rng, 'type')}: Table`,
      `${quoteKey(rng, 'title')}: "${title}"`,
   ]
   if (resourceTarget !== undefined) {
      fmLines.push(`${quoteKey(rng, 'resource')}: "${resourceTarget}"`)
   }
   if (sourceTarget !== undefined) {
      fmLines.push(`${quoteKey(rng, 'sources')}:`)
      fmLines.push(`  - title: Src`)
      fmLines.push(`    resource: "${sourceTarget}"`)
   }
   if (chance(rng, 0.5)) {
      fmLines.push(`${quoteKey(rng, 'x-acme-count')}: ${randInt(rng, 0, 100)}`)
   }
   if (chance(rng, 0.4)) {
      fmLines.push(`${quoteKey(rng, 'x-acme-tags')}: [alpha, beta]`)
   }
   if (chance(rng, 0.35)) {
      fmLines.push(`${quoteKey(rng, 'x-acme-nested')}:`)
      fmLines.push(`  owner: team-a`)
      fmLines.push(`  meta: { level: ${randInt(rng, 1, 5)}, active: true }`)
   }
   if (chance(rng, 0.15)) {
      fmLines.push(`${quoteKey(rng, 'x-acme-empty')}: null`)
   }
   fmLines.push(
      `${quoteKey(rng, 'generated')}: { by: agent/model-1, at: "2026-06-20T10:00:00Z" }`
   )

   return `${bom}${fence}${eol}${fmLines.join(eol)}${eol}${fence}${eol}${eol}${body}`
}

function generateBundle(seed: number): Record<string, string> {
   const rng = mulberry32(seed)
   const files: Record<string, string> = {}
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

   const allConceptPaths: string[] = []
   for (const [dir, names] of conceptsByDir.entries()) {
      for (const name of names) {
         allConceptPaths.push(`${dir}/${name}`)
      }
   }

   // Root index.md
   const rootEol = chance(rng, 0.3) ? '\r\n' : '\n'
   const rootBom = chance(rng, 0.15) ? '\ufeff' : ''
   const rootBodyLines: string[] = ['# Contents', '']
   for (const dir of dirs) {
      const bulletStyle = randInt(rng, 0, 3)
      if (bulletStyle === 0) {
         rootBodyLines.push(`* [${dir}](${dir}/)`)
      } else if (bulletStyle === 1) {
         rootBodyLines.push(`* [${dir}](${dir}/) - Custom note with [link](${assetPath})`)
      } else if (bulletStyle === 2) {
         rootBodyLines.push(`* [${dir}](${dir}/)`)
         rootBodyLines.push(`* [${dir}](${dir}/index.md)`)
      }
      // bulletStyle === 3: omit bullet so converter may append it
   }
   rootBodyLines.push('')
   const rootBody = rootBodyLines.join(rootEol)

   if (chance(rng, 0.05)) {
      files['index.md'] = `${rootBom}---${rootEol}title: [unclosed${rootEol}---${rootEol}${rootEol}${rootBody}`
   } else if (chance(rng, 0.5)) {
      const rootFence = chance(rng, 0.05) ? '--- ' : '---'
      const rootFm = [
         `${quoteKey(rng, 'title')}: "Acme ${seed}"`,
         `${quoteKey(rng, 'description')}: "Bundle ${seed}."`,
         `${quoteKey(rng, 'license')}: CC-BY-4.0`,
      ].join(rootEol)
      files['index.md'] = `${rootBom}${rootFence}${rootEol}${rootFm}${rootEol}${rootFence}${rootEol}${rootEol}${rootBody}`
   } else {
      files['index.md'] = `${rootBom}${rootBody}`
   }

   // Sub-directory indexes
   for (const dir of dirs) {
      const subEol = chance(rng, 0.35) ? '\r\n' : '\n'
      const subBom = chance(rng, 0.15) ? '\ufeff' : ''
      const subFinalNewline = chance(rng, 0.8)
      const names = conceptsByDir.get(dir)!
      const subLines = [`# ${dir}`, '', ...names.map((n) => `* [${n}](${n})`), '']
      const subBodyRaw = subLines.join(subEol)
      const subBody = subFinalNewline ? subBodyRaw : subBodyRaw.replace(/(?:\r?\n)+$/, '')

      const subKind = randInt(rng, 0, 5)
      if (subKind === 0) {
         files[`${dir}/index.md`] = `${subBom}${subBody}`
      } else if (subKind === 1) {
         files[`${dir}/index.md`] = `${subBom}---${subEol}title: [unclosed${subEol}---${subEol}${subEol}${subBody}`
      } else if (subKind === 2) {
         files[`${dir}/index.md`] =
            `${subBom}---${subEol}title: ${dir}${subEol}x-acme-owner: team${subEol}---${subEol}${subEol}${subBody}`
      } else {
         const subFence = chance(rng, 0.06) ? '--- ' : '---'
         const subFmLines = [`${quoteKey(rng, 'title')}: "${dir.toUpperCase()}"`]
         if (chance(rng, 0.6)) {
            subFmLines.push(`${quoteKey(rng, 'description')}: "All ${dir}."`)
         }
         files[`${dir}/index.md`] =
            `${subBom}${subFence}${subEol}${subFmLines.join(subEol)}${subEol}${subFence}${subEol}${subEol}${subBody}`
      }
   }

   // Concept files
   for (const [dir, names] of conceptsByDir.entries()) {
      for (const name of names) {
         const path = `${dir}/${name}`
         const sameDirNames = names.filter((n) => n !== name)
         const otherPaths = [assetPath, ...allConceptPaths.filter((p) => !p.startsWith(`${dir}/`))]
         files[path] = generateConceptText(rng, `Title ${name}`, dir, sameDirNames, otherPaths)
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
      if (logKind === 0) {
         files['log.md'] = `${logBom}${logBody}`
      } else if (logKind === 1) {
         files['log.md'] = `${logBom}---${logEol}title: [unclosed${logEol}---${logEol}${logEol}${logBody}`
      } else {
         const logFence = chance(rng, 0.06) ? '--- ' : '---'
         files['log.md'] =
            `${logBom}${logFence}${logEol}title: Log${logEol}${logFence}${logEol}${logEol}${logBody}`
      }
   }

   return files
}

function fail(seed: number, message: string): never {
   throw new Error(`[seed ${seed}] ${message}`)
}

describe('0.2 -> 0.3 preservation properties (seeds 1..300)', () => {
   it('satisfies P1-P6 across 300 randomised bundles', async () => {
      for (let seed = 1; seed <= 300; seed += 1) {
         const files = generateBundle(seed)
         const dirs = buildDirectorySet(files)
         const fs = new MemoryBundleFileSystem(files)
         const plan = await OkfContent.convert(
            fs,
            {
               to: '0.3',
               root: { title: `Acme ${seed}`, description: `Desc ${seed}.`, license: 'CC-BY-4.0' },
            },
            CTX
         )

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

            if (change === undefined || !path.endsWith('.md')) {
               continue
            }

            const base = path.split('/').pop()!
            const isRootIndex = path === 'index.md'
            const isSubIndex = !isRootIndex && base === 'index.md'
            const isLog = base === 'log.md'

            // P4: changed sub-directory index.md or log.md lost only its frontmatter block and following blank lines
            if (isSubIndex || isLog) {
               const [head, rest] = splitFrontmatter(before)
               if (head === '') {
                  fail(seed, `P4 failed: ${path} changed without having frontmatter`)
               }
               const expected = rest.replace(/^(?:[ \t]*\r?\n)+/, '')
               if (after !== expected) {
                  fail(seed, `P4 failed on ${path}: body was not preserved byte for byte`)
               }
               continue
            }

            if (isRootIndex) {
               continue
            }

            // P2 & P3: changed concept or plain markdown file
            let beforeDoc: OkfDocumentInterface | undefined
            try {
               beforeDoc = okfV0_3.isConceptFile(base) ? okfV0_3.parse(before) : undefined
            } catch {
               beforeDoc = undefined
            }

            const beforeBody = beforeDoc ? beforeDoc.body : before
            let afterBody = after

            if (beforeDoc) {
               if (after.startsWith('\ufeff') !== before.startsWith('\ufeff')) {
                  fail(seed, `P2 failed on ${path}: BOM was not preserved`)
               }
               const afterDoc = okfV0_3.parse(after)
               afterBody = afterDoc.body

               const beforeMeta = beforeDoc.frontmatter as Record<string, unknown>
               const afterMeta = afterDoc.frontmatter as Record<string, unknown>
               for (const [key, origVal] of Object.entries(beforeMeta)) {
                  if (!(key in afterMeta)) {
                     fail(seed, `P2 failed on ${path}: frontmatter key '${key}' was lost`)
                  }
                  if (!PATH_TOP_KEYS.has(key)) {
                     expect({ seed, path, key, value: afterMeta[key] }).toEqual({
                        seed,
                        path,
                        key,
                        value: origVal,
                     })
                  }
               }

               const dir = bundleDirname(path)
               const afterPathMap = new Map(pathFieldValues(afterDoc))
               for (const [field, oldVal] of pathFieldValues(beforeDoc)) {
                  const newVal = afterPathMap.get(field)
                  if (newVal === undefined) {
                     fail(seed, `P2 failed on ${path}: path field '${field}' was lost`)
                  }
                  if (newVal !== oldVal) {
                     expect({ seed, path, field, resolved: resolveBundleValue(dir, newVal) }).toEqual({
                        seed,
                        path,
                        field,
                        resolved: resolveBundleValue('', oldVal),
                     })
                  }
               }
            }

            const beforeScan = maskAndExtractTargets(beforeBody)
            const afterScan = maskAndExtractTargets(afterBody)
            if (afterScan.masked !== beforeScan.masked) {
               fail(seed, `P2 failed on ${path}: masked body differs byte for byte`)
            }

            // P3: every rewritten target is '/' + existing bundle path + original '#'/'?' suffix
            if (afterScan.targets.length !== beforeScan.targets.length) {
               fail(seed, `P3 failed on ${path}: target count changed`)
            }
            for (let i = 0; i < beforeScan.targets.length; i += 1) {
               const oldTarget = beforeScan.targets[i]
               const newTarget = afterScan.targets[i]
               if (newTarget === oldTarget) {
                  continue
               }
               if (!newTarget.startsWith('/')) {
                  fail(seed, `P3 failed on ${path}: rewritten target '${newTarget}' does not start with '/'`)
               }
               const oldSuffixAt = oldTarget.search(/[#?]/)
               const oldSuffix = oldSuffixAt < 0 ? '' : oldTarget.slice(oldSuffixAt)
               const newSuffixAt = newTarget.search(/[#?]/)
               const newSuffix = newSuffixAt < 0 ? '' : newTarget.slice(newSuffixAt)
               if (newSuffix !== oldSuffix) {
                  fail(
                     seed,
                     `P3 failed on ${path}: suffix '${newSuffix}' does not match original '${oldSuffix}'`
                  )
               }
               const resolved = resolveBundleValue('', newTarget)
               const exists =
                  resolved.kind === 'bundle' &&
                  (resolved.path === '' || resolved.path in files || dirs.has(resolved.path))
               if (!exists) {
                  fail(seed, `P3 failed on ${path}: rewritten target '${newTarget}' does not exist in bundle`)
               }
            }
         }

         // P6: converting the applied result again gives an empty plan
         const hasBlocking = plan.findings.some((f) => f.code === 'C006' || f.code === 'C010')
         if (!hasBlocking) {
            const targetFs = new MemoryBundleFileSystem(files)
            await OkfContent.applyPlan(targetFs, plan)
            const secondPlan = await OkfContent.convert(targetFs, { to: '0.3' }, CTX)
            if (secondPlan.changes.length !== 0 || secondPlan.findings.length !== 0) {
               fail(
                  seed,
                  `P6 failed: second conversion returned ${secondPlan.changes.length} changes and ${secondPlan.findings.length} findings`
               )
            }
         }
      }
   })
})
