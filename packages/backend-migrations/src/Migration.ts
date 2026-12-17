import { Core } from '@quatrain/core'
import { MigrationError } from './MigrationError'
import type {
   MigrationLoaderInterface,
   MigrationTargetInterface,
} from './types'

/**
 * Central static registry and logging facade for the migration engine.
 * Manages ordered migration loaders and aliased migration targets.
 */
export class Migration extends Core {
   /** Scoped logger instance for the migration domain. */
   static readonly logger = this.addLogger('Migration')

   /** Alias of the default migration target. */
   static defaultTarget = ''

   private static readonly _loaders: MigrationLoaderInterface[] = []
   private static readonly _targets: Map<string, MigrationTargetInterface> =
      new Map()

   /**
    * Appends a migration loader to the ordered loader registry.
    *
    * @param loader - Loader implementation to register.
    */
   static addLoader(loader: MigrationLoaderInterface): void {
      this._loaders.push(loader)
   }

   /**
    * Returns all registered migration loaders in insertion order.
    *
    * @returns Ordered list of registered loaders.
    */
   static getLoaders(): MigrationLoaderInterface[] {
      return [...this._loaders]
   }

   /**
    * Removes all registered migration loaders.
    */
   static clearLoaders(): void {
      this._loaders.length = 0
   }

   /**
    * Registers a migration target under the given alias.
    * The first target added automatically becomes the default target.
    *
    * @param target - Migration target instance.
    * @param alias - Unique alias identifying the target.
    * @param setDefault - When true, sets this alias as the default target.
    */
   static addTarget(
      target: MigrationTargetInterface,
      alias: string,
      setDefault = false
   ): void {
      if (this._targets.size === 0 || setDefault) {
         this.defaultTarget = alias
      }
      this._targets.set(alias, target)
   }

   /**
    * Resolves a registered migration target by alias, or the default target when omitted.
    *
    * @param alias - Optional target alias.
    * @returns Resolved migration target.
    * @throws {MigrationError} With code `M006` when the alias is unknown or no target is registered.
    */
   static getTarget(alias?: string): MigrationTargetInterface {
      const resolvedAlias = alias ?? this.defaultTarget
      if (!resolvedAlias) {
         throw new MigrationError(
            'M006',
            'No default migration target is registered'
         )
      }
      const target = this._targets.get(resolvedAlias)
      if (!target) {
         throw new MigrationError(
            'M006',
            `Unknown migration target '${resolvedAlias}'`
         )
      }
      return target
   }

   /**
    * Removes all registered migration targets and resets the default target alias.
    */
   static clearTargets(): void {
      this._targets.clear()
      this.defaultTarget = ''
   }
}
