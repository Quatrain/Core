/**
 * @quatrain/okf-content - OkfContent
 * @description Entry point of the versioned OKF content operations
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, Okf, OkfFormatError, OkfProfileInterface, parseOkfDocument } from '@quatrain/okf'
import { isAlias, isMap, isPair, isScalar, parseDocument } from 'yaml'
import { baseName, OkfBundle, OkfConceptFilterInterface } from './bundle/OkfBundle'
import * as operations from './operations/concepts'
import * as bundleOperations from './operations/bundleOperations'
import { conversionChain } from './conversions'
import { checkContentHash, contentHash, contentHashKey, OkfContentProfileInterface } from './hash/contentHash'
import {
   OkfActionContextInterface,
   OkfContentVersionModuleInterface,
   OkfConvertOptionsInterface,
   OkfDetectedVersionInterface,
   OkfFileChangeInterface,
   OkfFindingInterface,
   OkfPlanInterface,
   OkfValidateOptionsInterface,
} from './types'
import { okfV0_2 } from './versions/v0_2'
import { okfV0_3 } from './versions/v0_3'

/** Version assumed when a bundle does not declare one (upstream §12.1 tolerance). */
export const OKF_DEFAULT_VERSION = '0.2'

/** Version modules shipped with this package, registered on load. */
export const OKF_BUILT_IN_VERSIONS: readonly OkfContentVersionModuleInterface[] = [okfV0_2, okfV0_3]

function lineEnd(text: string, from: number): number {
   const index = text.indexOf('\n', from)
   return index < 0 ? text.length : index + 1
}

const HASH_YAML_PARSE_OPTIONS = {
   version: '1.2' as const,
   schema: 'core' as const,
   uniqueKeys: true,
   prettyErrors: false,
}

type SpliceHashResultType = { ok: true; text: string } | { ok: false; reason: string }

function hashColumnAt(block: string, offset: number): number {
   if (offset <= 0) {
      return 0
   }
   const prevNewline = block.lastIndexOf('\n', offset - 1)
   return prevNewline < 0 ? offset : offset - (prevNewline + 1)
}

function isHashRootMapIndented(block: string, rootMap: { items: unknown[] }): boolean {
   for (const item of rootMap.items) {
      if (isPair(item) && item.key && typeof item.key === 'object' && 'range' in item.key) {
         const range = (item.key as { range?: readonly number[] | null }).range
         if (range && hashColumnAt(block, range[0]) !== 0) {
            return true
         }
      }
   }
   return false
}

function readsBackAsPlainHashString(value: string): boolean {
   if (
      value === '' ||
      /[\r\n\u0085\u2028\u2029\x00-\x1f\x7f]/.test(value) ||
      value.trim() !== value
   ) {
      return false
   }
   const doc = parseDocument(`k: ${value}\n`, HASH_YAML_PARSE_OPTIONS)
   if (doc.errors.length > 0 || !isMap(doc.contents)) {
      return false
   }
   const data = doc.toJS() as Record<string, unknown>
   return typeof data?.k === 'string' && data.k === value
}

function isHashPlainObject(value: unknown): value is Record<string, unknown> {
   return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
}

function hashValuesDeepEqual(a: unknown, b: unknown): boolean {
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
         if (!hashValuesDeepEqual(a[i], b[i])) {
            return false
         }
      }
      return true
   }
   if (isHashPlainObject(a) && isHashPlainObject(b)) {
      const aKeys = Object.keys(a)
      const bKeys = Object.keys(b)
      if (aKeys.length !== bKeys.length) {
         return false
      }
      for (const key of aKeys) {
         if (!Object.prototype.hasOwnProperty.call(b, key) || !hashValuesDeepEqual(a[key], b[key])) {
            return false
         }
      }
      return true
   }
   return false
}

function verifyHashSplice(
   originalBlock: string,
   editedBlock: string,
   hashKey: string,
   hashValue: string
): boolean {
   const origDoc = parseDocument(originalBlock, HASH_YAML_PARSE_OPTIONS)
   const nextDoc = parseDocument(editedBlock, HASH_YAML_PARSE_OPTIONS)
   if (origDoc.errors.length > 0 || nextDoc.errors.length > 0 || !isMap(nextDoc.contents)) {
      return false
   }
   const origData = origDoc.contents === null ? {} : origDoc.toJS()
   const nextData = nextDoc.toJS()
   if (!isHashPlainObject(origData) || !isHashPlainObject(nextData)) {
      return false
   }
   if (typeof nextData[hashKey] !== 'string' || nextData[hashKey] !== hashValue) {
      return false
   }
   for (const key of Object.keys(origData)) {
      if (key === hashKey) {
         continue
      }
      if (!Object.prototype.hasOwnProperty.call(nextData, key) || !hashValuesDeepEqual(origData[key], nextData[key])) {
         return false
      }
   }
   for (const key of Object.keys(nextData)) {
      if (key !== hashKey && !Object.prototype.hasOwnProperty.call(origData, key)) {
         return false
      }
   }
   return true
}

/**
 * Splices or inserts a content hash scalar in frontmatter without re-serialising other keys.
 * Refuses empty scalars, anchors/aliases, multi-line/block scalars, flow mappings, indented
 * root mappings, and any splice that fails post-edit reparse verification.
 *
 * @param text - Full concept file text.
 * @param hashKey - Frontmatter key holding the content hash.
 * @param hashValue - Computed content hash string.
 * @returns Updated text or failure reason.
 */
function spliceContentHash(text: string, hashKey: string, hashValue: string): SpliceHashResultType {
   const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
   const content = text.slice(bom.length)
   const firstEnd = lineEnd(content, 0)
   const firstLine = content.slice(0, firstEnd).replace(/\r?\n$/, '')
   if (firstLine !== '---' || (firstEnd === content.length && !content.endsWith('\n'))) {
      return { ok: false, reason: 'non-standard frontmatter fence' }
   }
   const eol = content.slice(firstEnd - 2, firstEnd) === '\r\n' ? '\r\n' : '\n'
   let closeStart = -1
   let cursor = firstEnd
   while (cursor < content.length) {
      const end = lineEnd(content, cursor)
      if (content.slice(cursor, end).replace(/\r?\n$/, '') === '---') {
         closeStart = cursor
         break
      }
      cursor = end
   }
   if (closeStart < 0) {
      return { ok: false, reason: 'non-standard frontmatter fence' }
   }

   const block = content.slice(firstEnd, closeStart)
   const parsed = parseDocument(block, HASH_YAML_PARSE_OPTIONS)
   if (parsed.errors.length > 0) {
      return { ok: false, reason: 'frontmatter could not be parsed' }
   }
   if (parsed.contents !== null && !isMap(parsed.contents)) {
      return { ok: false, reason: 'frontmatter is not a mapping' }
   }
   if (isMap(parsed.contents) && parsed.contents.flow) {
      return { ok: false, reason: 'inside a flow mapping' }
   }
   if (isMap(parsed.contents) && isHashRootMapIndented(block, parsed.contents)) {
      return { ok: false, reason: 'root mapping is indented' }
   }

   let nextBlock: string | undefined
   if (isMap(parsed.contents)) {
      for (const item of parsed.contents.items) {
         if (isPair(item) && isScalar(item.key) && String(item.key.value) === hashKey) {
            if (item.value === null || item.value === undefined) {
               return { ok: false, reason: 'empty scalar' }
            }
            if (isAlias(item.value)) {
               return { ok: false, reason: 'anchor or alias' }
            }
            if (!isScalar(item.value) || !item.value.range) {
               return { ok: false, reason: 'not a single-line scalar' }
            }
            if (typeof item.value.anchor === 'string' && item.value.anchor !== '') {
               return { ok: false, reason: 'anchor or alias' }
            }
            const style = item.value.type
            if (style === 'BLOCK_LITERAL' || style === 'BLOCK_FOLDED') {
               return { ok: false, reason: 'multi-line or block scalar' }
            }
            if (style !== 'PLAIN' && style !== 'QUOTE_SINGLE' && style !== 'QUOTE_DOUBLE') {
               return { ok: false, reason: 'multi-line or block scalar' }
            }
            const start = item.value.range[0]
            let end = item.value.range[1]
            const raw = block.slice(start, end)
            if (/[\r\n]/.test(raw)) {
               return { ok: false, reason: 'multi-line or block scalar' }
            }
            if (style === 'QUOTE_DOUBLE' && (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"'))) {
               return { ok: false, reason: 'multi-line or block scalar' }
            }
            if (style === 'QUOTE_SINGLE' && (raw.length < 2 || !raw.startsWith("'") || !raw.endsWith("'"))) {
               return { ok: false, reason: 'multi-line or block scalar' }
            }
            if (style === 'PLAIN') {
               while (end > start && (block[end - 1] === ' ' || block[end - 1] === '\t')) {
                  end -= 1
               }
               if (end <= start) {
                  return { ok: false, reason: 'empty scalar' }
               }
            }
            let replacement: string
            if (style === 'PLAIN' && readsBackAsPlainHashString(hashValue)) {
               replacement = hashValue
            } else if (
               style === 'QUOTE_SINGLE' &&
               !hashValue.includes("'") &&
               !/[\r\n\u0085\u2028\u2029]/.test(hashValue)
            ) {
               replacement = `'${hashValue}'`
            } else {
               replacement = JSON.stringify(hashValue)
            }
            nextBlock = block.slice(0, start) + replacement + block.slice(end)
            break
         }
      }
   }

   if (nextBlock === undefined) {
      const prefix = block !== '' && !block.endsWith('\n') ? `${block}${eol}` : block
      nextBlock = `${prefix}${hashKey}: ${JSON.stringify(hashValue)}${eol}`
   }

   if (!verifyHashSplice(block, nextBlock, hashKey, hashValue)) {
      return { ok: false, reason: 'edited frontmatter did not reparse as expected' }
   }

   return {
      ok: true,
      text: bom + content.slice(0, firstEnd) + nextBlock + content.slice(closeStart),
   }
}

/**
 * Versioned OKF content: detects the version of a bundle and gives its module.
 *
 * Content operations (create, validate, index, convert…) are added on top of the
 * version modules; each delegates to the module of the bundle version.
 */
export class OkfContent extends Okf {
   /** Registers the built-in version modules; safe to call more than once. */
   static registerBuiltInVersions(): void {
      for (const module of OKF_BUILT_IN_VERSIONS) {
         Okf.registerVersion(module)
      }
   }

   /**
    * Returns the content module of a version.
    *
    * @throws {OkfUnsupportedVersionError} If the version is not registered.
    */
   static module(version: string): OkfContentVersionModuleInterface {
      return Okf.getVersion<OkfContentVersionModuleInterface>(version)
   }

   /**
    * Detects the version of a bundle from the `okf_version` of its root `index.md`.
    *
    * A missing root index, frontmatter or `okf_version` means v0.2, reported with
    * `declared: false`.
    *
    * @throws {OkfUnsupportedVersionError} If the declared version is not registered.
    */
   static async detectVersion(bundle: BundleFileSystemInterface): Promise<OkfDetectedVersionInterface> {
      if (!(await bundle.exists('index.md'))) {
         return { version: OKF_DEFAULT_VERSION, declared: false }
      }
      let declared: unknown
      try {
         declared = parseOkfDocument(await bundle.read('index.md')).frontmatter.okf_version
      } catch (error) {
         if (error instanceof OkfFormatError) {
            return { version: OKF_DEFAULT_VERSION, declared: false }
         }
         throw error
      }
      if (declared === undefined || declared === null || declared === '') {
         return { version: OKF_DEFAULT_VERSION, declared: false }
      }
      const version = typeof declared === 'number' ? declared.toFixed(1) : String(declared)
      OkfContent.module(version)
      return { version, declared: true }
   }

   /**
    * Opens a bundle with the module of its version.
    *
    * @throws {OkfUnsupportedVersionError} If the declared version is not registered.
    */
   static async openBundle(fs: BundleFileSystemInterface): Promise<OkfBundle> {
      const { version, declared } = await OkfContent.detectVersion(fs)
      const module = OkfContent.module(version)
      const files = (await fs.list()).filter((path) => !path.split('/').some((segment) => segment.startsWith('.')))
      let meta: Record<string, unknown> = {}
      if (files.includes('index.md')) {
         try {
            meta = OkfBundle.metaOf(module.parse(await fs.read('index.md')))
         } catch (error) {
            if (!(error instanceof OkfFormatError)) {
               throw error
            }
         }
      }
      return new OkfBundle(fs, files, version, declared, module, meta)
   }

   /**
    * Checks a bundle: the bundle-level rules of its version module when it has them,
    * else each concept, then the content hash of each concept (`X001`-`X003`, RFC-001
    * §16). Adds `W125` when the bundle does not declare its version.
    */
   static async validate(
      bundle: OkfBundle,
      options: OkfValidateOptionsInterface & { profile?: OkfContentProfileInterface; strict?: boolean } = {}
   ): Promise<OkfFindingInterface[]> {
      const findings = await OkfContent.validateFormat(bundle, options)
      for await (const concept of bundle.concepts()) {
         for (const finding of checkContentHash(concept.document, { ...options.profile?.contentHash, strict: options.strict })) {
            findings.push({ ...finding, file: concept.path })
         }
      }
      return findings
   }

   /** Format checks only (specification and profile), without the content checks. */
   protected static async validateFormat(
      bundle: OkfBundle,
      options: OkfValidateOptionsInterface & { profile?: OkfProfileInterface } = {}
   ): Promise<OkfFindingInterface[]> {
      const findings: OkfFindingInterface[] = []
      if (!bundle.declared) {
         const file = bundle.files.includes('index.md') ? 'index.md' : ''
         findings.push({
            code: 'W125',
            level: 'warning',
            file,
            message: 'declare the bundle version with okf_version in a bundle-root index.md (section 8.1)',
         })
      }
      if (bundle.module.validateBundle) {
         return [...findings, ...(await bundle.module.validateBundle(bundle, options.profile, options))]
      }
      for (const path of bundle.files) {
         if (!bundle.isConceptPath(path)) {
            continue
         }
         try {
            const document = bundle.module.parse(await bundle.fs.read(path))
            for (const finding of bundle.module.validate(document, options.profile, options)) {
               findings.push({ ...finding, file: path })
            }
         } catch (error) {
            if (!(error instanceof OkfFormatError)) {
               throw error
            }
            findings.push({ code: 'E900', level: 'error', file: path, message: error.message })
         }
      }
      return findings
   }

   /** Plans a new concept. See `createConcept`. */
   static createConcept(bundle: OkfBundle, input: operations.OkfNewConceptInputInterface, ctx: OkfActionContextInterface): Promise<OkfPlanInterface> {
      return operations.createConcept(bundle, input, ctx)
   }

   /** Plans a meaningful change record. See `touchConcept`. */
   static touchConcept(bundle: OkfBundle, id: string, ctx: OkfActionContextInterface): Promise<OkfPlanInterface> {
      return operations.touchConcept(bundle, id, ctx)
   }

   /** Plans a verification event. See `verifyConcept`. */
   static verifyConcept(bundle: OkfBundle, id: string, ctx: OkfActionContextInterface): Promise<OkfPlanInterface> {
      return operations.verifyConcept(bundle, id, ctx)
   }

   /** Plans a deprecation. See `deprecateConcept`. */
   static deprecateConcept(
      bundle: OkfBundle,
      id: string,
      options: { supersededBy?: string },
      ctx: OkfActionContextInterface
   ): Promise<OkfPlanInterface> {
      return operations.deprecateConcept(bundle, id, options, ctx)
   }

   /** Plans a move with a deprecated stub at the old path. See `moveConcept`. */
   static moveConcept(bundle: OkfBundle, from: string, to: string, ctx: OkfActionContextInterface): Promise<OkfPlanInterface> {
      return bundleOperations.moveConcept(bundle, from, to, ctx)
   }

   /** Plans the regeneration of the index files. See `regenerateIndexes`. */
   static regenerateIndexes(bundle: OkfBundle): Promise<OkfPlanInterface> {
      return bundleOperations.regenerateIndexes(bundle)
   }

   /** Summarises concepts: trust, freshness, lifecycle. See `scan`. */
   static scan(bundle: OkfBundle, filter?: OkfConceptFilterInterface): Promise<bundleOperations.OkfScanRowInterface[]> {
      return bundleOperations.scan(bundle, filter)
   }

   /** Plans a sub-bundle from seed concepts. See `compose`. */
   static compose(bundle: OkfBundle, manifest: bundleOperations.OkfComposeManifestInterface): Promise<OkfPlanInterface> {
      return bundleOperations.compose(bundle, manifest)
   }

   /**
    * Plans the conversion of a bundle to a newer OKF version (RFC-001 §5.3).
    *
    * Never writes to the source: returns a plan with the changed files and findings.
    */
   static async convert(
      source: OkfBundle | BundleFileSystemInterface,
      options: OkfConvertOptionsInterface = {},
      ctx: OkfActionContextInterface
   ): Promise<OkfPlanInterface> {
      operations.assertContext(ctx)
      const fs = source instanceof OkfBundle ? source.fs : source
      let from: string
      if (options.from !== undefined) {
         from = options.from
      } else if (source instanceof OkfBundle) {
         from = source.version
      } else {
         let detected: string | undefined
         if (await fs.exists('index.md')) {
            try {
               const declared = parseOkfDocument(await fs.read('index.md')).frontmatter.okf_version
               if (declared === '0.1' || declared === 0.1) {
                  detected = '0.1'
               }
            } catch (error) {
               if (!(error instanceof OkfFormatError)) {
                  throw error
               }
            }
         }
         from = detected ?? (await OkfContent.detectVersion(fs)).version
      }

      const target = options.to ?? Okf.latestVersion
      const targetModule = OkfContent.module(target)
      const chain = conversionChain(from, target)
      if (chain.length === 0) {
         return { changes: [], findings: [] }
      }

      const paths =
         source instanceof OkfBundle
            ? source.files
            : (await fs.list()).filter((path) => !path.split('/').some((segment) => segment.startsWith('.')))
      const originals = new Map<string, string>()
      const files = new Map<string, string>()
      for (const path of paths) {
         const text = await fs.read(path)
         originals.set(path, text)
         files.set(path, text)
      }

      const findings: OkfFindingInterface[] = []
      for (const step of chain) {
         findings.push(...step.convert(files, options, ctx))
      }

      if (ctx.contentHash !== false) {
         const refusedFiles = new Set(
            findings
               .filter(
                  (finding) =>
                     finding.file !== undefined &&
                     (finding.code === 'C006' || finding.code === 'C010' || finding.code === 'C013')
               )
               .map((finding) => finding.file!)
         )
         const hashKey = contentHashKey(ctx.contentHash?.producer)
         for (const [path, text] of files.entries()) {
            if (
               refusedFiles.has(path) ||
               text === originals.get(path) ||
               !targetModule.isConceptFile(baseName(path))
            ) {
               continue
            }
            try {
               const document = targetModule.parse(text)
               if (typeof document.frontmatter.type !== 'string' || document.frontmatter.type.trim() === '') {
                  continue
               }
               const spliced = spliceContentHash(text, hashKey, contentHash(document.body))
               if (!spliced.ok) {
                  findings.push({
                     code: 'C010',
                     level: 'error',
                     file: path,
                     key: hashKey,
                     message: `${hashKey} in ${path} cannot be updated in place (${spliced.reason}); update it by hand and convert again`,
                  })
                  const original = originals.get(path)
                  if (original !== undefined) {
                     files.set(path, original)
                  }
                  continue
               }
               files.set(path, spliced.text)
            } catch (error) {
               if (!(error instanceof OkfFormatError)) {
                  throw error
               }
            }
         }
      }

      const allPaths = [...new Set([...originals.keys(), ...files.keys()])].sort()
      const changes: OkfFileChangeInterface[] = []
      for (const path of allPaths) {
         const before = originals.has(path) ? originals.get(path)! : null
         const after = files.has(path) ? files.get(path)! : null
         if (before !== after) {
            changes.push({ path, before, after })
         }
      }
      return { changes, findings }
   }

   /** Writes a plan, refusing files changed since it was made. */
   static applyPlan(fs: BundleFileSystemInterface, plan: OkfPlanInterface): Promise<void> {
      return operations.applyPlan(fs, plan)
   }
}

OkfContent.registerBuiltInVersions()
