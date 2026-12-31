import { Auth, AuthParameters, AuthParametersKeys } from './Auth'
import { User } from '@quatrain/backend'
import { AuthInterface } from './types/AuthInterface'
import type {
   MfaAdapterInterface,
   MfaChallengeOptionsInterface,
   MfaChallengeResultInterface,
   MfaEnrollParamsInterface,
   MfaEnrollmentResultInterface,
   MfaFactorInterface,
   MfaSessionAssuranceInterface,
   MfaVerificationResultInterface,
   MfaVerifyParamsInterface,
} from './types/MfaInterface'
import { MfaNotSupportedError } from './MfaErrors'
import { ApiMiddleware, ApiRequest, ApiResponse } from '@quatrain/api'
import { HttpStatus, HttpHelper } from '@quatrain/http'

/**
 * Abstract base class that defines the contract for all authentication adapters.
 * Implementations should adapt standard authentication methods to specific providers
 * (e.g. Firebase, Supabase, basic auth).
 */
export abstract class AbstractAuthAdapter implements AuthInterface, MfaAdapterInterface {
   /** The `User` class reference to be used by the adapter. */
   static UserClass = User
   protected _alias: string = ''
   protected _params: AuthParameters = {}

   constructor(params: AuthParameters = {}) {
      this._params = params
   }

   /**
    * Express middleware capturing Bearer JWT tokens to execute auth verification.
    * 
    * @returns The middleware function.
    */
   public middleware(): ApiMiddleware {
      return async (req: ApiRequest, res: ApiResponse): Promise<boolean> => {
         const bearer = HttpHelper.parseBearerToken(req.headers?.authorization as string)
         
         if (bearer) {
            try {
               const user = await this.getAuthToken(bearer)
               if (user) {
                  return true // Authorized
               }
            } catch(e) {
               Auth.warn(`[${this.constructor.name}] Middleware token verification failed: ${(e as Error).message}`)
               Auth.debug((e as Error).stack)
            }
         }

         res.setHeader('WWW-Authenticate', 'Bearer realm="Core API"')
         res.status(HttpStatus.UNAUTHORIZED).send('Authentication required.')
         return false
      }
   }

   /**
    * Assigns a configuration parameter for the adapter.
    * 
    * @param key - The parameter key.
    * @param value - The parameter value.
    */
   setParam(key: AuthParametersKeys, value: any) {
      this._params[key] = value
   }

   /**
    * Retrieves a configuration parameter.
    * 
    * @param key - The parameter key to fetch.
    * @returns The corresponding configuration value.
    */
   getParam(key: AuthParametersKeys) {
      return this._params[key]
   }

   set alias(alias: string) {
      this._alias = alias
   }

   get alias() {
      return this._alias
   }

   /**
    * Registers a new user directly in the authentication provider.
    * 
    * @param user - The User object.
    * @param clearPassword - The plaintext password.
    * @returns A promise resolving to the registration response.
    */
   abstract register(user: User, clearPassword?: string): Promise<any>

   /**
    * Authenticates a user by login and password (generates tokens).
    * 
    * @param login - User's email or login name.
    * @param password - Plaintext password.
    * @returns A promise resolving to the token payload.
    */
   abstract signup(login: string, password: string): Promise<any>

   /**
    * Terminates the current authentication session.
    * 
    * @param user - The User footprint.
    * @returns A promise resolving to the provider's signout response.
    */
   abstract signout(user: User): Promise<any>

   /**
    * Updates user credentials or metadata within the external auth provider.
    * 
    * @param user - The User to modify.
    * @param updatable - The delta payload of properties to update.
    * @returns A promise resolving when the update completes.
    */
   abstract update(user: User, updatable: any): Promise<any>

   /**
    * Hard-deletes a user from the authentication provider.
    * 
    * @param user - The User to delete.
    * @returns A promise resolving on successful deletion.
    */
   abstract delete(user: User): Promise<any>

   /**
    * Validates and decodes an incoming authentication token.
    * 
    * @param token - The raw token string (e.g. JWT).
    * @returns The decoded token data payload.
    */
   abstract getAuthToken(token: string): any

   /**
    * Refreshes an expired access token using a valid refresh token.
    * 
    * @param refreshToken - The refresh token string.
    * @returns A promise resolving to the new access token payload.
    */
   abstract refreshToken(refreshToken: string): Promise<any>

   /**
    * Invalidates a specific access token explicitly.
    * 
    * @param token - The token string to revoke.
    * @returns Action response from the provider.
    */
   abstract revokeAuthToken(token: string): any

   /**
    * Injects custom claims (e.g. role, tenant info) into the user's token structure.
    * 
    * @param id - The user ID.
    * @param claims - The payload of claims to merge.
    * @returns Action response from the provider.
    */
   abstract setCustomUserClaims(id: string, claims: any): any

   /**
    * Initiates password recovery/reset process for a user.
    * 
    * @param email - The user email.
    * @param redirectTo - Optional redirect destination.
    */
   recoverPassword(email: string, redirectTo?: string): Promise<any> {
      throw new Error('Password recovery not implemented for this adapter')
   }

   /**
    * Returns the pluggable endpoint handler function for this adapter, if any.
    * 
    * @returns The EndpointHandler callback or null.
    */
   public getEndpointHandler(): any {
      return null
   }

   /**
    * Indicates whether this auth adapter supports multi-factor authentication.
    */
   public supportsMfa(): boolean {
      return false
   }

   /**
    * Lists enrolled MFA factors for the user associated with the given access token.
    */
   public async listMfaFactors(_accessToken: string): Promise<MfaFactorInterface[]> {
      throw new MfaNotSupportedError()
   }

   /**
    * Initiates enrollment of a new MFA factor (TOTP or WebAuthn/FIDO2).
    */
   public async enrollMfa(
      _accessToken: string,
      _params: MfaEnrollParamsInterface
   ): Promise<MfaEnrollmentResultInterface> {
      throw new MfaNotSupportedError()
   }

   /**
    * Creates a verification challenge for a registered MFA factor.
    */
   public async challengeMfa(
      _accessToken: string,
      _factorId: string,
      _options?: MfaChallengeOptionsInterface
   ): Promise<MfaChallengeResultInterface> {
      throw new MfaNotSupportedError()
   }

   /**
    * Verifies an MFA challenge and returns a guaranteed elevated (`aal2`) session.
    */
   public async verifyMfa(
      _accessToken: string,
      _params: MfaVerifyParamsInterface
   ): Promise<MfaVerificationResultInterface> {
      throw new MfaNotSupportedError()
   }

   /**
    * Removes an enrolled MFA factor from the user's account.
    */
   public async unenrollMfa(_accessToken: string, _factorId: string): Promise<void> {
      throw new MfaNotSupportedError()
   }

   /**
    * Resolves the current and next Authenticator Assurance Level (`aal1` / `aal2`) for a validated token.
    */
   public async getSessionAal(_accessToken: string): Promise<MfaSessionAssuranceInterface> {
      throw new MfaNotSupportedError()
   }

   /**
    * Generates one-time recovery codes for the user (optional adapter capability).
    */
   public async generateRecoveryCodes(_accessToken: string): Promise<string[]> {
      throw new MfaNotSupportedError()
   }

   /**
    * Verifies and consumes a single-use recovery code to return an elevated (`aal2`) session.
    */
   public async verifyRecoveryCode(
      _accessToken: string,
      _code: string
   ): Promise<MfaVerificationResultInterface> {
      throw new MfaNotSupportedError()
   }
}
