import { User } from '@quatrain/backend'
import {
   Auth,
   AbstractAuthAdapter,
   AuthenticationError,
   AuthParameters,
   MfaInvalidCodeError,
   MfaNotEnrolledError,
   MfaRequiredError,
} from '@quatrain/auth'
import type {
   MfaAssuranceLevel,
   MfaChallengeOptionsInterface,
   MfaChallengeResultInterface,
   MfaEnrollParamsInterface,
   MfaEnrollmentResultInterface,
   MfaFactorInterface,
   MfaFactorStatus,
   MfaFactorType,
   MfaSessionAssuranceInterface,
   MfaVerificationResultInterface,
   MfaVerifyParamsInterface,
   MfaWebAuthnChallengePayloadInterface,
   WebAuthnCreationOptionsInterface,
   WebAuthnRequestOptionsInterface,
} from '@quatrain/auth'

import { createClient } from '@supabase/supabase-js'

// Create a single supabase client for interacting with your database
/**
 * Authentication adapter implementing the Supabase SDK ecosystem.
 * Acts as a centralized bridge handling signup, tokens, and middleware enforcement.
 */
export class SupabaseAuthAdapter extends AbstractAuthAdapter {
   protected _client: any

   /**
    * Initializes a new instance securely with Supabase configuration keys.
    * 
    * @param config - Must contain `supabaseUrl` and `supabaseKey`.
    * @returns A constructed SupabaseAuthAdapter or null on invalid params.
    */
   static factory(config: any): SupabaseAuthAdapter | null {
      if (!config.supabaseUrl || !config.supabaseKey) return null
      return new SupabaseAuthAdapter({ config })
   }



   constructor(params: AuthParameters = {}) {
      super(params)
      this._client = createClient(
         params.config.supabaseUrl,
         params.config.supabaseKey,
         {
            auth: {
               autoRefreshToken: false,
               persistSession: false,
            },
         }
      )
      Auth.info(`Created Supabase client for ${params.config.supabaseUrl}`)
   }

   /**
    * Returns the underlying Supabase Client instance.
    */
   public get client(): any {
      return this._client
   }

   /**
    * Register new user in authentication
    * @param user
    * @returns user unique id
    */
   async register(user: User, clearPassword?: string) {
      try {
         const {
            name: displayName,
            email,
            phone: phoneNumber,
            password,
         } = user._

         Auth.info(`[SAA] Adding user '${displayName}'`)
         const { data, error } = await this._client.auth.admin.createUser({
            email,
            password: clearPassword || password,
            email_confirm: true, // TODO move to params
         })

         if (error) {
            Auth.error(error.message)
            if (error.code === 'email_exists') {
               throw new AuthenticationError(Auth.ERROR_EMAIL_EXISTS)
            }
            throw new Error(error)
         }

         return data.user
      } catch (err) {
         Auth.error(err)
         throw new AuthenticationError((err as Error).message)
      }
   }

   /**
    * Extracts claims from a JWT payload **ONLY AFTER** the token signature has been
    * cryptographically verified by GoTrue via `this._client.auth.getUser(token)`.
    * Never call this helper on an unverified token.
    */
   protected extractValidatedJwtClaims(verifiedToken: string): Record<string, unknown> | null {
      const parts = verifiedToken.split('.')
      if (parts.length !== 3) {
         return null
      }
      try {
         const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
         const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
         const decoded = Buffer.from(padded, 'base64').toString('utf8')
         const parsed: unknown = JSON.parse(decoded)
         if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, unknown>
         }
         return null
      } catch {
         return null
      }
   }

   /**
    * Validates that a response field is a non-empty string; fails fast with AuthenticationError otherwise.
    */
   protected requireNonEmptyString(value: unknown, fieldName: string): string {
      if (typeof value !== 'string' || value.trim().length === 0) {
         throw new AuthenticationError(`Invalid GoTrue MFA response: missing ${fieldName}.`)
      }
      return value
   }

   /**
    * Validates that a GoTrue factor type is strictly `'totp'` or `'webauthn'`.
    */
   protected parseMfaFactorType(value: unknown): MfaFactorType {
      if (value === 'totp' || value === 'webauthn') {
         return value
      }
      throw new AuthenticationError('Invalid GoTrue MFA response: unsupported factor type.')
   }

   /**
    * Maps explicit GoTrue MFA error codes per operation without leaking raw provider internals.
    */
   protected mapMfaError(
      status: number,
      errorCode: string,
      operation: 'enroll' | 'challenge' | 'verify' | 'unenroll',
      retryAfterHeader: string | null
   ): AuthenticationError {
      if (status === 429) {
         const suffix = retryAfterHeader ? ` Retry after ${retryAfterHeader}s.` : ''
         return new AuthenticationError(`MFA rate limit exceeded.${suffix}`)
      }

      if (errorCode === 'insufficient_aal' || errorCode === 'mfa_required') {
         return new MfaRequiredError('Multi-factor authentication is required.')
      }

      if (errorCode === 'mfa_factor_not_found') {
         return new MfaNotEnrolledError('Requested MFA factor was not found.')
      }

      if (
         operation === 'verify' &&
         (errorCode === 'mfa_verification_failed' ||
            errorCode === 'mfa_challenge_expired' ||
            errorCode === 'mfa_verification_rejected')
      ) {
         return new MfaInvalidCodeError('Invalid or expired MFA verification code.')
      }

      if (status === 401 || status === 403) {
         return new AuthenticationError('Authentication failed for MFA request.')
      }

      return new AuthenticationError(`MFA ${operation} operation failed (HTTP ${status}).`)
   }

   /**
    * Executes an authenticated GoTrue REST API request statelessly for a specific user access token.
    * Prefers `supabasePublishableKey` when configured for user-scoped calls.
    */
   protected async mfaRequest(
      path: string,
      accessToken: string,
      method: 'GET' | 'POST' | 'DELETE',
      operation: 'enroll' | 'challenge' | 'verify' | 'unenroll',
      body?: Record<string, unknown>
   ): Promise<Record<string, unknown>> {
      const baseUrl = String(this._params.config?.supabaseUrl || '').replace(/\/+$/, '')
      const apiKey = String(
         this._params.config?.supabasePublishableKey || this._params.config?.supabaseKey || ''
      )
      const url = `${baseUrl}/auth/v1${path}`

      let response: Response
      try {
         response = await fetch(url, {
            method,
            headers: {
               apikey: apiKey,
               Authorization: `Bearer ${accessToken}`,
               'Content-Type': 'application/json',
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
         })
      } catch {
         throw new AuthenticationError(`MFA ${operation} network request failed.`)
      }

      const text = await response.text()
      let data: Record<string, unknown> = {}
      if (text) {
         try {
            const parsed: unknown = JSON.parse(text)
            if (parsed && typeof parsed === 'object') {
               data = parsed as Record<string, unknown>
            }
         } catch {
            data = {}
         }
      }

      if (!response.ok) {
         const errorCode =
            (typeof data.error_code === 'string' && data.error_code) ||
            (typeof data.code === 'string' && data.code) ||
            response.headers?.get?.('x-sb-error-code') ||
            ''
         const retryAfter = response.headers?.get?.('retry-after') ?? null
         throw this.mapMfaError(response.status, errorCode, operation, retryAfter)
      }

      return data
   }

   /**
    * Resolves a raw Bearer token via the Supabase Auth API (`getUser`).
    * 
    * @param bearer - Raw JWT string.
    * @returns The decoded user object (augmented with `aal` when present in the verified JWT).
    * @throws {AuthenticationError} If verification fails (sanitized message; upstream details logged at debug level).
    */
   async getAuthToken(bearer: string) {
      const token = await this._client.auth.getUser(bearer)
      if (token.data && token.data.user) {
         const payload = this.extractValidatedJwtClaims(bearer)
         const aal = payload?.aal
         if (aal === 'aal1' || aal === 'aal2') {
            return { ...token.data.user, aal }
         }
         return token.data.user
      }
      if (token.error?.message) {
         Auth.debug(`Supabase getUser failed: ${token.error.message}`)
      }
      throw new AuthenticationError('Unable to retrieve auth token from Supabase')
   }

   /**
    * Obtains a new JWT access token by exchanging the persistent refresh token.
    * 
    * @param refreshToken - The token.
    * @returns Resolves the token packet.
    */
   async refreshToken(refreshToken: string) {
      const url = `${this._params.config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`
      const response = await fetch(url, {
         method: 'POST',
         headers: {
            apikey: this._params.config.supabaseKey,
         },
         body: JSON.stringify({
            refresh_token: refreshToken,
         }),
      })

      const data = response.json()

      return data
   }

   /**
    * Instructs the Supabase client to destroy the current session.
    * 
    * @param token - Target token.
    */
   async revokeAuthToken(token: string) {
      // Careful, this only delete tokens on client side, not on server side
      const { error } = await this.signout()
      if (error !== null) {
         Auth.error(error)
         return false
      }
   }

   /**
    * Executes a direct login / session instantiation via `signInWithPassword`.
    * 
    * @param login - Email string.
    * @param password - Raw password.
    * @returns Resolved user session.
    */
   async signup(login: string, password: string) {
      const { data, error } = await this._client.auth.signInWithPassword({
         email: login,
         password,
      })

      if (error !== null) {
         Auth.error(error)
         return false
      }

      return { user: data.user, session: data.session }
   }

   /**
    * Disconnects and destroys the active session context.
    * 
    * @returns True if successful.
    */
   async signout(): Promise<any> {
      const { error } = await this._client.auth.signOut()
      if (error !== null) {
         Auth.error(error)
         return false
      }
      return true
   }

   /**
    * Modifies a Supabase Auth user record.
    * 
    * @param user - Target user.
    * @param updatable - The delta properties.
    */
   async update(user: User, updatable: any): Promise<any> {
      Auth.debug('auth data to update', JSON.stringify(updatable))

      try {
         if (Object.keys(updatable).length > 0) {
            Auth.info(`Updating ${updatable.displayName} Auth record`)
            const { error } = await this._client.auth.admin.updateUserById(
               user.uid,
               updatable
            )
            if (error !== null) {
               Auth.error(error.message)
               if (error.code === 'weak_password' || error.message?.toLowerCase().includes('password')) {
                  throw new AuthenticationError(Auth.ERROR_WEAK_PASSWORD)
               }
               throw new AuthenticationError(error.message)
            }
         }
      } catch (e) {
         Auth.error(e)
         if (e instanceof AuthenticationError) {
            throw e
         }
         throw new AuthenticationError((e as Error).message)
      }
   }

   /**
    * (Unimplemented) Destroys the user context inside Supabase.
    * 
    * @param user - Target user.
    */
   async delete(user: User): Promise<any> {
      // return await getAuth().deleteUser(user.uid)
   }

   /**
    * Merges specific attributes into the Supabase `user_metadata` field using the admin API.
    * 
    * @param id - The target user ID.
    * @param claims - The payload of new claims.
    * @returns Resolved updated user wrapper.
    */
   async setCustomUserClaims(id: string, claims: any) {
      Auth.debug(`Updating user ${id} with claims ${JSON.stringify(claims)}`)
      const { data, error } = await this._client.auth.admin.updateUserById(id, {
         user_metadata: claims,
      })

      if (error) {
         throw new AuthenticationError(error)
      } else {
         return data
      }
   }

   /**
    * Initiates password recovery/reset process for a user.
    * 
    * @param email - The user email.
    * @param redirectTo - Optional redirect destination.
    */
   async recoverPassword(email: string, redirectTo?: string) {
      const { data, error } = await this._client.auth.resetPasswordForEmail(email, {
         redirectTo,
      })
      if (error) {
         throw new Error(error.message)
      }
      return data
   }

   /**
    * Indicates that SupabaseAuthAdapter supports GoTrue MFA (TOTP and WebAuthn/FIDO2).
    */
   public override supportsMfa(): boolean {
      return true
   }

   /**
    * Lists all MFA factors enrolled for the user identified by `accessToken`.
    * Works statelessly with both self-hosted GoTrue containers and managed Supabase.
    * Validates every returned factor entry fail-fast.
    */
   public override async listMfaFactors(accessToken: string): Promise<MfaFactorInterface[]> {
      const user = await this.getAuthToken(accessToken)
      const rawFactors: unknown[] = Array.isArray(user.factors) ? user.factors : []

      const normalized: MfaFactorInterface[] = []
      for (const entry of rawFactors) {
         if (!entry || typeof entry !== 'object') {
            throw new AuthenticationError('Invalid GoTrue MFA response: malformed factor entry.')
         }
         const factor = entry as Record<string, unknown>
         if (factor.factor_type !== 'totp' && factor.factor_type !== 'webauthn') {
            continue
         }
         const id = this.requireNonEmptyString(factor.id, 'factor.id')
         if (factor.status !== 'verified' && factor.status !== 'unverified') {
            throw new AuthenticationError('Invalid GoTrue MFA response: unsupported factor status.')
         }
         const status: MfaFactorStatus = factor.status
         const factorType: MfaFactorType = factor.factor_type

         normalized.push({
            id,
            factorType,
            status,
            ...(typeof factor.friendly_name === 'string' && {
               friendlyName: factor.friendly_name,
            }),
            ...(typeof factor.created_at === 'string' && { createdAt: factor.created_at }),
            ...(typeof factor.updated_at === 'string' && { updatedAt: factor.updated_at }),
         })
      }

      return normalized
   }

   /**
    * Enrolls a new TOTP or WebAuthn/FIDO2 factor via GoTrue `/auth/v1/factors`.
    */
   public override async enrollMfa(
      accessToken: string,
      params: MfaEnrollParamsInterface
   ): Promise<MfaEnrollmentResultInterface> {
      const payload: Record<string, unknown> =
         params.factorType === 'totp'
            ? {
                 factor_type: 'totp',
                 ...(params.friendlyName !== undefined && { friendly_name: params.friendlyName }),
                 ...(params.issuer !== undefined && { issuer: params.issuer }),
              }
            : {
                 factor_type: 'webauthn',
                 ...(params.friendlyName !== undefined && { friendly_name: params.friendlyName }),
              }

      const data = await this.mfaRequest('/factors', accessToken, 'POST', 'enroll', payload)
      const id = this.requireNonEmptyString(data.id, 'id')
      const factorType = this.parseMfaFactorType(data.type)

      if (factorType === 'totp') {
         const rawTotp =
            data.totp && typeof data.totp === 'object'
               ? (data.totp as Record<string, unknown>)
               : null
         if (!rawTotp) {
            throw new AuthenticationError('Invalid GoTrue MFA response: missing totp payload.')
         }

         return {
            id,
            factorType,
            ...(typeof data.friendly_name === 'string' && { friendlyName: data.friendly_name }),
            totp: {
               qrCode: this.requireNonEmptyString(rawTotp.qr_code, 'totp.qr_code'),
               secret: this.requireNonEmptyString(rawTotp.secret, 'totp.secret'),
               uri: this.requireNonEmptyString(rawTotp.uri, 'totp.uri'),
            },
         }
      }

      return {
         id,
         factorType,
         ...(typeof data.friendly_name === 'string' && { friendlyName: data.friendly_name }),
      }
   }

   /**
    * Validates and extracts neutral WebAuthn creation options from GoTrue's `credential_options`.
    */
   protected parseWebAuthnCreationOptions(
      raw: Record<string, unknown>
   ): WebAuthnCreationOptionsInterface {
      const challenge = this.requireNonEmptyString(raw.challenge, 'webauthn.creationOptions.challenge')
      const rawRp = raw.rp && typeof raw.rp === 'object' ? (raw.rp as Record<string, unknown>) : null
      if (!rawRp) {
         throw new AuthenticationError('Invalid GoTrue MFA response: missing webauthn.creationOptions.rp.')
      }
      const rpName = this.requireNonEmptyString(rawRp.name, 'webauthn.creationOptions.rp.name')
      const rawUser =
         raw.user && typeof raw.user === 'object' ? (raw.user as Record<string, unknown>) : null
      if (!rawUser) {
         throw new AuthenticationError(
            'Invalid GoTrue MFA response: missing webauthn.creationOptions.user.'
         )
      }
      const userId = this.requireNonEmptyString(rawUser.id, 'webauthn.creationOptions.user.id')
      const userName = this.requireNonEmptyString(rawUser.name, 'webauthn.creationOptions.user.name')
      const userDisplayName = this.requireNonEmptyString(
         rawUser.displayName,
         'webauthn.creationOptions.user.displayName'
      )
      if (!Array.isArray(raw.pubKeyCredParams) || raw.pubKeyCredParams.length === 0) {
         throw new AuthenticationError(
            'Invalid GoTrue MFA response: missing webauthn.creationOptions.pubKeyCredParams.'
         )
      }

      return {
         ...(raw as Partial<WebAuthnCreationOptionsInterface>),
         challenge,
         rp: {
            ...(typeof rawRp.id === 'string' && { id: rawRp.id }),
            name: rpName,
         },
         user: {
            id: userId,
            name: userName,
            displayName: userDisplayName,
         },
         pubKeyCredParams: raw.pubKeyCredParams as WebAuthnCreationOptionsInterface['pubKeyCredParams'],
      }
   }

   /**
    * Validates and extracts neutral WebAuthn request options from GoTrue's `credential_options`.
    */
   protected parseWebAuthnRequestOptions(
      raw: Record<string, unknown>
   ): WebAuthnRequestOptionsInterface {
      const challenge = this.requireNonEmptyString(raw.challenge, 'webauthn.requestOptions.challenge')
      return {
         ...(raw as Partial<WebAuthnRequestOptionsInterface>),
         challenge,
      }
   }

   /**
    * Issues a GoTrue MFA challenge for a registered factor via `/auth/v1/factors/:id/challenge`.
    *
    * Note: GoTrue configures WebAuthn Relying Party (`rpId`/`rpOrigins`) server-side;
    * client-supplied `options.webauthn` overrides are rejected fail-fast rather than silently ignored.
    */
   public override async challengeMfa(
      accessToken: string,
      factorId: string,
      options?: MfaChallengeOptionsInterface
   ): Promise<MfaChallengeResultInterface> {
      if (options?.webauthn !== undefined) {
         throw new AuthenticationError(
            'Client-supplied WebAuthn RP options are not supported by SupabaseAuthAdapter; configure RP settings on GoTrue.'
         )
      }

      const data = await this.mfaRequest(
         `/factors/${encodeURIComponent(factorId)}/challenge`,
         accessToken,
         'POST',
         'challenge',
         {}
      )

      const id = this.requireNonEmptyString(data.id, 'id')
      const factorType = this.parseMfaFactorType(data.type)

      let webauthn: MfaWebAuthnChallengePayloadInterface | undefined
      if (factorType === 'webauthn') {
         const rawWebAuthn =
            data.webauthn && typeof data.webauthn === 'object'
               ? (data.webauthn as Record<string, unknown>)
               : null
         if (!rawWebAuthn) {
            throw new AuthenticationError(
               'Invalid GoTrue MFA response: missing webauthn challenge payload.'
            )
         }

         const ceremonyType = rawWebAuthn.type
         if (ceremonyType !== 'create' && ceremonyType !== 'request') {
            throw new AuthenticationError(
               'Invalid GoTrue MFA response: unsupported webauthn ceremony type.'
            )
         }

         const rawCredOptions = rawWebAuthn.credential_options
         if (!rawCredOptions || typeof rawCredOptions !== 'object') {
            throw new AuthenticationError(
               'Invalid GoTrue MFA response: missing webauthn credential_options.'
            )
         }

         const credRecord = rawCredOptions as Record<string, unknown>
         const unwrapped =
            credRecord.publicKey && typeof credRecord.publicKey === 'object'
               ? (credRecord.publicKey as Record<string, unknown>)
               : credRecord

         if (ceremonyType === 'create') {
            webauthn = {
               type: 'create',
               creationOptions: this.parseWebAuthnCreationOptions(unwrapped),
            }
         } else {
            webauthn = {
               type: 'request',
               requestOptions: this.parseWebAuthnRequestOptions(unwrapped),
            }
         }
      }

      return {
         id,
         factorType,
         ...(typeof data.expires_at === 'number' && { expiresAt: data.expires_at }),
         ...(webauthn && { webauthn }),
      }
   }

   /**
    * Verifies a GoTrue MFA challenge via `/auth/v1/factors/:id/verify`.
    * Fails closed unless GoTrue returns a non-empty, validated JWT carrying `aal === 'aal2'`.
    */
   public override async verifyMfa(
      accessToken: string,
      params: MfaVerifyParamsInterface
   ): Promise<MfaVerificationResultInterface> {
      const challengeId = this.requireNonEmptyString(params.challengeId, 'challengeId')
      let body: Record<string, unknown>

      if (params.factorType === 'totp') {
         const code = this.requireNonEmptyString(params.code, 'code')
         body = {
            challenge_id: challengeId,
            code,
         }
      } else {
         const credential = params.credential
         if (
            !credential ||
            typeof credential.id !== 'string' ||
            credential.id.trim().length === 0 ||
            typeof credential.rawId !== 'string' ||
            credential.rawId.trim().length === 0 ||
            credential.type !== 'public-key' ||
            !credential.response ||
            typeof credential.response.clientDataJSON !== 'string' ||
            credential.response.clientDataJSON.trim().length === 0
         ) {
            throw new AuthenticationError('Invalid WebAuthn credential response payload.')
         }

         let ceremonyType: 'create' | 'request'
         if ('attestationObject' in credential.response) {
            this.requireNonEmptyString(
               credential.response.attestationObject,
               'credential.response.attestationObject'
            )
            ceremonyType = 'create'
         } else if ('authenticatorData' in credential.response) {
            this.requireNonEmptyString(
               credential.response.authenticatorData,
               'credential.response.authenticatorData'
            )
            this.requireNonEmptyString(
               credential.response.signature,
               'credential.response.signature'
            )
            ceremonyType = 'request'
         } else {
            throw new AuthenticationError(
               'Unable to determine WebAuthn ceremony type from credential response.'
            )
         }

         body = {
            challenge_id: challengeId,
            webauthn: {
               type: ceremonyType,
               credential_response: credential,
            },
         }
      }

      const data = await this.mfaRequest(
         `/factors/${encodeURIComponent(params.factorId)}/verify`,
         accessToken,
         'POST',
         'verify',
         body
      )

      // Fail closed: require a non-empty access token verified by GoTrue with explicit aal === 'aal2'
      const newAccessToken = this.requireNonEmptyString(data.access_token, 'access_token')
      const verifiedUser = await this.getAuthToken(newAccessToken)
      if (verifiedUser?.aal !== 'aal2') {
         throw new AuthenticationError('MFA verification did not produce a valid aal2 session.')
      }

      const user =
         data.user && typeof data.user === 'object'
            ? (data.user as Record<string, unknown>)
            : undefined

      return {
         accessToken: newAccessToken,
         ...(typeof data.refresh_token === 'string' && { refreshToken: data.refresh_token }),
         ...(typeof data.expires_in === 'number' && { expiresIn: data.expires_in }),
         aal: 'aal2',
         ...(user && { user }),
      }
   }

   /**
    * Removes an enrolled MFA factor via `DELETE /auth/v1/factors/:id`.
    */
   public override async unenrollMfa(accessToken: string, factorId: string): Promise<void> {
      await this.mfaRequest(
         `/factors/${encodeURIComponent(factorId)}`,
         accessToken,
         'DELETE',
         'unenroll'
      )
   }

   /**
    * Resolves current and next Authenticator Assurance Level (`aal1` / `aal2`) for a validated token.
    * Computes `nextLevel` across all raw GoTrue verified factors (matching supabase-js behavior).
    */
   public override async getSessionAal(
      accessToken: string
   ): Promise<MfaSessionAssuranceInterface> {
      const user = await this.getAuthToken(accessToken)
      const rawFactors = Array.isArray(user.factors) ? user.factors : []
      const payload = this.extractValidatedJwtClaims(accessToken)
      const currentLevel: MfaAssuranceLevel | null =
         payload?.aal === 'aal1' || payload?.aal === 'aal2' ? payload.aal : null
      const hasVerifiedFactor = rawFactors.some(
         (factor: Record<string, unknown>) => factor.status === 'verified'
      )
      const nextLevel: MfaAssuranceLevel | null = hasVerifiedFactor ? 'aal2' : currentLevel

      const rawAmr = Array.isArray(payload?.amr) ? payload.amr : undefined
      const currentAuthenticationMethods = rawAmr
         ?.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
         .map((entry) => ({
            method: String(entry.method || ''),
            timestamp: Number(entry.timestamp || 0),
         }))

      return {
         currentLevel,
         nextLevel,
         ...(currentAuthenticationMethods && { currentAuthenticationMethods }),
      }
   }
}
