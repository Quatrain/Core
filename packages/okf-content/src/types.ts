/**
 * @quatrain/okf-content - version module contract
 * @license AGPL-3.0-only
 */

import type {
   OkfDocumentInterface,
   OkfFrontmatterInterface,
   OkfIndexOptionsInterface,
   OkfIndexSectionInterface,
   OkfProfileInterface,
   OkfTrustTierType,
   OkfVersionModuleInterface,
} from '@quatrain/okf'

/** Severity of a finding, as the upstream validator reports it. */
export type OkfFindingLevelType = 'error' | 'warning' | 'info'

/**
 * A problem found in a document.
 *
 * Codes follow the upstream validator of the version (`E0xx` errors, `W1xx` warnings,
 * `I2xx` information). `P0xx` codes come from the profile, `E9xx`/`W9xx` from rules
 * that exist only in a version without an upstream validator.
 */
export interface OkfFindingInterface {
   code: string
   level: OkfFindingLevelType
   message: string
   /** Frontmatter key concerned, with a dotted path for nested values. */
   key?: string
   /** 1-based line in the file, when known. */
   line?: number
   /** Bundle path of the file, for bundle-level results (`''` for the bundle itself). */
   file?: string
}

/** Options of a validation. */
export interface OkfValidateOptionsInterface {
   /** Instant used for freshness checks (`stale_after`); default: now. */
   now?: Date
}

/** Where a link target or a path field value leads (section 6 of v0.3). */
export type OkfResolvedPathType =
   | { kind: 'bundle'; path: string }
   | { kind: 'external' }

/** Index rendering options of a content module. */
export interface OkfContentIndexOptionsInterface extends OkfIndexOptionsInterface {
   /**
    * Existing frontmatter of the bundle-root index. Versions that define bundle metadata
    * keep it (v0.3 section 8.1); `okfVersion` overrides its `okf_version`.
    */
   rootFrontmatter?: Record<string, unknown>
}

/**
 * What one OKF specification version provides to the content operations.
 *
 * Each version is implemented by its own module, registered in the foundation
 * (`Okf.registerVersion`). A released module is frozen: a fix touches only that module.
 */
export interface OkfContentVersionModuleInterface extends OkfVersionModuleInterface {
   /** Tells whether a file name holds a concept (markdown, not reserved, not a dot-file). */
   isConceptFile(fileName: string): boolean
   /**
    * Reads a concept document.
    *
    * @throws {OkfFormatError} When the text is not a concept document.
    */
   parse(text: string): OkfDocumentInterface
   /** Writes a concept document. */
   serialize(document: OkfDocumentInterface): string
   /** Checks a concept against the specification of this version, then the profile. */
   validate(
      document: OkfDocumentInterface,
      profile?: OkfProfileInterface,
      options?: OkfValidateOptionsInterface
   ): OkfFindingInterface[]
   /** Trust tier of a concept under the rules of this version. */
   trustTier(frontmatter: Pick<OkfFrontmatterInterface, 'verified' | 'generated'>, now?: Date): OkfTrustTierType
   /**
    * Resolves a link target or path field value written in a file.
    *
    * @param fromFile - Bundle path of the file holding the value.
    * @param value - The value as written.
    */
   resolvePath(fromFile: string, value: string): OkfResolvedPathType
   /** Renders an index file; `okfVersion: true` writes this module's version (root index only). */
   renderIndex(sections: OkfIndexSectionInterface[], options?: OkfContentIndexOptionsInterface): string
   /**
    * Checks a whole bundle (reserved files, links, path fields, then each concept).
    * Without it, each concept is checked with `validate`.
    */
   validateBundle?(
      bundle: OkfBundleViewInterface,
      profile?: OkfProfileInterface,
      options?: OkfValidateOptionsInterface
   ): Promise<OkfFindingInterface[]>
}

/** One file written or removed by a plan. */
export interface OkfFileChangeInterface {
   /** Bundle path. */
   path: string
   /** Content the plan was computed from; `null` when the file did not exist. */
   before: string | null
   /** New content; `null` removes the file. */
   after: string | null
}

/** Result of a content operation: nothing is written until the plan is applied. */
export interface OkfPlanInterface {
   changes: OkfFileChangeInterface[]
   findings: OkfFindingInterface[]
}

/** Who acts, and when (never read from the environment by the operations). */
export interface OkfActionContextInterface {
   /** Actor (section 7): `<producer>/<version>` or `<scheme>:<id>`. */
   by: string
   now: Date
   /**
    * Content hash written by operations that write a body (RFC-001 §16): on by default
    * with producer `quatrain`; `false` turns it off.
    */
   contentHash?: { producer?: string } | false
}

/** Read access to a bundle, as version modules need it for bundle-level checks. */
export interface OkfBundleViewInterface {
   readonly fs: import('@quatrain/okf').BundleFileSystemInterface
   /** Files of the bundle, sorted, dot-paths excluded. */
   readonly files: string[]
   readonly version: string
   /** Whether the root index declares `okf_version`. */
   readonly declared: boolean
}

/** Version of a bundle, and whether its root index declares it. */
export interface OkfDetectedVersionInterface {
   version: string
   /** `false` when the root index has no `okf_version` and v0.2 is assumed. */
   declared: boolean
}

/** One adjacent conversion step. Never writes: works on an in-memory file map. */
export interface OkfConversionInterface {
   from: string
   to: string
   /** Rewrites `files` (bundle path -> text) in place and returns findings. */
   convert(
      files: Map<string, string>,
      options: OkfConvertOptionsInterface,
      ctx: OkfActionContextInterface
   ): OkfFindingInterface[]
}

/** Options of `OkfContent.convert`. */
export interface OkfConvertOptionsInterface {
   /** Target version; default `Okf.latestVersion`. */
   to?: string
   /** Source version, overriding detection (for a bundle that does not declare 0.1). */
   from?: string
   /** Root metadata written by the 0.2 -> 0.3 step; never invented when missing. */
   root?: { title?: string; description?: string; license?: string }
}
