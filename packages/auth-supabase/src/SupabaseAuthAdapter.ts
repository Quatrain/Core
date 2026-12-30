import { User } from '@quatrain/backend'
import {
   Auth,
   AbstractAuthAdapter,
   AuthenticationError,
   AuthParameters,
   MfaInvalidCodeError,
} from '@quatrain/auth'
import type {
   MfaAssuranceLevel,
   MfaChallengeResultInterface,
   MfaEnrollParamsInterface,
   MfaEnrollmentResultInterface,
   MfaFactorInterface,
   MfaFactorStatus,
   MfaFactorType,
   MfaSessionAssuranceInterface,
   MfaVerificationResultInterface,
   MfaVerifyParamsInterface,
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
    * Decodes the payload section of a verified JWT string without mutating global client state.
    */
   protected decodeJwtPayload(token: string): Record<string, unknown> | null {
      const parts = token.split('.')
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
    * Executes an authenticated GoTrue REST API request statelessly for a specific user access token.
    */
   protected async mfaRequest(
      path: string,
      accessToken: string,
      method: 'GET' | 'POST' | 'DELETE',
      body?: Record<string, unknown>
   ): Promise<Record<string, unknown>> {
      const baseUrl = String(this._params.config?.supabaseUrl || '').replace(/\/+$/, '')
      const apiKey = String(this._params.config?.supabaseKey || '')
      const url = `${baseUrl}/auth/v1${path}`

      const response = await fetch(url, {
         method,
         headers: {
            apikey: apiKey,
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
         },
         ...(body !== undefined && { body: JSON.stringify(body) }),
      })

      const text = await response.text()
      let data: Record<string, unknown> = {}
      if (text) {
         try {
            const parsed: unknown = JSON.parse(text)
            if (parsed && typeof parsed === 'object') {
               data = parsed as Record<string, unknown>
            }
         } catch {
            data = { message: text }
         }
      }

      if (!response.ok) {
         const errorMessage =
            (typeof data.msg === 'string' && data.msg) ||
            (typeof data.message === 'string' && data.message) ||
            (typeof data.error_description === 'string' && data.error_description) ||
            `GoTrue MFA request failed with status ${response.status}`
         const errorCode = typeof data.error_code === 'string' ? data.error_code : ''

         if (
            response.status === 422 ||
            errorCode.includes('mfa') ||
            errorMessage.toLowerCase().includes('invalid totp') ||
            errorMessage.toLowerCase().includes('invalid code')
         ) {
            throw new MfaInvalidCodeError(errorMessage)
         }

         throw new AuthenticationError(errorMessage)
      }

      return data
   }

   /**
    * Resolves a raw Bearer token via the Supabase Auth API (`getUser`).
    * 
    * @param bearer - Raw JWT string.
    * @returns The decoded user object (augmented with `aal` when present in the verified JWT).
    * @throws {AuthenticationError} If verification fails.
    */
   async getAuthToken(bearer: string) {
      const token = await this._client.auth.getUser(bearer)
      if (token.data && token.data.user) {
         const payload = this.decodeJwtPayload(bearer)
         const aal = payload?.aal
         if (aal === 'aal1' || aal === 'aal2') {
            return { ...token.data.user, aal }
         }
         return token.data.user
      }
      const reason = token.error?.message ? `: ${token.error.message}` : ''
      throw new AuthenticationError(`Unable to retrieve auth token from Supabase${reason}`)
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
    */
   public override async listMfaFactors(accessToken: string): Promise<MfaFactorInterface[]> {
      const user = await this.getAuthToken(accessToken)
      const rawFactors = Array.isArray(user.factors) ? user.factors : []

      return rawFactors
         .filter(
            (factor: Record<string, unknown>) =>
               factor.factor_type === 'totp' || factor.factor_type === 'webauthn'
         )
         .map((factor: Record<string, unknown>): MfaFactorInterface => ({
            id: String(factor.id),
            factorType: factor.factor_type as MfaFactorType,
            status: (factor.status === 'verified' ? 'verified' : 'unverified') as MfaFactorStatus,
            ...(typeof factor.friendly_name === 'string' && {
               friendlyName: factor.friendly_name,
            }),
            ...(typeof factor.created_at === 'string' && { createdAt: factor.created_at }),
            ...(typeof factor.updated_at === 'string' && { updatedAt: factor.updated_at }),
         }))
   }

   /**
    * Enrolls a new TOTP or WebAuthn/FIDO2 factor via GoTrue `/auth/v1/factors`.
    */
   public override async enrollMfa(
      accessToken: string,
      params: MfaEnrollParamsInterface
   ): Promise<MfaEnrollmentResultInterface> {
      const payload: Record<string, unknown> = {
         factor_type: params.factorType,
         ...(params.friendlyName !== undefined && { friendly_name: params.friendlyName }),
         ...(params.issuer !== undefined && { issuer: params.issuer }),
         ...(params.webauthn !== undefined && { webauthn: params.webauthn }),
      }

      const data = await this.mfaRequest('/factors', accessToken, 'POST', payload)
      const totp =
         data.totp && typeof data.totp === 'object'
            ? (data.totp as Record<string, unknown>)
            : undefined

      const webauthn =
         data.webauthn && typeof data.webauthn === 'object'
            ? (data.webauthn as Record<string, unknown>)
            : undefined

      return {
         id: String(data.id),
         factorType: (data.type === 'webauthn' ? 'webauthn' : 'totp') as MfaFactorType,
         ...(typeof data.friendly_name === 'string' && { friendlyName: data.friendly_name }),
         ...(totp && {
            totp: {
               qrCode: String(totp.qr_code || ''),
               secret: String(totp.secret || ''),
               uri: String(totp.uri || ''),
            },
         }),
         ...(webauthn && { webauthn }),
      }
   }

   /**
    * Issues a GoTrue MFA challenge for a registered factor via `/auth/v1/factors/:id/challenge`.
    */
   public override async challengeMfa(
      accessToken: string,
      factorId: string,
      options?: Record<string, unknown>
   ): Promise<MfaChallengeResultInterface> {
      const data = await this.mfaRequest(
         `/factors/${encodeURIComponent(factorId)}/challenge`,
         accessToken,
         'POST',
         options || {}
      )

      const webauthn =
         data.webauthn && typeof data.webauthn === 'object'
            ? (data.webauthn as Record<string, unknown>)
            : undefined

      return {
         id: String(data.id),
         factorType: (data.type === 'webauthn' ? 'webauthn' : 'totp') as MfaFactorType,
         ...(typeof data.expires_at === 'number' && { expiresAt: data.expires_at }),
         ...(webauthn && { webauthn }),
      }
   }

   /**
    * Verifies a GoTrue MFA challenge via `/auth/v1/factors/:id/verify` and returns the elevated aal2 session.
    */
   public override async verifyMfa(
      accessToken: string,
      params: MfaVerifyParamsInterface
   ): Promise<MfaVerificationResultInterface> {
      const body: Record<string, unknown> = {
         challenge_id: params.challengeId,
         ...(params.code !== undefined && { code: params.code }),
         ...(params.webauthn !== undefined && { webauthn: params.webauthn }),
      }

      const data = await this.mfaRequest(
         `/factors/${encodeURIComponent(params.factorId)}/verify`,
         accessToken,
         'POST',
         body
      )

      const newAccessToken = String(data.access_token || '')
      const jwtPayload = this.decodeJwtPayload(newAccessToken)
      const aal: MfaAssuranceLevel = jwtPayload?.aal === 'aal1' ? 'aal1' : 'aal2'

      const user =
         data.user && typeof data.user === 'object'
            ? (data.user as Record<string, unknown>)
            : undefined

      return {
         accessToken: newAccessToken,
         ...(typeof data.refresh_token === 'string' && { refreshToken: data.refresh_token }),
         ...(typeof data.expires_in === 'number' && { expiresIn: data.expires_in }),
         aal,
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
         'DELETE'
      )
   }

   /**
    * Resolves current and next Authenticator Assurance Level (`aal1` / `aal2`) for an access token.
    */
   public override async getSessionAal(
      accessToken: string
   ): Promise<MfaSessionAssuranceInterface> {
      const factors = await this.listMfaFactors(accessToken)
      const payload = this.decodeJwtPayload(accessToken)
      const currentLevel: MfaAssuranceLevel | null =
         payload?.aal === 'aal1' || payload?.aal === 'aal2' ? payload.aal : null
      const hasVerifiedFactor = factors.some((factor) => factor.status === 'verified')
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
