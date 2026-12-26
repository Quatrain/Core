import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { migrationChecksum } from '../checksum'
import { engineError } from '../MigrationError'
import type {
   MigrationContextInterface,
   MigrationInterface,
   MigrationLoaderInterface,
} from '../types'

const DEFAULT_EXTENSIONS = ['.js', '.cjs', '.mjs']
const CODE_FILE_PATTERN = /^(\d+)_([^.]+)\.[^.]+$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
   typeof value === 'object' && value !== null && !Array.isArray(value)

const defaultImporter = (absolutePath: string): Promise<unknown> =>
   import(pathToFileURL(absolutePath).href)

/**
 * Configuration options for `CodeMigrationLoader`.
 */
export interface CodeMigrationLoaderOptionsInterface {
   /** Directory containing code migration files. */
   directory: string
   /** Accepted file extensions including leading dot. Defaults to `['.js', '.cjs', '.mjs']`. */
   extensions?: string[]
   /** Optional dynamic module importer; defaults to Node ESM `import()` via `pathToFileURL`. */
   importer?: (absolutePath: string) => Promise<unknown>
}

/**
 * Migration loader for JavaScript/TypeScript code modules.
 * Dynamically imports accepted files from the configured directory and validates their exports.
 */
export class CodeMigrationLoader implements MigrationLoaderInterface {
   private readonly _directory: string
   private readonly _extensions: string[]
   private readonly _importer: (absolutePath: string) => Promise<unknown>

   /**
    * Creates a new `CodeMigrationLoader`.
    *
    * @param options - Loader configuration including migrations directory, optional extensions, and optional importer.
    */
   constructor(options: CodeMigrationLoaderOptionsInterface) {
      this._directory = options.directory
      this._extensions = options.extensions
         ? [...options.extensions]
         : [...DEFAULT_EXTENSIONS]
      this._importer = options.importer ?? defaultImporter
   }

   /**
    * Determines whether this loader accepts the given file name.
    * Matches configured extensions and always rejects TypeScript declaration files (`.d.ts`).
    *
    * @param fileName - Bare migration file name.
    * @returns True when `fileName` ends with an accepted extension and is not a `.d.ts` file.
    */
   accepts(fileName: string): boolean {
      if (fileName.endsWith('.d.ts')) {
         return false
      }
      return this._extensions.some((extension) => fileName.endsWith(extension))
   }

   /**
    * Imports and validates a code migration module into a `MigrationInterface`.
    * Resolves `module.default ?? module`, checks for an `up` function and optional metadata
    * fields, and binds `this` to the exported module object when invoking `up`.
    *
    * @param fileName - Bare migration file name.
    * @param content - Raw file bytes used to compute the checksum.
    * @returns Loaded code migration definition.
    * @throws {MigrationError} With code `M012` on invalid file name, missing `up`, or invalid metadata field types.
    */
   async load(
      fileName: string,
      content: Uint8Array
   ): Promise<MigrationInterface> {
      const match = CODE_FILE_PATTERN.exec(fileName)
      if (!match) {
         throw engineError(
            'M012',
            `not a code migration file name: ${fileName}`
         )
      }

      const version = match[1]
      const name = match[2]
      const absolutePath = path.join(this._directory, fileName)
      const imported = await this._importer(absolutePath)
      const resolved = isRecord(imported)
         ? (imported.default ?? imported)
         : imported

      if (!isRecord(resolved) || typeof resolved.up !== 'function') {
         throw engineError('M012', 'code migration must export up(context)')
      }

      const rawTransactional = resolved.transactional
      if (
         rawTransactional !== undefined &&
         typeof rawTransactional !== 'boolean'
      ) {
         throw engineError(
            'M012',
            'code migration field transactional must be a boolean'
         )
      }

      const rawTarget = resolved.target
      if (rawTarget !== undefined && typeof rawTarget !== 'string') {
         throw engineError(
            'M012',
            'code migration field target must be a string'
         )
      }

      const rawSupportsDryRun = resolved.supportsDryRun
      if (
         rawSupportsDryRun !== undefined &&
         typeof rawSupportsDryRun !== 'boolean'
      ) {
         throw engineError(
            'M012',
            'code migration field supportsDryRun must be a boolean'
         )
      }

      const upFn = resolved.up
      const transactional = rawTransactional ?? true

      return {
         version,
         name,
         kind: 'code',
         checksum: migrationChecksum(content),
         transactional,
         ...(rawTarget !== undefined ? { target: rawTarget } : {}),
         ...(rawSupportsDryRun !== undefined
            ? { supportsDryRun: rawSupportsDryRun }
            : {}),
         async up(context: MigrationContextInterface): Promise<void> {
            await upFn.call(resolved, context)
         },
      }
   }
}
