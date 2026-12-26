import { migrationChecksum } from '../checksum'
import { engineError } from '../MigrationError'
import { isSqlScriptSession } from '../types'
import type {
   MigrationContextInterface,
   MigrationInterface,
   MigrationLoaderInterface,
} from '../types'

const SQL_FILE_PATTERN = /^(\d+)_([^.]+)(\.notx)?\.sql$/
const NO_TX_MARKER = '-- migration: no-transaction'

/**
 * Migration loader for SQL scripts (`.sql` and `.notx.sql`).
 * Executes decoded SQL text through a target session implementing `SqlScriptSessionInterface`.
 */
export class SqlMigrationLoader implements MigrationLoaderInterface {
   /**
    * Determines whether this loader accepts the given file name.
    * Matches names ending in lowercase `.sql`, including `.notx.sql`.
    *
    * @param fileName - Bare migration file name.
    * @returns True when `fileName` ends with `.sql`.
    */
   accepts(fileName: string): boolean {
      return fileName.endsWith('.sql')
   }

   /**
    * Parses and loads a SQL migration file into a `MigrationInterface`.
    * Marks the migration non-transactional when the file name ends with `.notx.sql`
    * or its first line (after optional UTF-8 BOM and trimming, case-insensitive)
    * is `-- migration: no-transaction`.
    *
    * @param fileName - Bare migration file name.
    * @param content - Raw UTF-8 file bytes.
    * @returns Loaded SQL migration definition.
    * @throws {MigrationError} With code `M012` on invalid file name or invalid UTF-8 bytes.
    */
   async load(
      fileName: string,
      content: Uint8Array
   ): Promise<MigrationInterface> {
      const match = SQL_FILE_PATTERN.exec(fileName)
      if (!match) {
         throw engineError(
            'M012',
            `not a SQL migration file name: ${fileName}`
         )
      }

      const version = match[1]
      const name = match[2]
      const hasNotxSuffix = match[3] === '.notx'

      let sql: string
      try {
         sql = new TextDecoder('utf-8', { fatal: true }).decode(content)
      } catch {
         throw engineError('M012', 'migration file is not valid UTF-8')
      }

      const lineBreak = sql.search(/\r?\n/)
      const rawFirstLine = lineBreak === -1 ? sql : sql.slice(0, lineBreak)
      const firstLine = rawFirstLine.replace(/^\uFEFF/, '').trim().toLowerCase()
      const transactional = !hasNotxSuffix && firstLine !== NO_TX_MARKER

      return {
         version,
         name,
         kind: 'sql',
         checksum: migrationChecksum(content),
         transactional,
         async up(context: MigrationContextInterface): Promise<void> {
            if (!isSqlScriptSession(context.session)) {
               throw engineError(
                  'M006',
                  'SQL migration needs a target whose session can run SQL scripts'
               )
            }
            await context.session.runScript(sql)
         },
      }
   }
}
