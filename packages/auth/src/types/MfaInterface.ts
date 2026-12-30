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
 *
 * Security boundary: assurance MUST be derived from a server-validated session token.
 * Never trust unverified client-supplied claims.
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
 * Parameters for initiating TOTP (RFC 6238) factor enrollment.
 */
export interface MfaTotpEnrollParamsInterface {
   factorType: 'totp'
   friendlyName?: string
   issuer?: string
}

/**
 * Parameters for initiating WebAuthn / FIDO2 hardware key enrollment.
 */
export interface MfaWebAuthnEnrollParamsInterface {
   factorType: 'webauthn'
   friendlyName?: string
}

/**
 * Discriminated union of parameters used to initiate MFA factor enrollment.
 */
export type MfaEnrollParamsInterface =
   | MfaTotpEnrollParamsInterface
   | MfaWebAuthnEnrollParamsInterface

/**
 * TOTP provisioning payload returned during factor enrollment.
 *
 * @security SENSITIVE — `secret`, `qrCode`, and `uri` all carry the raw shared TOTP secret.
 * Never log these fields and never persist them beyond the active enrollment flow.
 */
export interface MfaTotpProvisioningInterface {
   /** SVG or data URI QR code embedding the TOTP secret (SENSITIVE — never log). */
   qrCode: string
   /** Base32 shared TOTP secret (SENSITIVE — never log). */
   secret: string
   /** `otpauth://` provisioning URI embedding the TOTP secret (SENSITIVE — never log). */
   uri: string
}

/**
 * JSON-safe WebAuthn Relying Party configuration passed when initiating a WebAuthn challenge.
 */
export interface WebAuthnChallengeOptionsInterface {
   /** Relying Party ID (domain, e.g. `app.example.org`). */
   rpId: string
   /** Allowed browser origins (e.g. `['https://app.example.org']`). */
   rpOrigins?: string[]
}

/**
 * Optional provider-agnostic options passed to `challengeMfa()`.
 */
export interface MfaChallengeOptionsInterface {
   webauthn?: WebAuthnChallengeOptionsInterface
}

/**
 * JSON-safe PublicKeyCredentialDescriptor (base64url-encoded `id`).
 */
export interface WebAuthnCredentialDescriptorInterface {
   id: string
   type: 'public-key'
   transports?: string[]
}

/**
 * JSON-safe WebAuthn PublicKeyCredentialCreationOptions (registration ceremony).
 */
export interface WebAuthnCreationOptionsInterface {
   challenge: string
   rp: {
      id?: string
      name: string
   }
   user: {
      id: string
      name: string
      displayName: string
   }
   pubKeyCredParams: Array<{
      type: 'public-key'
      alg: number
   }>
   timeout?: number
   excludeCredentials?: WebAuthnCredentialDescriptorInterface[]
   authenticatorSelection?: {
      authenticatorAttachment?: string
      residentKey?: string
      requireResidentKey?: boolean
      userVerification?: string
   }
   attestation?: string
}

/**
 * JSON-safe WebAuthn PublicKeyCredentialRequestOptions (authentication ceremony).
 */
export interface WebAuthnRequestOptionsInterface {
   challenge: string
   rpId?: string
   timeout?: number
   allowCredentials?: WebAuthnCredentialDescriptorInterface[]
   userVerification?: string
}

/**
 * Neutral WebAuthn ceremony challenge payload returned by `challengeMfa()`.
 */
export interface MfaWebAuthnChallengePayloadInterface {
   /** Ceremony kind: `'create'` for key registration, `'request'` for key authentication. */
   type: 'create' | 'request'
   /** Present when `type === 'create'`. */
   creationOptions?: WebAuthnCreationOptionsInterface
   /** Present when `type === 'request'`. */
   requestOptions?: WebAuthnRequestOptionsInterface
}

/**
 * JSON-safe WebAuthn attestation response produced by `navigator.credentials.create()`.
 */
export interface WebAuthnAttestationResponseInterface {
   id: string
   rawId: string
   type: 'public-key'
   response: {
      clientDataJSON: string
      attestationObject: string
      transports?: string[]
   }
   authenticatorAttachment?: string
   clientExtensionResults?: Record<string, unknown>
}

/**
 * JSON-safe WebAuthn assertion response produced by `navigator.credentials.get()`.
 */
export interface WebAuthnAssertionResponseInterface {
   id: string
   rawId: string
   type: 'public-key'
   response: {
      clientDataJSON: string
      authenticatorData: string
      signature: string
      userHandle?: string | null
   }
   authenticatorAttachment?: string
   clientExtensionResults?: Record<string, unknown>
}

/**
 * Neutral JSON-safe WebAuthn credential response (registration attestation or login assertion).
 */
export type WebAuthnCredentialResponseInterface =
   | WebAuthnAttestationResponseInterface
   | WebAuthnAssertionResponseInterface

/**
 * Normalized result returned when initiating MFA factor enrollment.
 */
export interface MfaEnrollmentResultInterface {
   id: string
   factorType: MfaFactorType
   friendlyName?: string
   /** Present for TOTP enrollment (SENSITIVE — never log). */
   totp?: MfaTotpProvisioningInterface
}

/**
 * Normalized challenge issued before verifying an MFA factor.
 */
export interface MfaChallengeResultInterface {
   id: string
   factorType: MfaFactorType
   expiresAt?: number
   /** Present for WebAuthn challenges. */
   webauthn?: MfaWebAuthnChallengePayloadInterface
}

/**
 * Verification parameters for a TOTP factor challenge.
 */
export interface MfaTotpVerifyParamsInterface {
   factorType: 'totp'
   factorId: string
   challengeId: string
   /** 6-digit TOTP code (SENSITIVE — never log). */
   code: string
}

/**
 * Verification parameters for a WebAuthn / FIDO2 factor challenge.
 */
export interface MfaWebAuthnVerifyParamsInterface {
   factorType: 'webauthn'
   factorId: string
   challengeId: string
   /** Browser attestation or assertion credential response. */
   credential: WebAuthnCredentialResponseInterface
}

/**
 * Discriminated union of verification parameters for `verifyMfa()`.
 * Prevents passing neither or both of `code` and `credential`.
 */
export type MfaVerifyParamsInterface =
   | MfaTotpVerifyParamsInterface
   | MfaWebAuthnVerifyParamsInterface

/**
 * Normalized elevated session returned upon successful MFA verification.
 *
 * @security SENSITIVE — `accessToken` and `refreshToken` are bearer credentials; never log them.
 * Adapters MUST fail closed and throw if the verified session does not carry `aal: 'aal2'`.
 */
export interface MfaVerificationResultInterface {
   /** Elevated bearer access token (SENSITIVE — never log). */
   accessToken: string
   /** Elevated refresh token, if issued (SENSITIVE — never log). */
   refreshToken?: string
   expiresIn?: number
   /** Guaranteed `'aal2'` assurance level after successful MFA verification. */
   aal: 'aal2'
   user?: Record<string, unknown>
}

/**
 * Session assurance level metadata for a server-validated access token.
 *
 * @security Trust boundary: `currentLevel` reflects the validated token's actual assurance.
 * `nextLevel` is strictly a capability indicator (whether verified factors exist to upgrade),
 * NEVER an authorization grant.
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
 *
 * @security Token-per-call trust boundary: every method receives an explicit user `accessToken`
 * so adapters remain stateless and concurrency-safe on multi-user servers. Assurance MUST
 * come from a server-validated session; callers MUST NOT treat `nextLevel` as authorization.
 */
export interface MfaAdapterInterface {
   /** Returns true when this adapter implements MFA operations. */
   supportsMfa(): boolean

   /** Lists MFA factors registered for the user identified by the validated access token. */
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
      options?: MfaChallengeOptionsInterface
   ): Promise<MfaChallengeResultInterface>

   /** Verifies a factor challenge and returns a guaranteed elevated (`aal2`) session. */
   verifyMfa(
      accessToken: string,
      params: MfaVerifyParamsInterface
   ): Promise<MfaVerificationResultInterface>

   /** Removes an enrolled MFA factor from the user's account. */
   unenrollMfa(accessToken: string, factorId: string): Promise<void>

   /** Resolves the current and next Authenticator Assurance Level (`aal1` / `aal2`) for a validated token. */
   getSessionAal(accessToken: string): Promise<MfaSessionAssuranceInterface>

   /**
    * Generates one-time recovery codes for the user (SENSITIVE — display once, never log).
    * Optional capability; adapters that do not support recovery codes throw `MfaNotSupportedError`.
    */
   generateRecoveryCodes(accessToken: string): Promise<string[]>

   /**
    * Consumes a single-use recovery code and returns an elevated (`aal2`) session.
    * Optional capability; adapters that do not support recovery codes throw `MfaNotSupportedError`.
    */
   verifyRecoveryCode(
      accessToken: string,
      code: string
   ): Promise<MfaVerificationResultInterface>
}
