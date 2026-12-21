const URL_USER_PASS_PATTERN =
   /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]*):([^/\s?#@]*)@/g

const URL_TOKEN_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s?#@:]+)@/g

const SECRET_KV_PATTERN =
   /\b(password|pwd|passwd|secret|token|apikey|api_key)(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gi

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
