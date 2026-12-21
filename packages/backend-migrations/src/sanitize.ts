import { MigrationError } from './MigrationError'

const URL_USER_PASS_PATTERN =
   /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]*):([^/\s?#@]*)@/g

const URL_TOKEN_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]+)@/g

const SECRET_KV_PATTERN =
   /\b(password|pwd|passwd|secret|token|apikey|api_key)(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gi

const ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

const ERROR_CODE_PATTERN = /^[A-Za-z0-9_]{1,32}$/

/**
 * Redacts credentials and secret values from an error or diagnostic message.
 * Masks URL userinfo (`scheme://user:password@host` and `scheme://token@host`)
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
      .replace(SECRET_KV_PATTERN, '$1$2***')
}

/**
 * Describes an external error without its message: class name and driver code only.
 * For `MigrationError` instances, preserves the engine-owned message after sanitization.
 *
 * @param error - Unknown thrown value to describe.
 * @returns Safe error description containing only allow-listed class name and optional driver code, or `'non-error value'`.
 */
export function describeError(error: unknown): string {
   if (error instanceof MigrationError) {
      return sanitizeMessage(error.message)
   }
   if (!(error instanceof Error)) {
      return 'non-error value'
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
         return `${className} (${candidateCode})`
      }
   }

   return className
}
