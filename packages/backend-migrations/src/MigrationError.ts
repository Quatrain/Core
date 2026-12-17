import type { FindingCode } from './types'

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
