import { isEngineError } from './MigrationError'

const URL_USER_PASS_PATTERN =
   /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]*):([^/\s?#@]*)@/g

const URL_TOKEN_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]+)@/g

const AUTH_SCHEME_PATTERN =
   /\b(Bearer|Basic)\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s;&"']+)/gi

const SECRET_KV_PATTERN =
   /\b(password|pwd|passwd|secret|token|apikey|api_key)(["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s;&]+)/gi

const ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

const ERROR_CODE_PATTERN = /^[A-Za-z0-9_]{1,32}$/

/**
 * Redacts credentials and secret values from an error or diagnostic message.
 * Masks URL userinfo (`scheme://user:password@host` and `scheme://token@host`),
 * `Bearer`/`Basic` authorization credentials (with or without `Authorization:`),
 * and sensitive `key=value` / `key: value` pairs (`password`, `pwd`, `passwd`,
 * `secret`, `token`, `apikey`, `api_key`, case-insensitive).
 *
 * @param message - Raw message text that may contain credentials.
 * @returns Sanitized message safe for findings and logs.
 */
export function sanitizeMessage(message: string): string {
   return message
      .replace(URL_USER_PASS_PATTERN, '$1$2:***@')
      .replace(URL_TOKEN_PATTERN, '$1***@')
      .replace(AUTH_SCHEME_PATTERN, '$1 ***')
      .replace(SECRET_KV_PATTERN, '$1$2***')
}

/**
 * Describes an external error without its message: class name and driver code only.
 * Preserves the sanitized message only for engine-created `MigrationError` instances.
 * Never throws; returns `'unprintable error'` if inspecting the error raises an exception.
 *
 * @param error - Unknown thrown value to describe.
 * @returns Safe error description containing only allow-listed class name and optional code, `'non-error value'`, or `'unprintable error'`.
 */
export function describeError(error: unknown): string {
   try {
      if (!(error instanceof Error)) {
         return 'non-error value'
      }

      let statementSuffix = ''
      if ('statementIndex' in error) {
         const idx = (error as { statementIndex?: unknown }).statementIndex
         if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 1) {
            statementSuffix = ` at statement ${idx}`
         }
      }

      if (isEngineError(error)) {
         return `${sanitizeMessage(error.message)}${statementSuffix}`
      }

      let candidateName: string
      if (
         typeof error.name === 'string' &&
         error.name.length > 0 &&
         error.name !== 'Error'
      ) {
         candidateName = error.name
      } else if (
         typeof error.constructor === 'function' &&
         error.constructor.name.length > 0
      ) {
         candidateName = error.constructor.name
      } else {
         candidateName = error.name
      }

      const className =
         typeof candidateName === 'string' && ERROR_NAME_PATTERN.test(candidateName)
            ? candidateName
            : 'Error'

      if ('code' in error) {
         const candidateCode = (error as { code?: unknown }).code
         if (
            typeof candidateCode === 'string' &&
            ERROR_CODE_PATTERN.test(candidateCode)
         ) {
            return `${className} (${candidateCode})${statementSuffix}`
         }
      }

      return `${className}${statementSuffix}`
   } catch {
      return 'unprintable error'
   }
}
