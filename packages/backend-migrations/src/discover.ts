import type { Dirent } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { Migration } from './Migration'
import { describeError, sanitizeMessage } from './sanitize'
import type {
   FindingInterface,
   MigrationInterface,
   MigrationLoaderInterface,
} from './types'

const MIGRATION_FILE_PATTERN = /^(\d+)_([^.]+)\.(.+)$/
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/

/**
 * Validates the runtime shape of an object returned by a migration loader.
 *
 * @param value - Unknown value returned by `loader.load`.
 * @returns Name of the first invalid field, or `undefined` when valid.
 */
const validateLoadedMigration = (value: unknown): string | undefined => {
   if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return 'object'
   }
   const candidate = value as Record<string, unknown>
   if (typeof candidate.version !== 'string') {
      return 'version'
   }
   if (typeof candidate.name !== 'string') {
      return 'name'
   }
   if (typeof candidate.kind !== 'string') {
      return 'kind'
   }
   if (
      typeof candidate.checksum !== 'string' ||
      !CHECKSUM_PATTERN.test(candidate.checksum)
   ) {
      return 'checksum'
   }
   if (typeof candidate.transactional !== 'boolean') {
      return 'transactional'
   }
   if (typeof candidate.up !== 'function') {
      return 'up'
   }
   if (
      candidate.target !== undefined &&
      typeof candidate.target !== 'string'
   ) {
      return 'target'
   }
   if (
      candidate.supportsDryRun !== undefined &&
      typeof candidate.supportsDryRun !== 'boolean'
   ) {
      return 'supportsDryRun'
   }
   return undefined
}

/**
 * Result returned by `discoverMigrations`.
 */
export interface DiscoverResultInterface {
   /** Loaded migrations sorted in ascending string order by version. */
   migrations: MigrationInterface[]
   /** Diagnostic findings collected while scanning and loading files. */
   findings: FindingInterface[]
}

/**
 * Discovers and loads migration files from a directory using the registered loaders.
 * Scans only direct file entries, skipping sub-directories and dotfiles.
 *
 * @param directory - Path to the directory containing migration files.
 * @returns Loaded migrations sorted by version and any diagnostic findings.
 */
export async function discoverMigrations(
   directory: string
): Promise<DiscoverResultInterface> {
   let entries: Dirent[]
   try {
      entries = await fs.readdir(directory, { withFileTypes: true })
   } catch (err) {
      const detail = describeError(err)
      return {
         migrations: [],
         findings: [
            {
               code: 'M011',
               level: 'error',
               message: sanitizeMessage(
                  `Cannot read migrations directory '${directory}': ${detail}`
               ),
            },
         ],
      }
   }
   entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

   const loaders = Migration.getLoaders()
   const migrations: MigrationInterface[] = []
   const findings: FindingInterface[] = []
   const seenVersions = new Map<string, string>()

   for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isDirectory() || !entry.isFile()) {
         continue
      }

      const match = MIGRATION_FILE_PATTERN.exec(entry.name)
      if (!match || match[1].length !== 14) {
         findings.push({
            code: 'M009',
            level: 'error',
            file: entry.name,
            message: `Invalid migration file name '${entry.name}': expected 14-digit version prefix`,
         })
         continue
      }

      const expectedVersion = match[1]
      const expectedName = match[2]

      let loader: MigrationLoaderInterface | undefined
      let acceptsFailed = false
      for (const candidate of loaders) {
         try {
            if (candidate.accepts(entry.name)) {
               loader = candidate
               break
            }
         } catch (err) {
            const detail = describeError(err)
            findings.push({
               code: 'M012',
               level: 'error',
               file: entry.name,
               message: sanitizeMessage(
                  `Loader failed while checking migration file '${entry.name}': ${detail}`
               ),
            })
            acceptsFailed = true
            break
         }
      }
      if (acceptsFailed) {
         continue
      }
      if (!loader) {
         findings.push({
            code: 'M007',
            level: 'error',
            file: entry.name,
            message: `No registered loader accepts migration file '${entry.name}'`,
         })
         continue
      }

      let raw: Buffer
      try {
         raw = await fs.readFile(path.join(directory, entry.name))
      } catch (err) {
         const detail = describeError(err)
         findings.push({
            code: 'M011',
            level: 'error',
            file: entry.name,
            message: sanitizeMessage(
               `Cannot read migration file '${entry.name}': ${detail}`
            ),
         })
         continue
      }
      const content = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)

      let rawMigration: unknown
      try {
         rawMigration = await loader.load(entry.name, content)
      } catch (err) {
         const detail = describeError(err)
         findings.push({
            code: 'M012',
            level: 'error',
            file: entry.name,
            message: sanitizeMessage(
               `Failed to load migration file '${entry.name}': ${detail}`
            ),
         })
         continue
      }

      const invalidField = validateLoadedMigration(rawMigration)
      if (invalidField !== undefined) {
         findings.push({
            code: 'M012',
            level: 'error',
            file: entry.name,
            message: sanitizeMessage(
               `loader returned an invalid migration: ${invalidField}`
            ),
         })
         continue
      }

      const migration = rawMigration as MigrationInterface

      if (
         migration.version !== expectedVersion ||
         migration.name !== expectedName
      ) {
         findings.push({
            code: 'M009',
            level: 'error',
            file: entry.name,
            message: `Migration metadata mismatch in '${entry.name}': expected version '${expectedVersion}' and name '${expectedName}', got version '${migration.version}' and name '${migration.name}'`,
         })
         continue
      }

      const existingFile = seenVersions.get(migration.version)
      if (existingFile !== undefined) {
         findings.push({
            code: 'M009',
            level: 'error',
            version: migration.version,
            file: entry.name,
            message: `Duplicate migration version '${migration.version}' found in '${existingFile}' and '${entry.name}'`,
         })
         continue
      }

      seenVersions.set(migration.version, entry.name)
      migrations.push(migration)
   }

   migrations.sort((a, b) =>
      a.version < b.version ? -1 : a.version > b.version ? 1 : 0
   )

   return { migrations, findings }
}
