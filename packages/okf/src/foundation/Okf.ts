/**
 * @quatrain/okf - foundation
 * @description Base class of the OKF packages: adapter and version registries, logger,
 *    shared static helpers
 * @license AGPL-3.0-only
 */

import { Core } from '@quatrain/core'
import { isOkfDatetime, okfDatetime, OkfActorInterface, parseOkfActor } from '../document/provenance'
import { OkfPathEscapeError, OkfUnsupportedVersionError } from './errors'
import { BundleFileSystemInterface, OkfVersionModuleInterface } from './types'

const VERSION_PATTERN = /^\d+\.\d+$/

/**
 * Foundation of the OKF packages, following the Core registry convention.
 *
 * - **Adapters**: bundle file systems registered by alias (`addAdapter` / `getAdapter`).
 * - **Versions**: one module per specification version (`registerVersion` / `getVersion`);
 *   `latestVersion` is the highest registered one.
 * - **Statics**: actor parsing, datetimes and bundle path normalisation, identical for
 *   every version.
 */
export class Okf extends Core {
   /** Logger scope of the OKF packages. */
   static readonly logger = this.addLogger('Okf')
   /** Alias of the adapter returned when none is requested. */
   static defaultAdapter = ''

   protected static _adapters: { [alias: string]: BundleFileSystemInterface } = {}
   protected static _versions: Map<string, OkfVersionModuleInterface> = new Map()

   // ---- adapters ---------------------------------------------------------------

   /**
    * Registers a bundle file system under an alias.
    *
    * @param adapter - The file system (for example a `NodeBundleFileSystem`).
    * @param alias - Registry identifier.
    * @param setDefault - Whether it becomes the default adapter.
    */
   static addAdapter(adapter: BundleFileSystemInterface, alias: string, setDefault = false): void {
      if (!alias) {
         throw new Error('Okf.addAdapter: "alias" is required and cannot be empty')
      }
      Okf._adapters[alias] = adapter
      Okf.logger.debug(`Added OKF adapter ${adapter.constructor.name} with alias '${alias}'`)
      if (setDefault) {
         Okf.defaultAdapter = alias
      }
   }

   /**
    * Returns a registered bundle file system.
    *
    * @param alias - Registry identifier, default adapter when omitted.
    * @throws {Error} If the alias is not registered.
    */
   static getAdapter<T extends BundleFileSystemInterface = BundleFileSystemInterface>(
      alias: string = Okf.defaultAdapter
   ): T {
      const adapter = Okf._adapters[alias]
      if (!adapter) {
         throw new Error(`Unknown OKF adapter alias: '${alias}'`)
      }
      return adapter as T
   }

   /** Removes every registered adapter (test isolation, application shutdown). */
   static clearAdapters(): void {
      Okf._adapters = {}
      Okf.defaultAdapter = ''
   }

   // ---- versions ---------------------------------------------------------------

   /**
    * Registers the module implementing one specification version.
    *
    * Registering the same module twice is a no-op; a different module for an already
    * registered version is refused (released modules are frozen).
    *
    * @throws {Error} On a malformed version or a conflicting module.
    */
   static registerVersion(module: OkfVersionModuleInterface): void {
      const version = module?.version
      if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
         throw new Error(
            `Okf.registerVersion: invalid version '${String(version)}', expected <major>.<minor>`
         )
      }
      const current = Okf._versions.get(version)
      if (current === module) {
         return
      }
      if (current) {
         throw new Error(`Okf.registerVersion: OKF version '${version}' is already registered`)
      }
      Okf._versions.set(version, module)
      Okf.logger.debug(`Registered OKF version module ${version}`)
   }

   /**
    * Returns the module of a version.
    *
    * @throws {OkfUnsupportedVersionError} If the version is not registered.
    */
   static getVersion<T extends OkfVersionModuleInterface = OkfVersionModuleInterface>(
      version: string
   ): T {
      const module = Okf._versions.get(version)
      if (!module) {
         throw new OkfUnsupportedVersionError(version, Okf.versions)
      }
      return module as T
   }

   /** Tells whether a version is registered. */
   static hasVersion(version: string): boolean {
      return Okf._versions.has(version)
   }

   /** Registered versions, ascending. */
   static get versions(): string[] {
      return [...Okf._versions.keys()].sort(Okf.compareVersions)
   }

   /**
    * Highest registered version, the default target for writing.
    *
    * @throws {OkfUnsupportedVersionError} If no version is registered.
    */
   static get latestVersion(): string {
      const versions = Okf.versions
      if (versions.length === 0) {
         throw new OkfUnsupportedVersionError(undefined, [])
      }
      return versions[versions.length - 1]
   }

   /** Removes every registered version (test isolation). */
   static clearVersions(): void {
      Okf._versions = new Map()
   }

   /**
    * Compares two `<major>.<minor>` versions numerically (`0.2` < `0.10`).
    *
    * @returns A negative number, zero or a positive number, as `Array.prototype.sort` expects.
    */
   static compareVersions(a: string, b: string): number {
      const [aMajor, aMinor] = a.split('.').map(Number)
      const [bMajor, bMinor] = b.split('.').map(Number)
      return aMajor - bMajor || aMinor - bMinor
   }

   // ---- shared statics ---------------------------------------------------------

   /**
    * Reads an actor: `human:<id>`, `process:<id>` or `<producer>/<version>`.
    *
    * @returns Its kind and identifier, or `undefined` when it follows none of these forms.
    */
   static parseActor(actor: unknown): OkfActorInterface | undefined {
      return parseOkfActor(actor)
   }

   /** Datetime of an instant in the form OKF expects (UTC, whole seconds). */
   static datetime(instant: Date = new Date()): string {
      return okfDatetime(instant)
   }

   /** Tells whether a value is an ISO 8601 datetime with an explicit UTC offset. */
   static isDatetime(value: unknown): value is string {
      return isOkfDatetime(value)
   }

   /**
    * Normalises a bundle path: POSIX separators, no leading `/` (which designates the
    * bundle root), no `.` or `..` segments.
    *
    * @throws {OkfPathEscapeError} If the path resolves outside the bundle root.
    */
   static normalizeBundlePath(value: string): string {
      const segments: string[] = []
      for (const segment of value.replace(/\\/g, '/').split('/')) {
         if (segment === '' || segment === '.') {
            continue
         }
         if (segment === '..') {
            if (segments.length === 0) {
               throw new OkfPathEscapeError(value)
            }
            segments.pop()
            continue
         }
         segments.push(segment)
      }
      return segments.join('/')
   }
}
