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
}

/** Version of a bundle, and whether its root index declares it. */
export interface OkfDetectedVersionInterface {
   version: string
   /** `false` when the root index has no `okf_version` and v0.2 is assumed. */
   declared: boolean
}
