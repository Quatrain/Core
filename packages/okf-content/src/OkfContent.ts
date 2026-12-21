/**
 * @quatrain/okf-content - OkfContent
 * @description Entry point of the versioned OKF content operations
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, Okf, OkfFormatError, OkfProfileInterface, parseOkfDocument } from '@quatrain/okf'
import { isMap, isPair, isScalar, parseDocument } from 'yaml'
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

function spliceContentHash(text: string, hashKey: string, hashValue: string): string {
   const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
   const content = text.slice(bom.length)
   const firstEnd = lineEnd(content, 0)
   const firstLine = content.slice(0, firstEnd).replace(/\r?\n$/, '')
   if (firstLine !== '---' || (firstEnd === content.length && !content.endsWith('\n'))) {
      return text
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
      return text
   }

   const block = content.slice(firstEnd, closeStart)
   const parsed = parseDocument(block, {
      version: '1.2',
      schema: 'core',
      uniqueKeys: true,
      prettyErrors: false,
   })
   if (parsed.errors.length > 0) {
      return text
   }
   if (parsed.contents !== null && (!isMap(parsed.contents) || parsed.contents.flow)) {
      return text
   }

   if (isMap(parsed.contents)) {
      for (const item of parsed.contents.items) {
         if (isPair(item) && isScalar(item.key) && String(item.key.value) === hashKey) {
            if (!isScalar(item.value) || !item.value.range) {
               return text
            }
            const style = item.value.type
            if (style !== 'PLAIN' && style !== 'QUOTE_SINGLE' && style !== 'QUOTE_DOUBLE') {
               return text
            }
            const start = item.value.range[0]
            let end = item.value.range[1]
            const raw = block.slice(start, end)
            if (/[\r\n]/.test(raw)) {
               return text
            }
            if (style === 'PLAIN') {
               while (end > start && (block[end - 1] === ' ' || block[end - 1] === '\t')) {
                  end -= 1
               }
            }
            const replacement =
               style === 'QUOTE_DOUBLE'
                  ? `"${hashValue}"`
                  : style === 'QUOTE_SINGLE'
                    ? `'${hashValue}'`
                    : hashValue
            const nextBlock = block.slice(0, start) + replacement + block.slice(end)
            return bom + content.slice(0, firstEnd) + nextBlock + content.slice(closeStart)
         }
      }
   }

   const prefix = block !== '' && !block.endsWith('\n') ? `${block}${eol}` : block
   return `${bom}${content.slice(0, firstEnd)}${prefix}${hashKey}: ${hashValue}${eol}${content.slice(closeStart)}`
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
         const hashKey = contentHashKey(ctx.contentHash?.producer)
         for (const [path, text] of files.entries()) {
            if (text === originals.get(path) || !targetModule.isConceptFile(baseName(path))) {
               continue
            }
            try {
               const document = targetModule.parse(text)
               if (typeof document.frontmatter.type !== 'string' || document.frontmatter.type.trim() === '') {
                  continue
               }
               files.set(path, spliceContentHash(text, hashKey, contentHash(document.body)))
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
