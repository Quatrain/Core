/**
 * @quatrain/okf-content - OkfContent
 * @description Entry point of the versioned OKF content operations
 * @license AGPL-3.0-only
 */

import { BundleFileSystemInterface, Okf, OkfFormatError, parseOkfDocument } from '@quatrain/okf'
import { OkfContentVersionModuleInterface, OkfDetectedVersionInterface } from './types'
import { okfV0_2 } from './versions/v0_2'
import { okfV0_3 } from './versions/v0_3'

/** Version assumed when a bundle does not declare one (upstream §12.1 tolerance). */
export const OKF_DEFAULT_VERSION = '0.2'

/** Version modules shipped with this package, registered on load. */
export const OKF_BUILT_IN_VERSIONS: readonly OkfContentVersionModuleInterface[] = [okfV0_2, okfV0_3]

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
}

OkfContent.registerBuiltInVersions()
