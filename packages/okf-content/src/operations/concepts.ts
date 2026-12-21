/**
 * @quatrain/okf-content - concept operations
 * @description Create, touch, verify and deprecate concepts as plans (RFC-001 §6)
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, Okf, OkfDocumentInterface, OkfFrontmatterInterface } from '@quatrain/okf'
import { OkfBundle, OkfConceptInterface, baseName } from '../bundle/OkfBundle'
import { asList, isMapping } from '../common/values'
import { OkfActionContextInterface, OkfFindingInterface, OkfPlanInterface } from '../types'
import { ACTOR_RE } from '../versions/v0_3/rules'
import { contentHashMatches, contentHashKey, setContentHash } from '../hash/contentHash'

const RESERVED = ['index.md', 'log.md']

/** Input of `createConcept`. */
export interface OkfNewConceptInputInterface {
   /** Bundle path; `.md` is added when missing. */
   path: string
   type: string
   title?: string
   description?: string
   resource?: string
   tags?: string[]
   sources?: Record<string, unknown>[]
   /** Markdown body, written as given. */
   body?: string
   /** Extension keys (`x-<producer>-<name>`) and other frontmatter keys. */
   extra?: Record<string, unknown>
}

export function assertContext(ctx: OkfActionContextInterface): void {
   if (!ctx || typeof ctx.by !== 'string' || !ACTOR_RE.test(ctx.by)) {
      throw new Error(
         `An actor is required: <producer>/<version> or <scheme>:<id> (section 7); found '${ctx?.by ?? ''}'`
      )
   }
   if (!(ctx.now instanceof Date) || Number.isNaN(ctx.now.getTime())) {
      throw new Error('A valid "now" date is required')
   }
}

export async function requireConcept(bundle: OkfBundle, id: string): Promise<OkfConceptInterface> {
   const concept = await bundle.get(Okf.normalizeBundlePath(id))
   if (!concept) {
      throw new Error(`Unknown concept '${id}'`)
   }
   return concept
}

/** Writes the content hash when the context asks for it (default on). */
export function applyContentHash(document: OkfDocumentInterface, ctx: OkfActionContextInterface): void {
   if (ctx.contentHash !== false) {
      setContentHash(document, ctx.contentHash?.producer)
   }
}

function rewrite(bundle: OkfBundle, concept: OkfConceptInterface, findings: OkfFindingInterface[] = []): OkfPlanInterface {
   return {
      changes: [{ path: concept.path, before: concept.text, after: bundle.module.serialize(concept.document) }],
      findings,
   }
}

/**
 * Checks a path for a new concept and returns it with `.md`.
 *
 * @throws {Error} On a reserved name, a dot-path, an existing path or a case-only
 *    collision (sections 3 and 6).
 */
export async function assertNewConceptPath(bundle: OkfBundle, value: string): Promise<string> {
   let path = Okf.normalizeBundlePath(value)
   if (!path.endsWith('.md')) {
      path = `${path}.md`
   }
   if (path.split('/').some((segment) => segment.startsWith('.'))) {
      throw new Error(`'${path}' is a dot-path, outside the bundle (section 3.2)`)
   }
   if (RESERVED.includes(baseName(path).toLowerCase())) {
      throw new Error(`'${baseName(path)}' is a reserved file name (section 3.1)`)
   }
   if (await bundle.fs.exists(path)) {
      throw new Error(`'${path}' already exists`)
   }
   const collision = bundle.files.find((file) => file.toLowerCase() === path.toLowerCase())
   if (collision) {
      throw new Error(`'${path}' differs from '${collision}' only by case (section 6)`)
   }
   return path
}

/**
 * Plans a new concept with `generated: { by, at }` (section 5.2).
 *
 * @throws {Error} On a missing actor, a reserved name, a dot-path, an existing path or
 *    a path differing from an existing one only by case (section 6).
 */
export async function createConcept(
   bundle: OkfBundle,
   input: OkfNewConceptInputInterface,
   ctx: OkfActionContextInterface
): Promise<OkfPlanInterface> {
   assertContext(ctx)
   if (!input?.type || input.type.trim() === '') {
      throw new Error('A concept needs a non-empty type (section 4.1)')
   }
   const path = await assertNewConceptPath(bundle, input.path)
   const frontmatter: Record<string, unknown> = { type: input.type }
   for (const key of ['title', 'description', 'resource', 'tags', 'sources'] as const) {
      if (input[key] !== undefined) {
         frontmatter[key] = input[key]
      }
   }
   Object.assign(frontmatter, input.extra ?? {})
   frontmatter.generated = { by: ctx.by, at: Okf.datetime(ctx.now) }
   const document: OkfDocumentInterface = { frontmatter: frontmatter as OkfFrontmatterInterface, body: input.body ?? '' }
   applyContentHash(document, ctx)
   const after = bundle.module.serialize(document)
   return { changes: [{ path, before: null, after }], findings: [] }
}

/**
 * Records a meaningful change: `generated` becomes `{ by, at }` (section 5.2). Reports
 * `I204` when the change makes earlier verifications stop being current.
 */
export async function touchConcept(
   bundle: OkfBundle,
   id: string,
   ctx: OkfActionContextInterface
): Promise<OkfPlanInterface> {
   assertContext(ctx)
   const concept = await requireConcept(bundle, id)
   const before = concept.trustTier()
   concept.document.frontmatter.generated = { by: ctx.by, at: Okf.datetime(ctx.now) }
   applyContentHash(concept.document, ctx)
   const after = bundle.module.trustTier(concept.document.frontmatter)
   const findings: OkfFindingInterface[] = []
   if (before !== 'unverified' && after === 'unverified') {
      findings.push({
         code: 'I204',
         level: 'info',
         file: concept.path,
         message: `the change makes earlier verifications not current: ${before} becomes unverified until re-verified (section 5.3)`,
      })
   }
   return rewrite(bundle, concept, findings)
}

/**
 * Records a verification event `{ by, at }` (section 5.2).
 *
 * @throws {Error} When the actor is the one that generated the content: a producer does
 *    not confirm its own content.
 */
export async function verifyConcept(
   bundle: OkfBundle,
   id: string,
   ctx: OkfActionContextInterface
): Promise<OkfPlanInterface> {
   assertContext(ctx)
   const concept = await requireConcept(bundle, id)
   const frontmatter = concept.document.frontmatter
   if (isMapping(frontmatter.generated) && frontmatter.generated.by === ctx.by) {
      throw new Error(`'${ctx.by}' generated '${concept.id}' and cannot verify its own content`)
   }
   const producer = ctx.contentHash ? ctx.contentHash.producer : undefined
   if (contentHashMatches(concept.document, producer) === false) {
      throw new Error(
         `The content hash of '${concept.id}' (${contentHashKey(producer)}) does not match its body: record the change with touch, then verify`
      )
   }
   frontmatter.verified = [
      ...(asList(frontmatter.verified) as Required<{ by: string; at: string }>[]),
      { by: ctx.by, at: Okf.datetime(ctx.now) },
   ]
   return rewrite(bundle, concept)
}

/**
 * Retires a concept: `status: deprecated` and, with a replacement, `superseded_by` as a
 * root-form path (section 5.4). `generated` is kept: this is not a content change.
 */
export async function deprecateConcept(
   bundle: OkfBundle,
   id: string,
   options: { supersededBy?: string },
   ctx: OkfActionContextInterface
): Promise<OkfPlanInterface> {
   assertContext(ctx)
   const concept = await requireConcept(bundle, id)
   concept.document.frontmatter.status = 'deprecated'
   if (options?.supersededBy) {
      const replacement = await requireConcept(bundle, options.supersededBy)
      concept.document.frontmatter.superseded_by = `/${replacement.path}`
   }
   return rewrite(bundle, concept)
}

/**
 * Writes a plan.
 *
 * @throws {Error} When the plan contains `C006` or `C010` findings or a file changed since
 *    the plan was made; nothing is written then.
 */
export async function applyPlan(fs: BundleFileSystemInterface, plan: OkfPlanInterface): Promise<void> {
   const blocking = [
      ...new Set(
         plan.findings
            .filter((finding) => finding.code === 'C006' || finding.code === 'C010')
            .map((finding) => finding.file ?? '<unknown>')
      ),
   ]
   if (blocking.length > 0) {
      throw new Error(
         `the conversion left blocking findings (C006/C010) on files (${blocking.join(', ')}); fix them and convert again`
      )
   }
   for (const change of plan.changes) {
      const current = (await fs.exists(change.path)) ? await fs.read(change.path) : null
      if (current !== change.before) {
         throw new Error(`File '${change.path}' changed since the plan was made; compute the plan again`)
      }
   }
   for (const change of plan.changes) {
      if (change.after === null) {
         await fs.remove(change.path)
      } else {
         await fs.write(change.path, change.after)
      }
   }
}
