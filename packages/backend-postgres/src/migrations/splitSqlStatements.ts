import { MigrationError } from '@quatrain/backend-migrations'

const TRANSACTION_CONTROL_KEYWORDS = new Set<string>([
   'BEGIN',
   'START',
   'COMMIT',
   'END',
   'ROLLBACK',
   'ABORT',
   'SAVEPOINT',
   'RELEASE',
])

function isWhitespace(ch: string): boolean {
   return (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '\f' ||
      ch === '\v'
   )
}

function isIdentStart(ch: string): boolean {
   const code = ch.charCodeAt(0)
   return (
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95 ||
      code >= 128
   )
}

function isIdentPart(ch: string): boolean {
   const code = ch.charCodeAt(0)
   return isIdentStart(ch) || (code >= 48 && code <= 57) || code === 36
}

function isDollarTagPart(ch: string): boolean {
   const code = ch.charCodeAt(0)
   return isIdentStart(ch) || (code >= 48 && code <= 57)
}

function matchDollarTag(sql: string, index: number): string | null {
   if (sql[index] !== '$') {
      return null
   }
   if (index + 1 < sql.length && sql[index + 1] === '$') {
      return '$$'
   }
   if (index + 1 >= sql.length || !isIdentStart(sql[index + 1])) {
      return null
   }
   let j = index + 2
   while (j < sql.length && isDollarTagPart(sql[j])) {
      j++
   }
   if (j < sql.length && sql[j] === '$') {
      return sql.slice(index, j + 1)
   }
   return null
}

function skipEscapeString(sql: string, quoteIndex: number): number {
   let i = quoteIndex + 1
   while (i < sql.length) {
      const ch = sql[i]
      if (ch === '\\') {
         if (i + 1 >= sql.length) {
            throw new MigrationError(
               'M006',
               'cannot split migration SQL: unterminated string'
            )
         }
         i += 2
         continue
      }
      if (ch === "'") {
         if (i + 1 < sql.length && sql[i + 1] === "'") {
            i += 2
            continue
         }
         return i + 1
      }
      i++
   }
   throw new MigrationError(
      'M006',
      'cannot split migration SQL: unterminated string'
   )
}

function skipSingleQuotedString(sql: string, quoteIndex: number): number {
   let i = quoteIndex + 1
   while (i < sql.length) {
      if (sql[i] === "'") {
         if (i + 1 < sql.length && sql[i + 1] === "'") {
            i += 2
            continue
         }
         return i + 1
      }
      i++
   }
   throw new MigrationError(
      'M006',
      'cannot split migration SQL: unterminated string'
   )
}

function skipDoubleQuotedIdentifier(sql: string, quoteIndex: number): number {
   let i = quoteIndex + 1
   while (i < sql.length) {
      if (sql[i] === '"') {
         if (i + 1 < sql.length && sql[i + 1] === '"') {
            i += 2
            continue
         }
         return i + 1
      }
      i++
   }
   throw new MigrationError(
      'M006',
      'cannot split migration SQL: unterminated identifier'
   )
}

function skipBlockComment(sql: string, startIndex: number): number {
   let depth = 1
   let i = startIndex + 2
   while (i < sql.length) {
      if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
         depth += 1
         i += 2
         continue
      }
      if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
         depth -= 1
         i += 2
         if (depth === 0) {
            return i
         }
         continue
      }
      i++
   }
   throw new MigrationError(
      'M006',
      'cannot split migration SQL: unterminated comment'
   )
}

function skipLineComment(sql: string, startIndex: number): number {
   let i = startIndex + 2
   while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') {
      i++
   }
   if (i < sql.length) {
      if (sql[i] === '\r' && i + 1 < sql.length && sql[i + 1] === '\n') {
         i += 2
      } else {
         i += 1
      }
   }
   return i
}

/**
 * Advances past leading whitespace, line comments (`--` terminated by `\n`, `\r`, or `\r\n`),
 * and nested block comments (`/* ... *\/`) starting at `start`.
 *
 * @param sql - SQL text to scan.
 * @param start - Starting character offset.
 * @returns Character offset of the first non-trivia character or `sql.length`.
 */
export function skipLeadingTrivia(sql: string, start: number): number {
   let i = start
   while (i < sql.length) {
      if (isWhitespace(sql[i])) {
         i++
         continue
      }
      if (sql[i] === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
         i = skipLineComment(sql, i)
         continue
      }
      if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
         i = skipBlockComment(sql, i)
         continue
      }
      break
   }
   return i
}

function readKeyword(
   sql: string,
   start: number
): { word: string; next: number } | null {
   if (start >= sql.length || !isIdentStart(sql[start])) {
      return null
   }
   let i = start + 1
   while (i < sql.length && isIdentPart(sql[i])) {
      i++
   }
   return { word: sql.slice(start, i).toUpperCase(), next: i }
}

/**
 * Splits a PostgreSQL SQL script into individual executable statements using a PostgreSQL-aware
 * lexer. Handles standard single-quoted strings (`''`, literal `\`), `E'...'` escape strings
 * (`\'`, `\\`), double-quoted identifiers (`""`), line comments (`--`), nested block comments
 * (`/* ... *\/`), and dollar-quoted strings (`$$`/`$tag$`). Comments-only fragments are dropped
 * and statement text is preserved trimmed.
 *
 * @param sql - Raw SQL script text.
 * @returns Ordered list of trimmed non-empty SQL statements.
 * @throws {MigrationError} With code `M006` when any quoted string, identifier, comment, or dollar quote is unterminated.
 */
export function splitSqlStatements(sql: string): string[] {
   const statements: string[] = []
   let stmtStart = 0
   let hasCode = false
   let i = 0

   while (i < sql.length) {
      const ch = sql[i]

      if (isWhitespace(ch)) {
         i++
         continue
      }

      if (ch === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
         i = skipLineComment(sql, i)
         continue
      }

      if (ch === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
         i = skipBlockComment(sql, i)
         continue
      }

      if (ch === ';') {
         if (hasCode) {
            const trimmed = sql.slice(stmtStart, i).trim()
            if (trimmed.length > 0) {
               statements.push(trimmed)
            }
         }
         i++
         stmtStart = i
         hasCode = false
         continue
      }

      if (ch === "'") {
         hasCode = true
         i = skipSingleQuotedString(sql, i)
         continue
      }

      if (ch === '"') {
         hasCode = true
         i = skipDoubleQuotedIdentifier(sql, i)
         continue
      }

      if (ch === '$') {
         hasCode = true
         const tag = matchDollarTag(sql, i)
         if (tag !== null) {
            const closeIndex = sql.indexOf(tag, i + tag.length)
            if (closeIndex === -1) {
               throw new MigrationError(
                  'M006',
                  'cannot split migration SQL: unterminated dollar quote'
               )
            }
            i = closeIndex + tag.length
            continue
         }
         i++
         continue
      }

      if (isIdentStart(ch)) {
         hasCode = true
         const identStart = i
         i++
         while (i < sql.length && isIdentPart(sql[i])) {
            i++
         }
         if (
            i - identStart === 1 &&
            (ch === 'E' || ch === 'e') &&
            i < sql.length &&
            sql[i] === "'"
         ) {
            i = skipEscapeString(sql, i)
         }
         continue
      }

      hasCode = true
      i++
   }

   if (hasCode) {
      const remaining = sql.slice(stmtStart).trim()
      if (remaining.length > 0) {
         statements.push(remaining)
      }
   }

   return statements
}

/**
 * Returns the end offsets (character index immediately after the keyword) of every unquoted
 * occurrence of `keyword` (case-insensitive) in `sql`, skipping single-quoted strings, `E'...'`
 * escape strings, double-quoted identifiers, dollar-quoted strings, line comments (`--`), and
 * nested block comments (`/* ... *\/`).
 *
 * @param sql - SQL text to scan.
 * @param keyword - SQL keyword to locate (compared case-insensitively).
 * @returns Ordered list of character offsets immediately following each matched keyword.
 */
export function findUnquotedKeywordEndOffsets(
   sql: string,
   keyword: string
): number[] {
   const target = keyword.toUpperCase()
   const offsets: number[] = []
   let i = 0

   while (i < sql.length) {
      const ch = sql[i]

      if (isWhitespace(ch)) {
         i++
         continue
      }

      if (ch === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
         i = skipLineComment(sql, i)
         continue
      }

      if (ch === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
         i = skipBlockComment(sql, i)
         continue
      }

      if (ch === "'") {
         i = skipSingleQuotedString(sql, i)
         continue
      }

      if (ch === '"') {
         i = skipDoubleQuotedIdentifier(sql, i)
         continue
      }

      if (ch === '$') {
         const tag = matchDollarTag(sql, i)
         if (tag !== null) {
            const closeIndex = sql.indexOf(tag, i + tag.length)
            if (closeIndex === -1) {
               throw new MigrationError(
                  'M006',
                  'cannot split migration SQL: unterminated dollar quote'
               )
            }
            i = closeIndex + tag.length
            continue
         }
         i++
         continue
      }

      if (isIdentStart(ch)) {
         const identStart = i
         i++
         while (i < sql.length && isIdentPart(sql[i])) {
            i++
         }
         if (
            i - identStart === 1 &&
            (ch === 'E' || ch === 'e') &&
            i < sql.length &&
            sql[i] === "'"
         ) {
            i = skipEscapeString(sql, i)
            continue
         }
         if (sql.slice(identStart, i).toUpperCase() === target) {
            offsets.push(i)
         }
         continue
      }

      i++
   }

   return offsets
}

/**
 * Returns true if the given SQL statement begins with a PostgreSQL transaction control keyword
 * (after leading whitespace and comments, case-insensitive).
 *
 * @param statement - Single SQL statement to inspect.
 * @returns True when the statement is a forbidden transaction control statement.
 */
export function isTransactionControlStatement(statement: string): boolean {
   const firstPos = skipLeadingTrivia(statement, 0)
   const first = readKeyword(statement, firstPos)
   if (!first) {
      return false
   }
   if (TRANSACTION_CONTROL_KEYWORDS.has(first.word)) {
      return true
   }
   if (first.word === 'PREPARE') {
      const secondPos = skipLeadingTrivia(statement, first.next)
      const second = readKeyword(statement, secondPos)
      return second !== null && second.word === 'TRANSACTION'
   }
   return false
}
