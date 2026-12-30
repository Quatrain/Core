import { AuthenticationError } from './AuthenticationError'

/**
 * Thrown when an operation requires multi-factor authentication (aal2) that has not been completed.
 */
export class MfaRequiredError extends AuthenticationError {
   public readonly code = 'MFA_REQUIRED'

   constructor(message: string = 'Multi-factor authentication is required.') {
      super(message)
      this.name = 'MfaRequiredError'
   }
}

/**
 * Thrown when a submitted MFA verification code or hardware assertion is invalid or expired.
 */
export class MfaInvalidCodeError extends AuthenticationError {
   public readonly code = 'MFA_INVALID_CODE'

   constructor(message: string = 'Invalid or expired verification code.') {
      super(message)
      this.name = 'MfaInvalidCodeError'
   }
}

/**
 * Thrown when a user attempts to verify MFA without an enrolled factor.
 */
export class MfaNotEnrolledError extends AuthenticationError {
   public readonly code = 'MFA_NOT_ENROLLED'

   constructor(message: string = 'No multi-factor authentication method is enrolled.') {
      super(message)
      this.name = 'MfaNotEnrolledError'
   }
}

/**
 * Thrown when an auth adapter does not implement MFA operations.
 */
export class MfaNotSupportedError extends AuthenticationError {
   public readonly code = 'MFA_NOT_SUPPORTED'

   constructor(message: string = 'Multi-factor authentication is not supported by this auth adapter.') {
      super(message)
      this.name = 'MfaNotSupportedError'
   }
}
