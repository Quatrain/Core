/**
 * @quatrain/okf-content - bundle operations
 * @description Move, index regeneration, scan and composition (RFC-001 §6)
 * @license AGPL-3.0-only
 */

import { Okf, OkfDocumentInterface, OkfFrontmatterInterface, OkfTrustTierType } from '@quatrain/okf'
import { stringify } from 'yaml'
import { OkfBundle, OkfConceptFilterInterface, OkfConceptInterface, baseName } from '../bundle/OkfBundle'
import { isBlank, isMapping } from '../common/values'
import { bundleDirname, resolveBundleValue } from '../common/paths'
import { OkfActionContextInterface, OkfFileChangeInterface, OkfFindingInterface, OkfPlanInterface } from '../types'
import { parseTimestamp } from '../versions/v0_3/rules'
import { proseLines } from '../versions/v0_3/validate'
import { applyContentHash, assertContext, assertNewConceptPath, requireConcept } from './concepts'
import { LINK_RE, rebaseValue, referencedPaths } from './references'

// ---- move -------------------------------------------------------------------

function rebaseBody(body: string, oldDir: string, newDir: string): string {
   const lines = body.split('\n')
   for (const [offset] of proseLines(body)) {
      lines[offset] = lines[offset].replace(LINK_RE, (link: string, target: string) =>
         target.startsWith('#') ? link : link.replace(target, rebaseValue(target, oldDir, newDir))
      )
   }
   return lines.join('\n')
}

function rebaseFrontmatter(frontmatter: Record<string, unknown>, oldDir: string, newDir: string): void {
   for (const key of ['resource', 'superseded_by', 'computation']) {
      if (typeof frontmatter[key] === 'string') {
         frontmatter[key] = rebaseValue(frontmatter[key] as string, oldDir, newDir)
      }
   }
   for (const key of ['executor', 'attester']) {
      const value = frontmatter[key]
      if (isMapping(value) && typeof value.resource === 'string') {
         frontmatter[key] = { ...value, resource: rebaseValue(value.resource, oldDir, newDir) }
      }
   }
   if (Array.isArray(frontmatter.sources)) {
      frontmatter.sources = frontmatter.sources.map((entry) =>
         isMapping(entry) && typeof entry.resource === 'string' && !/\s/.test(entry.resource)
            ? { ...entry, resource: rebaseValue(entry.resource, oldDir, newDir) }
            : entry
      )
   }
}

/**
 * Moves a concept (section 5.4, informative): the concept is written at its new path
 * with its relative references rebased and its `generated`/`verified` kept, and a short
 * deprecated concept stays at the old path with `superseded_by`.
 */
export async function moveConcept(
   bundle: OkfBundle,
   from: string,
   to: string,
   ctx: OkfActionContextInterface
): Promise<OkfPlanInterface> {
   assertContext(ctx)
   const concept = await requireConcept(bundle, from)
   const target = await assertNewConceptPath(bundle, to)
   const oldDir = bundleDirname(concept.path)
   const newDir = bundleDirname(target)
   const frontmatter = concept.document.frontmatter as Record<string, unknown>
   rebaseFrontmatter(frontmatter, oldDir, newDir)
   concept.document.body = rebaseBody(concept.document.body, oldDir, newDir)
   const title = typeof frontmatter.title === 'string' ? frontmatter.title : baseName(target).replace(/\.md$/, '')
   applyContentHash(concept.document, ctx)
   const stub: OkfDocumentInterface = {
      frontmatter: {
         type: concept.document.frontmatter.type,
         title,
         status: 'deprecated',
         superseded_by: `/${target}`,
         generated: { by: ctx.by, at: Okf.datetime(ctx.now) },
      } as OkfFrontmatterInterface,
      body: `\nMoved to [${escapeLabel(title)}](/${encodePath(target)}).\n`,
   }
   applyContentHash(stub, ctx)
   return {
      changes: [
         { path: target, before: null, after: bundle.module.serialize(concept.document) },
         { path: concept.path, before: concept.text, after: bundle.module.serialize(stub) },
      ],
      findings: [],
   }
}

// ---- indexes ----------------------------------------------------------------

const BULLET_RE = /^(\s*[*-]\s+)\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)(.*)$/

function escapeLabel(text: string): string {
   return text.replace(/([\\\[\]])/g, '\\$1').replace(/\s+/g, ' ').trim()
}

function encodePath(path: string): string {
   return path.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')
}

function conceptEntry(concept: OkfConceptInterface, href: string, prefix = '* '): string {
   const meta = concept.document.frontmatter
   const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title : baseName(concept.path).replace(/\.md$/, '')
   const description = typeof meta.description === 'string' && meta.description.trim() ? ` - ${meta.description.replace(/\s+/g, ' ').trim()}` : ''
   return `${prefix}[${escapeLabel(title)}](${href})${description}`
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

/**
 * Regenerates the `index.md` of every directory holding concepts (section 8).
 *
 * An existing index keeps its frontmatter, headings, prose and entries pointing outside
 * the bundle or to non-concept files. Entries pointing to a concept are rewritten from
 * its `title` and `description`; entries pointing to a vanished file are removed; the
 * missing direct children (concepts, then directories holding concepts) are appended.
 * A missing index is created; below the root it has no frontmatter.
 */
export async function regenerateIndexes(bundle: OkfBundle): Promise<OkfPlanInterface> {
   const concepts = new Map<string, OkfConceptInterface>()
   for await (const concept of bundle.concepts()) {
      concepts.set(concept.path, concept)
   }
   const dirs = new Set<string>([''])
   for (const path of concepts.keys()) {
      let dir = bundleDirname(path)
      while (dir !== '') {
         dirs.add(dir)
         dir = bundleDirname(dir)
      }
   }
   const changes: OkfFileChangeInterface[] = []
   for (const dir of [...dirs].sort()) {
      const indexPath = dir === '' ? 'index.md' : `${dir}/index.md`
      const before = bundle.files.includes(indexPath) ? await bundle.fs.read(indexPath) : null
      const children = [...concepts.keys()].filter((path) => bundleDirname(path) === dir).sort()
      const subdirs = [...dirs].filter((other) => other !== '' && other !== dir && bundleDirname(other) === dir).sort()
      const listed = new Set<string>()
      const missingLines = (): string[] => [
         ...children.filter((path) => !listed.has(path)).map((path) => conceptEntry(concepts.get(path)!, encodePath(baseName(path)))),
         ...subdirs.filter((sub) => !listed.has(sub)).map((sub) => `* [${escapeLabel(baseName(sub))}](${encodePath(baseName(sub))}/)`),
      ]

      let after: string
      if (before === null) {
         const lines = missingLines()
         const body = `# Contents\n\n${lines.join('\n')}\n`
         if (dir === '') {
            const meta: Record<string, unknown> = { okf_version: bundle.module.version }
            for (const [key, value] of Object.entries(bundle.meta)) {
               if (key !== 'okf_version') {
                  meta[key] = value
               }
            }
            after = `---\n${stringify(meta, { lineWidth: 0 })}---\n\n${body}`
         } else {
            after = body
         }
      } else {
         const [head, rest] = splitFrontmatter(before)
         const kept: string[] = []
         for (const line of rest.split('\n')) {
            const match = BULLET_RE.exec(line)
            if (!match) {
               kept.push(line)
               continue
            }
            const href = match[3]
            const resolved = resolveBundleValue(dir, href)
            if (resolved.kind === 'external') {
               kept.push(line)
               continue
            }
            const concept = concepts.get(resolved.path)
            if (concept) {
               listed.add(resolved.path)
               kept.push(conceptEntry(concept, href, match[1]))
            } else if (dirs.has(resolved.path)) {
               listed.add(resolved.path)
               kept.push(line)
            } else if (await bundle.fs.exists(resolved.path)) {
               kept.push(line)
            }
         }
         let text = kept.join('\n')
         const lines = missingLines()
         if (lines.length > 0) {
            text = text.replace(/\n*$/, '\n')
            text += `${lines.join('\n')}\n`
         }
         after = head + text
      }
      if (after !== before) {
         changes.push({ path: indexPath, before, after })
      }
   }
   return { changes, findings: [] }
}

// ---- scan -------------------------------------------------------------------

/** One row of a scan (upstream okf-consume `scan.py`, simplified). */
export interface OkfScanRowInterface {
   id: string
   path: string
   type: string
   title?: string
   description?: string
   /** `stable` when absent (section 5.4); unknown values are kept as written. */
   status: string
   trustTier: OkfTrustTierType
   /** `stale_after` reached or not parsable (section 5.5). */
   stale: boolean
   /** Id of the replacement concept, when deprecated with `superseded_by`. */
   supersededBy?: string
}

/** Summarises the concepts of a bundle: trust, freshness and lifecycle. */
export async function scan(bundle: OkfBundle, filter: OkfConceptFilterInterface = {}): Promise<OkfScanRowInterface[]> {
   const now = filter.now ?? new Date()
   const rows: OkfScanRowInterface[] = []
   for await (const concept of bundle.concepts({ ...filter, now })) {
      const meta = concept.document.frontmatter as Record<string, unknown>
      const staleAfter = meta.stale_after
      const instant = parseTimestamp(staleAfter)
      const row: OkfScanRowInterface = {
         id: concept.id,
         path: concept.path,
         type: String(meta.type),
         ...(typeof meta.title === 'string' ? { title: meta.title } : {}),
         ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
         status: isBlank(meta.status) ? 'stable' : String(meta.status),
         trustTier: concept.trustTier(),
         stale: !isBlank(staleAfter) && (instant === undefined || now.getTime() >= instant.getTime()),
      }
      if (meta.status === 'deprecated' && typeof meta.superseded_by === 'string') {
         const resolved = bundle.resolve(concept.path, meta.superseded_by)
         if (resolved.kind === 'bundle') {
            row.supersededBy = resolved.path.replace(/\.md$/, '')
         }
      }
      rows.push(row)
   }
   return rows
}

// ---- compose ----------------------------------------------------------------

/** What to compose: seed concepts and the metadata of the new bundle. */
export interface OkfComposeManifestInterface {
   /** Concept ids or paths the new bundle starts from. */
   seeds: string[]
   title?: string
   description?: string
   license?: string
}

/**
 * Composes a sub-bundle: the seed concepts and everything they reach through links and
 * path fields (section 6.4), copied unchanged, plus a root index. The plan targets an
 * empty file system.
 */
export async function compose(bundle: OkfBundle, manifest: OkfComposeManifestInterface): Promise<OkfPlanInterface> {
   if (!manifest || !Array.isArray(manifest.seeds) || manifest.seeds.length === 0) {
      throw new Error('A composition needs at least one seed concept')
   }
   const included = new Map<string, string>()
   const concepts: OkfConceptInterface[] = []
   const findings: OkfFindingInterface[] = []
   const queue: OkfConceptInterface[] = []
   for (const seed of manifest.seeds) {
      queue.push(await requireConcept(bundle, seed))
   }
   while (queue.length > 0) {
      const concept = queue.shift()!
      if (included.has(concept.path)) {
         continue
      }
      included.set(concept.path, concept.text)
      concepts.push(concept)
      for (const path of referencedPaths(concept.path, concept.document)) {
         if (included.has(path)) {
            continue
         }
         const target = bundle.files.includes(path) ? await bundle.read(path) : undefined
         if (target) {
            queue.push(target)
         } else if (bundle.files.includes(path)) {
            if (!path.endsWith('index.md') && !path.endsWith('log.md')) {
               included.set(path, await bundle.fs.read(path))
            }
         } else if (!(await bundle.fs.exists(path))) {
            findings.push({ code: 'W115', level: 'warning', file: concept.path, message: `'${path}' is not in the bundle; not composed` })
         }
      }
   }
   const meta: Record<string, unknown> = { okf_version: bundle.module.version }
   for (const key of ['title', 'description', 'license'] as const) {
      if (manifest[key]) {
         meta[key] = manifest[key]
      }
   }
   const entries = concepts
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((concept) => conceptEntry(concept, encodePath(concept.path)))
   included.set('index.md', `---\n${stringify(meta, { lineWidth: 0 })}---\n\n# Contents\n\n${entries.join('\n')}\n`)
   return {
      changes: [...included.keys()].sort().map((path) => ({ path, before: null, after: included.get(path)! })),
      findings,
   }
}

