import type { FindingCode } from './types'

const engineErrors = new WeakSet<MigrationError>()

/**
 * Structured error thrown by the migration engine with a diagnostic finding code.
 */
export class MigrationError extends Error {
   /** Diagnostic finding code associated with this error. */
   public readonly code: FindingCode

   /**
    * Creates a new `MigrationError` with a `[MIG] ` prefixed message.
    *
    * @param code - Diagnostic finding code.
    * @param message - Human-readable error description.
    */
   constructor(code: FindingCode, message: string) {
      const prefixed = message.startsWith('[MIG] ')
         ? message
         : `[MIG] ${message}`
      super(prefixed)
      this.name = 'MigrationError'
      this.code = code
      Object.setPrototypeOf(this, new.target.prototype)
   }
}

/**
 * Creates a `MigrationError` marked as originating from the migration engine itself.
 *
 * @internal
 * @param code - Diagnostic finding code.
 * @param message - Human-readable error description.
 * @returns Engine-marked `MigrationError` instance.
 */
export function engineError(code: FindingCode, message: string): MigrationError {
   const error = new MigrationError(code, message)
   engineErrors.add(error)
   return error
}

/**
 * Returns true when `error` is a `MigrationError` created by the migration engine.
 *
 * @internal
 * @param error - Unknown value to check.
 * @returns True if `error` was created via `engineError`.
 */
export function isEngineError(error: unknown): error is MigrationError {
   return error instanceof MigrationError && engineErrors.has(error)
}
