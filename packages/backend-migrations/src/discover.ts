import type { Dirent } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { Migration } from './Migration'
import { sanitizeMessage } from './sanitize'
import type {
   FindingInterface,
   MigrationInterface,
   MigrationLoaderInterface,
} from './types'

const MIGRATION_FILE_PATTERN = /^(\d+)_([^.]+)\.(.+)$/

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
      const message = sanitizeMessage(
         err instanceof Error ? err.message : String(err)
      )
      return {
         migrations: [],
         findings: [
            {
               code: 'M011',
               level: 'error',
               message: `Cannot read migrations directory '${directory}': ${message}`,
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
            const message = sanitizeMessage(
               err instanceof Error ? err.message : String(err)
            )
            findings.push({
               code: 'M012',
               level: 'error',
               file: entry.name,
               message: `Loader failed while checking migration file '${entry.name}': ${message}`,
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
         const message = sanitizeMessage(
            err instanceof Error ? err.message : String(err)
         )
         findings.push({
            code: 'M011',
            level: 'error',
            file: entry.name,
            message: `Cannot read migration file '${entry.name}': ${message}`,
         })
         continue
      }
      const content = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)

      let migration: MigrationInterface
      try {
         migration = await loader.load(entry.name, content)
      } catch (err) {
         const message = sanitizeMessage(
            err instanceof Error ? err.message : String(err)
         )
         findings.push({
            code: 'M012',
            level: 'error',
            file: entry.name,
            message: `Failed to load migration file '${entry.name}': ${message}`,
         })
         continue
      }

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
