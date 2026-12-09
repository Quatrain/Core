/**
 * @quatrain/okf - foundation contracts
 * @description Ports and contracts shared by every OKF package
 * @license AGPL-3.0-only
 */

/**
 * Port through which OKF packages read and write a bundle, whatever the storage.
 *
 * Paths are POSIX, relative to the bundle root; a leading `/` also designates the
 * bundle root. Implementations MUST refuse any path resolving outside the root.
 */
export interface BundleFileSystemInterface {
   /** Lists the files under a directory (default: the root), recursively, sorted. */
   list(dir?: string): Promise<string[]>
   /** Reads a file as UTF-8 text. */
   read(path: string): Promise<string>
   /** Writes a file as UTF-8 text, creating missing directories. */
   write(path: string, data: string): Promise<void>
   /** Removes a file; removing a missing file is not an error. */
   remove(path: string): Promise<void>
   /** Tells whether a file exists. */
   exists(path: string): Promise<boolean>
}

/** Upstream reference a version module is pinned to. */
export interface OkfSpecRefInterface {
   /** Upstream commit of the specification (versions are identified by commit). */
   commit: string
   /** URL of the specification text at that commit. */
   url: string
}

/**
 * Contract of a version module: one implementation per OKF specification version.
 *
 * The foundation only needs the identity of a module; content packages extend this
 * contract with parsing, validation and rendering.
 */
export interface OkfVersionModuleInterface {
   /** Specification version, `<major>.<minor>` (for example `0.3`). */
   readonly version: string
   /** Upstream reference the module is pinned to. */
   readonly specRef: OkfSpecRefInterface
}
