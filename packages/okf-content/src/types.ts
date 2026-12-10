/**
 * @quatrain/okf-content - version module contract
 * @license AGPL-3.0-only
 */

import type {
   OkfDocumentInterface,
   OkfFrontmatterInterface,
   OkfIndexOptionsInterface,
   OkfIndexSectionInterface,
   OkfIssueInterface,
   OkfProfileInterface,
   OkfTrustTierType,
   OkfVersionModuleInterface,
} from '@quatrain/okf'

/**
 * What one OKF specification version provides to the content operations.
 *
 * Each version is implemented by its own module, registered in the foundation
 * (`Okf.registerVersion`). A released module is frozen: a fix touches only that module.
 */
export interface OkfContentVersionModuleInterface extends OkfVersionModuleInterface {
   /** Tells whether a file name holds a concept (markdown, not a reserved name). */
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
   validate(document: OkfDocumentInterface, profile?: OkfProfileInterface): OkfIssueInterface[]
   /** Trust tier of a concept under the rules of this version. */
   trustTier(frontmatter: Pick<OkfFrontmatterInterface, 'verified' | 'generated'>, now?: Date): OkfTrustTierType
   /** Renders an index file; `okfVersion: true` writes this module's version (root index only). */
   renderIndex(sections: OkfIndexSectionInterface[], options?: OkfIndexOptionsInterface): string
}

/** Version of a bundle, and whether its root index declares it. */
export interface OkfDetectedVersionInterface {
   version: string
   /** `false` when the root index has no `okf_version` and v0.2 is assumed. */
   declared: boolean
}
