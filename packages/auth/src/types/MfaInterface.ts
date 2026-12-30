/**
 * Supported multi-factor authentication factor types across Quatrain auth adapters.
 */
export type MfaFactorType = 'totp' | 'webauthn'

/**
 * Enrollment lifecycle status of a registered MFA factor.
 */
export type MfaFactorStatus = 'unverified' | 'verified'

/**
 * Authenticator Assurance Level (NIST SP 800-63B / OIDC / GoTrue convention).
 * - 'aal1': Single-factor authentication (e.g. password only).
 * - 'aal2': Multi-factor authentication verified.
 */
export type MfaAssuranceLevel = 'aal1' | 'aal2'

/**
 * Normalized MFA factor metadata returned by any auth adapter.
 */
export interface MfaFactorInterface {
   id: string
   factorType: MfaFactorType
   status: MfaFactorStatus
   friendlyName?: string
   createdAt?: string
   updatedAt?: string
}

/**
 * Parameters used to initiate enrollment of a new MFA factor.
 */
export interface MfaEnrollParamsInterface {
   factorType: MfaFactorType
   friendlyName?: string
   issuer?: string
   webauthn?: Record<string, unknown>
}

/**
 * TOTP provisioning payload returned during factor enrollment.
 */
export interface MfaTotpProvisioningInterface {
   qrCode: string
   secret: string
   uri: string
}

/**
 * Normalized result returned when initiating MFA factor enrollment.
 */
export interface MfaEnrollmentResultInterface {
   id: string
   factorType: MfaFactorType
   friendlyName?: string
   totp?: MfaTotpProvisioningInterface
   webauthn?: Record<string, unknown>
}

/**
 * Normalized challenge issued before verifying an MFA factor.
 */
export interface MfaChallengeResultInterface {
   id: string
   factorType: MfaFactorType
   expiresAt?: number
   webauthn?: Record<string, unknown>
}

/**
 * Parameters required to verify a previously issued MFA challenge.
 */
export interface MfaVerifyParamsInterface {
   factorId: string
   challengeId: string
   code?: string
   webauthn?: Record<string, unknown>
}

/**
 * Normalized elevated session returned upon successful MFA verification.
 */
export interface MfaVerificationResultInterface {
   accessToken: string
   refreshToken?: string
   expiresIn?: number
   aal: MfaAssuranceLevel
   user?: Record<string, unknown>
}

/**
 * Session assurance level metadata for an access token.
 */
export interface MfaSessionAssuranceInterface {
   currentLevel: MfaAssuranceLevel | null
   nextLevel: MfaAssuranceLevel | null
   currentAuthenticationMethods?: Array<{
      method: string
      timestamp: number
   }>
}

/**
 * Provider-agnostic Multi-Factor Authentication contract implemented by Quatrain auth adapters.
 */
export interface MfaAdapterInterface {
   /** Returns true when this adapter implements MFA operations. */
   supportsMfa(): boolean

   /** Lists MFA factors registered for the user identified by the given access token. */
   listMfaFactors(accessToken: string): Promise<MfaFactorInterface[]>

   /** Initiates enrollment of a new TOTP or WebAuthn/FIDO2 factor. */
   enrollMfa(
      accessToken: string,
      params: MfaEnrollParamsInterface
   ): Promise<MfaEnrollmentResultInterface>

   /** Creates a verification challenge for a registered factor. */
   challengeMfa(
      accessToken: string,
      factorId: string,
      options?: Record<string, unknown>
   ): Promise<MfaChallengeResultInterface>

   /** Verifies a factor challenge and returns an elevated (aal2) session. */
   verifyMfa(
      accessToken: string,
      params: MfaVerifyParamsInterface
   ): Promise<MfaVerificationResultInterface>

   /** Removes an enrolled MFA factor from the user's account. */
   unenrollMfa(accessToken: string, factorId: string): Promise<void>

   /** Resolves the current and next Authenticator Assurance Level (aal1 / aal2) for a token. */
   getSessionAal(accessToken: string): Promise<MfaSessionAssuranceInterface>
}
