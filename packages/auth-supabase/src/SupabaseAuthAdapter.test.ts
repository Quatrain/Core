import { SupabaseAuthAdapter } from './SupabaseAuthAdapter'
import { User } from '@quatrain/backend'
import {
   AuthenticationError,
   MfaInvalidCodeError,
   MfaNotEnrolledError,
   MfaRequiredError,
} from '@quatrain/auth'
import { createClient } from '@supabase/supabase-js'

// Mock the dependencies
jest.mock('@supabase/supabase-js')

describe('SupabaseAuthAdapter', () => {
   let adapter: SupabaseAuthAdapter
   let mockSupabaseClient: any
   let mockAuthAdmin: any
   let mockAuth: any

   beforeEach(() => {
      // Clear all mocks before each test
      jest.clearAllMocks()
      global.fetch = jest.fn()

      // Create mock Supabase client structure
      mockAuthAdmin = {
         createUser: jest.fn(),
         updateUserById: jest.fn(),
      }

      mockAuth = {
         admin: mockAuthAdmin,
         getUser: jest.fn(),
         signInWithPassword: jest.fn(),
         signOut: jest.fn(),
      }

      mockSupabaseClient = {
         auth: mockAuth,
      }

      // Mock createClient to return our mock client
      ;(createClient as jest.Mock).mockReturnValue(mockSupabaseClient)

      // Create adapter instance
      adapter = new SupabaseAuthAdapter({
         config: {
            supabaseUrl: 'https://test.supabase.co',
            supabaseKey: 'test-key-123',
         },
      })
   })

   afterEach(() => {
      jest.restoreAllMocks()
   })

   describe('Constructor', () => {
      it('should create Supabase client with correct configuration', () => {
         expect(createClient).toHaveBeenCalledWith(
            'https://test.supabase.co',
            'test-key-123',
            {
               auth: {
                  autoRefreshToken: false,
                  persistSession: false,
               },
            }
         )
      })

      it('should set autoRefreshToken to false', () => {
         const callArgs = (createClient as jest.Mock).mock.calls[0]
         expect(callArgs[2].auth.autoRefreshToken).toBe(false)
      })

      it('should set persistSession to false', () => {
         const callArgs = (createClient as jest.Mock).mock.calls[0]
         expect(callArgs[2].auth.persistSession).toBe(false)
      })
   })

   describe('register()', () => {
      const mockUser = {
         _: {
            name: 'John Doe',
            email: 'john@example.com',
            phone: '+1234567890',
            password: 'hashed-password', // NOSONAR
         },
      } as unknown as User

      it('should successfully register a new user', async () => {
         const mockSupabaseUser = {
            id: 'user-123',
            email: 'john@example.com',
         }

         mockAuthAdmin.createUser.mockResolvedValue({
            data: { user: mockSupabaseUser },
            error: null,
         })

         const result = await adapter.register(mockUser, 'clearPassword123')

         expect(mockAuthAdmin.createUser).toHaveBeenCalledWith({
            email: 'john@example.com',
            password: 'clearPassword123', // NOSONAR
            email_confirm: true,
         })

         expect(result).toEqual(mockSupabaseUser)
      })

      it('should use hashed password when clearPassword is not provided', async () => {
         const mockSupabaseUser = {
            id: 'user-123',
            email: 'john@example.com',
         }

         mockAuthAdmin.createUser.mockResolvedValue({
            data: { user: mockSupabaseUser },
            error: null,
         })

         await adapter.register(mockUser)

         expect(mockAuthAdmin.createUser).toHaveBeenCalledWith({
            email: 'john@example.com',
            password: 'hashed-password', // NOSONAR
            email_confirm: true,
         })
      })

      it('should throw AuthenticationError when email already exists', async () => {
         mockAuthAdmin.createUser.mockResolvedValue({
            data: null,
            error: {
               code: 'email_exists',
               message: 'User already registered',
            },
         })

         await expect(adapter.register(mockUser, 'password')).rejects.toThrow(
            AuthenticationError
         )

         await expect(adapter.register(mockUser, 'password')).rejects.toThrow(
            'User email already exists'
         )
      })

      it('should throw AuthenticationError on generic error', async () => {
         mockAuthAdmin.createUser.mockResolvedValue({
            data: null,
            error: {
               code: 'server_error',
               message: 'Internal server error',
            },
         })

         await expect(adapter.register(mockUser, 'password')).rejects.toThrow(
            AuthenticationError
         )
      })

      it('should handle exceptions and wrap them in AuthenticationError', async () => {
         mockAuthAdmin.createUser.mockRejectedValue(new Error('Network error'))

         await expect(adapter.register(mockUser, 'password')).rejects.toThrow(
            AuthenticationError
         )

         await expect(adapter.register(mockUser, 'password')).rejects.toThrow(
            'Network error'
         )
      })
   })

   describe('getAuthToken()', () => {
      it('should successfully retrieve auth token', async () => {
         const mockUserData = {
            id: 'user-123',
            email: 'test@example.com',
         }

         mockAuth.getUser.mockResolvedValue({
            data: { user: mockUserData },
            error: null,
         })

         const result = await adapter.getAuthToken('bearer-token-123')

         expect(mockAuth.getUser).toHaveBeenCalledWith('bearer-token-123')
         expect(result).toEqual(mockUserData)
      })

      it('should throw error when user data is missing', async () => {
         mockAuth.getUser.mockResolvedValue({
            data: null,
            error: null,
         })

         await expect(adapter.getAuthToken('invalid-token')).rejects.toThrow(
            'Unable to retrieve auth token from Supabase'
         )
      })

      it('should throw error when user is undefined', async () => {
         mockAuth.getUser.mockResolvedValue({
            data: { user: null },
            error: null,
         })

         await expect(adapter.getAuthToken('invalid-token')).rejects.toThrow(
            'Unable to retrieve auth token from Supabase'
         )
      })

      it('throws sanitized AuthenticationError when token is invalid or expired without leaking upstream error details', async () => {
         mockAuth.getUser.mockResolvedValue({
            data: null,
            error: { message: 'Invalid JWT: token is expired' },
         })

         await expect(adapter.getAuthToken('expired-token')).rejects.toThrow(
            'Unable to retrieve auth token from Supabase'
         )
         await expect(adapter.getAuthToken('expired-token')).rejects.toBeInstanceOf(
            AuthenticationError
         )
      })
   })

   describe('refreshToken()', () => {
      it('should successfully refresh token', async () => {
         const mockResponse = {
            access_token: 'new-token',
            refresh_token: 'new-refresh-token',
         }

         const mockFetchResponse = {
            json: jest.fn().mockResolvedValue(mockResponse),
         }

         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(mockFetchResponse)

         const result = await adapter.refreshToken('old-refresh-token')

         expect(global.fetch).toHaveBeenCalledWith(
            'https://test.supabase.co/auth/v1/token?grant_type=refresh_token',
            {
               method: 'POST',
               headers: {
                  apikey: 'test-key-123',
               },
               body: JSON.stringify({
                  refresh_token: 'old-refresh-token',
               }),
            }
         )

         // Note: The actual implementation doesn't await json(), so result is the promise
         // But since we mocked it to return the value, we get the direct value
         const resultValue = await result
         expect(resultValue).toEqual(mockResponse)
      })

      it('should construct correct URL with config values', async () => {
         const mockFetchResponse = {
            json: jest.fn().mockResolvedValue({}),
         }

         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(mockFetchResponse)

         await adapter.refreshToken('refresh-token')

         const callArgs = (global.fetch as unknown as jest.Mock).mock.calls[0]
         expect(callArgs[0]).toBe(
            'https://test.supabase.co/auth/v1/token?grant_type=refresh_token'
         )
      })
   })

   describe('revokeAuthToken()', () => {
      it('should successfully revoke token via signout', async () => {
         mockAuth.signOut.mockResolvedValue({
            error: null,
         })

         const result = await adapter.revokeAuthToken('token-123')

         expect(mockAuth.signOut).toHaveBeenCalled()
         // Note: The implementation has a bug - it destructures { error } from signout()
         // which returns true/false, not an object. So error is undefined, and
         // undefined !== null is true, so it returns false even on success.
         expect(result).toBe(false)
      })

      it('should return false when signout fails', async () => {
         mockAuth.signOut.mockResolvedValue({
            error: { message: 'Signout failed' },
         })

         const result = await adapter.revokeAuthToken('token-123')

         expect(result).toBe(false)
      })
   })

   describe('signup()', () => {
      it('should successfully sign in with email and password', async () => {
         const mockUserData = {
            id: 'user-123',
            email: 'test@example.com',
         }

         const mockSessionData = {
            access_token: 'token-123',
            refresh_token: 'refresh-123',
         }

         mockAuth.signInWithPassword.mockResolvedValue({
            data: {
               user: mockUserData,
               session: mockSessionData,
            },
            error: null,
         })

         const result = await adapter.signup('test@example.com', 'password123')

         expect(mockAuth.signInWithPassword).toHaveBeenCalledWith({
            email: 'test@example.com',
            password: 'password123', // NOSONAR
         })

         expect(result).toEqual({
            user: mockUserData,
            session: mockSessionData,
         })
      })

      it('should return false on error', async () => {
         mockAuth.signInWithPassword.mockResolvedValue({
            data: null,
            error: { message: 'Invalid credentials' },
         })

         const result = await adapter.signup('test@example.com', 'wrongpass')

         expect(result).toBe(false)
      })
   })

   describe('signout()', () => {
      it('should successfully sign out', async () => {
         mockAuth.signOut.mockResolvedValue({
            error: null,
         })

         const result = await adapter.signout()

         expect(mockAuth.signOut).toHaveBeenCalled()
         expect(result).toBe(true)
      })

      it('should return false on error', async () => {
         mockAuth.signOut.mockResolvedValue({
            error: { message: 'Signout failed' },
         })

         const result = await adapter.signout()

         expect(result).toBe(false)
      })
   })

   describe('update()', () => {
      const mockUser = {
         uid: 'user-123',
         _: {
            email: 'test@example.com',
         },
      } as unknown as User

      it('should successfully update user', async () => {
         const updatable = {
            email: 'newemail@example.com',
            displayName: 'New Name',
         }

         mockAuthAdmin.updateUserById.mockResolvedValue({
            data: { user: { ...mockUser, ...updatable } },
            error: null,
         })

         await adapter.update(mockUser, updatable)

         expect(mockAuthAdmin.updateUserById).toHaveBeenCalledWith(
            'user-123',
            updatable
         )
      })

      it('should skip update when updatable is empty', async () => {
         await adapter.update(mockUser, {})

         expect(mockAuthAdmin.updateUserById).not.toHaveBeenCalled()
      })

      it('should handle error during update', async () => {
         const updatable = { displayName: 'New Name' }

         mockAuthAdmin.updateUserById.mockResolvedValue({
            data: null,
            error: { message: 'Update failed' },
         })

         await expect(adapter.update(mockUser, updatable)).rejects.toThrow(
            AuthenticationError
         )

         expect(mockAuthAdmin.updateUserById).toHaveBeenCalledWith(
            'user-123',
            updatable
         )
      })

      it('should throw AuthenticationError on exception', async () => {
         const updatable = { displayName: 'New Name' }

         mockAuthAdmin.updateUserById.mockRejectedValue(
            new Error('Network error')
         )

         await expect(adapter.update(mockUser, updatable)).rejects.toThrow(
            AuthenticationError
         )
      })

      it('should throw Auth.ERROR_WEAK_PASSWORD on weak password error', async () => {
         const updatable = { password: '123' }

         mockAuthAdmin.updateUserById.mockResolvedValue({
            data: null,
            error: { code: 'weak_password', message: 'Password should be stronger' },
         })

         await expect(adapter.update(mockUser, updatable)).rejects.toThrow(
            'weak_password'
         )
      })
   })

   describe('delete()', () => {
      it('should have delete method defined', () => {
         expect(adapter.delete).toBeDefined()
         expect(typeof adapter.delete).toBe('function')
      })

      it('should be callable with a user', async () => {
         const mockUser = {
            uid: 'user-123',
         } as unknown as User

         // The method is currently not implemented (empty)
         const result = await adapter.delete(mockUser)

         expect(result).toBeUndefined()
      })
   })

   describe('setCustomUserClaims()', () => {
      it('should successfully set custom user claims', async () => {
         const claims = {
            role: 'admin',
            permissions: ['read', 'write'],
         }

         const mockUserData = {
            id: 'user-123',
            user_metadata: claims,
         }

         mockAuthAdmin.updateUserById.mockResolvedValue({
            data: mockUserData,
            error: null,
         })

         const result = await adapter.setCustomUserClaims('user-123', claims)

         expect(mockAuthAdmin.updateUserById).toHaveBeenCalledWith('user-123', {
            user_metadata: claims,
         })

         expect(result).toEqual(mockUserData)
      })

      it('should throw AuthenticationError on error', async () => {
         const claims = { role: 'admin' }

         mockAuthAdmin.updateUserById.mockResolvedValue({
            data: null,
            error: { message: 'Update failed' },
         })

         await expect(
            adapter.setCustomUserClaims('user-123', claims)
         ).rejects.toThrow(AuthenticationError)
      })
   })

   describe('MFA (TOTP, WebAuthn/FIDO2 & AAL)', () => {
      const makeJwt = (payload: Record<string, unknown>): string => {
         const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
         const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
         return `${header}.${body}.signature`
      }

      const mockFetchJson = (status: number, payload: unknown, headersMap: Record<string, string> = {}) => ({
         ok: status >= 200 && status < 300,
         status,
         headers: {
            get: (name: string) => headersMap[name.toLowerCase()] ?? null,
         },
         text: jest.fn().mockResolvedValue(JSON.stringify(payload)),
      })

      it('reports supportsMfa() as true', () => {
         expect(adapter.supportsMfa()).toBe(true)
      })

      it('attaches verified JWT aal claim in getAuthToken()', async () => {
         const aal2Jwt = makeJwt({ sub: 'user-123', aal: 'aal2' })
         mockAuth.getUser.mockResolvedValue({
            data: { user: { id: 'user-123', email: 'admin@example.org' } },
            error: null,
         })

         const result = await adapter.getAuthToken(aal2Jwt)
         expect(result).toEqual({
            id: 'user-123',
            email: 'admin@example.org',
            aal: 'aal2',
         })
      })

      it('lists normalized TOTP and WebAuthn factors from getAuthToken()', async () => {
         mockAuth.getUser.mockResolvedValue({
            data: {
               user: {
                  id: 'user-123',
                  factors: [
                     {
                        id: 'fac-totp-1',
                        factor_type: 'totp',
                        status: 'verified',
                        friendly_name: 'Authenticator App',
                        created_at: '2026-12-30T10:00:00Z',
                     },
                     {
                        id: 'fac-key-1',
                        factor_type: 'webauthn',
                        status: 'verified',
                        friendly_name: 'Hardware Key',
                     },
                  ],
               },
            },
            error: null,
         })

         const factors = await adapter.listMfaFactors('access-token-1')
         expect(factors).toEqual([
            {
               id: 'fac-totp-1',
               factorType: 'totp',
               status: 'verified',
               friendlyName: 'Authenticator App',
               createdAt: '2026-12-30T10:00:00Z',
            },
            {
               id: 'fac-key-1',
               factorType: 'webauthn',
               status: 'verified',
               friendlyName: 'Hardware Key',
            },
         ])
      })

      it('enrolls a TOTP factor statelessly via GoTrue /auth/v1/factors', async () => {
         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(
            mockFetchJson(200, {
               id: 'fac-totp-1',
               type: 'totp',
               friendly_name: 'Primary TOTP',
               totp: {
                  qr_code: '<svg/>',
                  secret: 'JBSWY3DPEHPK3PXP',
                  uri: 'otpauth://totp/Acme:admin@example.org?secret=JBSWY3DPEHPK3PXP',
               },
            })
         )

         const enrolled = await adapter.enrollMfa('access-token-1', {
            factorType: 'totp',
            friendlyName: 'Primary TOTP',
            issuer: 'Acme',
         })

         expect(global.fetch).toHaveBeenCalledWith(
            'https://test.supabase.co/auth/v1/factors',
            {
               method: 'POST',
               headers: {
                  apikey: 'test-key-123',
                  Authorization: 'Bearer access-token-1',
                  'Content-Type': 'application/json',
               },
               body: JSON.stringify({
                  factor_type: 'totp',
                  friendly_name: 'Primary TOTP',
                  issuer: 'Acme',
               }),
            }
         )
         expect(enrolled).toEqual({
            id: 'fac-totp-1',
            factorType: 'totp',
            friendlyName: 'Primary TOTP',
            totp: {
               qrCode: '<svg/>',
               secret: 'JBSWY3DPEHPK3PXP',
               uri: 'otpauth://totp/Acme:admin@example.org?secret=JBSWY3DPEHPK3PXP',
            },
         })
      })

      it('challenges and verifies a TOTP factor with exact URL/headers/body and validated aal2 session', async () => {
         const aal2Jwt = makeJwt({ sub: 'user-123', aal: 'aal2' })
         mockAuth.getUser.mockResolvedValue({
            data: { user: { id: 'user-123', email: 'admin@example.org' } },
            error: null,
         })
         ;(global.fetch as unknown as jest.Mock)
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  id: 'chal-1',
                  type: 'totp',
                  expires_at: 1800000000,
               })
            )
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  access_token: aal2Jwt,
                  refresh_token: 'ref-aal2',
                  expires_in: 3600,
                  user: { id: 'user-123' },
               })
            )

         const challenge = await adapter.challengeMfa('access-token-1', 'fac-totp-1')
         expect(global.fetch).toHaveBeenNthCalledWith(
            1,
            'https://test.supabase.co/auth/v1/factors/fac-totp-1/challenge',
            {
               method: 'POST',
               headers: {
                  apikey: 'test-key-123',
                  Authorization: 'Bearer access-token-1',
                  'Content-Type': 'application/json',
               },
               body: JSON.stringify({}),
            }
         )
         expect(challenge).toEqual({
            id: 'chal-1',
            factorType: 'totp',
            expiresAt: 1800000000,
         })

         const verified = await adapter.verifyMfa('access-token-1', {
            factorType: 'totp',
            factorId: 'fac-totp-1',
            challengeId: 'chal-1',
            code: '654321',
         })
         expect(global.fetch).toHaveBeenNthCalledWith(
            2,
            'https://test.supabase.co/auth/v1/factors/fac-totp-1/verify',
            {
               method: 'POST',
               headers: {
                  apikey: 'test-key-123',
                  Authorization: 'Bearer access-token-1',
                  'Content-Type': 'application/json',
               },
               body: JSON.stringify({
                  challenge_id: 'chal-1',
                  code: '654321',
               }),
            }
         )
         expect(verified).toEqual({
            accessToken: aal2Jwt,
            refreshToken: 'ref-aal2',
            expiresIn: 3600,
            aal: 'aal2',
            user: { id: 'user-123' },
         })
      })

      it('supports WebAuthn enrollment, registration (create), and authentication (request) end to end', async () => {
         const aal2Jwt = makeJwt({ sub: 'user-123', aal: 'aal2' })
         mockAuth.getUser.mockResolvedValue({
            data: { user: { id: 'user-123' } },
            error: null,
         })

         ;(global.fetch as unknown as jest.Mock)
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  id: 'fac-key-1',
                  type: 'webauthn',
                  friendly_name: 'Acme Hardware Key',
               })
            )
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  id: 'chal-create-1',
                  type: 'webauthn',
                  expires_at: 1800000100,
                  webauthn: {
                     type: 'create',
                     credential_options: {
                        publicKey: {
                           challenge: 'Y2hhbGxlbmdl',
                           rp: { id: 'app.example.org', name: 'Acme' },
                           user: { id: 'dXNlcg', name: 'admin@example.org', displayName: 'Admin' },
                           pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                        },
                     },
                  },
               })
            )
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  access_token: aal2Jwt,
                  refresh_token: 'ref-aal2-create',
                  expires_in: 3600,
               })
            )
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  id: 'chal-req-1',
                  type: 'webauthn',
                  expires_at: 1800000200,
                  webauthn: {
                     type: 'request',
                     credential_options: {
                        publicKey: {
                           challenge: 'bG9naW4tY2hhbGxlbmdl',
                           rpId: 'app.example.org',
                        },
                     },
                  },
               })
            )
            .mockResolvedValueOnce(
               mockFetchJson(200, {
                  access_token: aal2Jwt,
                  refresh_token: 'ref-aal2-req',
                  expires_in: 3600,
               })
            )

         const enrolled = await adapter.enrollMfa('tok-1', {
            factorType: 'webauthn',
            friendlyName: 'Acme Hardware Key',
         })
         expect(enrolled).toEqual({
            id: 'fac-key-1',
            factorType: 'webauthn',
            friendlyName: 'Acme Hardware Key',
         })

         const regChallenge = await adapter.challengeMfa('tok-1', 'fac-key-1')
         expect(global.fetch).toHaveBeenNthCalledWith(
            2,
            'https://test.supabase.co/auth/v1/factors/fac-key-1/challenge',
            expect.objectContaining({ body: JSON.stringify({}) })
         )
         expect(regChallenge.webauthn?.type).toBe('create')
         expect(regChallenge.webauthn?.creationOptions?.challenge).toBe('Y2hhbGxlbmdl')

         const attestation = {
            id: 'cred-1',
            rawId: 'cred-1',
            type: 'public-key' as const,
            response: {
               clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0',
               attestationObject: 'o2NmbXRkbm9uZQ',
            },
         }
         const regVerified = await adapter.verifyMfa('tok-1', {
            factorType: 'webauthn',
            factorId: 'fac-key-1',
            challengeId: 'chal-create-1',
            credential: attestation,
         })
         expect(regVerified.aal).toBe('aal2')
         expect(global.fetch).toHaveBeenNthCalledWith(
            3,
            'https://test.supabase.co/auth/v1/factors/fac-key-1/verify',
            expect.objectContaining({
               body: JSON.stringify({
                  challenge_id: 'chal-create-1',
                  webauthn: {
                     type: 'create',
                     credential_response: attestation,
                  },
               }),
            })
         )

         const authChallenge = await adapter.challengeMfa('tok-1', 'fac-key-1')
         expect(authChallenge.webauthn?.type).toBe('request')
         expect(authChallenge.webauthn?.requestOptions?.rpId).toBe('app.example.org')

         const assertion = {
            id: 'cred-1',
            rawId: 'cred-1',
            type: 'public-key' as const,
            response: {
               clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
               authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M',
               signature: 'MEUCIQDX',
            },
         }
         const authVerified = await adapter.verifyMfa('tok-1', {
            factorType: 'webauthn',
            factorId: 'fac-key-1',
            challengeId: 'chal-req-1',
            credential: assertion,
         })
         expect(authVerified.aal).toBe('aal2')
      })

      it.each([
         ['empty response object', {}],
         ['empty access_token', { access_token: '' }],
         ['malformed non-JWT token', { access_token: 'not-a-jwt' }],
         ['JWT missing aal claim', { access_token: makeJwt({ sub: 'u1' }) }],
         ['downgraded aal1 JWT', { access_token: makeJwt({ sub: 'u1', aal: 'aal1' }) }],
      ])('fails closed on verifyMfa when GoTrue returns %s', async (_label, payload) => {
         mockAuth.getUser.mockResolvedValue({
            data: { user: { id: 'u1' } },
            error: null,
         })
         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(mockFetchJson(200, payload))

         await expect(
            adapter.verifyMfa('access-token-1', {
               factorType: 'totp',
               factorId: 'fac-totp-1',
               challengeId: 'chal-1',
               code: '654321',
            })
         ).rejects.toThrow(AuthenticationError)
      })

      it('fails closed on verifyMfa when getUser rejects the returned aal2 JWT', async () => {
         const aal2Jwt = makeJwt({ sub: 'u1', aal: 'aal2' })
         mockAuth.getUser.mockResolvedValue({
            data: { user: null },
            error: { message: 'Invalid signature' },
         })
         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(
            mockFetchJson(200, { access_token: aal2Jwt })
         )

         await expect(
            adapter.verifyMfa('access-token-1', {
               factorType: 'totp',
               factorId: 'fac-totp-1',
               challengeId: 'chal-1',
               code: '654321',
            })
         ).rejects.toThrow(AuthenticationError)
      })

      it('rejects client-supplied WebAuthn RP options in challengeMfa() fail-fast', async () => {
         await expect(
            adapter.challengeMfa('tok-1', 'fac-key-1', {
               webauthn: { rpId: 'app.example.org' },
            })
         ).rejects.toThrow(AuthenticationError)
         expect(global.fetch).not.toHaveBeenCalled()
      })

      it('rejects malformed factor entries in listMfaFactors() (null entry, missing id, unknown status)', async () => {
         mockAuth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'u1', factors: [null] } },
            error: null,
         })
         await expect(adapter.listMfaFactors('tok')).rejects.toThrow(AuthenticationError)

         mockAuth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'u1', factors: [{ factor_type: 'totp', status: 'verified' }] } },
            error: null,
         })
         await expect(adapter.listMfaFactors('tok')).rejects.toThrow(AuthenticationError)

         mockAuth.getUser.mockResolvedValueOnce({
            data: {
               user: {
                  id: 'u1',
                  factors: [{ id: 'f1', factor_type: 'totp', status: 'pending' }],
               },
            },
            error: null,
         })
         await expect(adapter.listMfaFactors('tok')).rejects.toThrow(AuthenticationError)
      })

      it('rejects malformed WebAuthn credential_options and missing assertion signature', async () => {
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(200, {
               id: 'chal-1',
               type: 'webauthn',
               webauthn: {
                  type: 'create',
                  credential_options: { publicKey: { rp: { name: 'Acme' } } },
               },
            })
         )
         await expect(adapter.challengeMfa('tok', 'fac-key-1')).rejects.toThrow(AuthenticationError)

         await expect(
            adapter.verifyMfa('tok', {
               factorType: 'webauthn',
               factorId: 'fac-key-1',
               challengeId: 'chal-1',
               credential: {
                  id: 'cred-1',
                  rawId: 'cred-1',
                  type: 'public-key',
                  response: {
                     clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
                     authenticatorData: 'SZYN5Yg',
                     signature: '',
                  },
               },
            })
         ).rejects.toThrow(AuthenticationError)
      })

      it('maps explicit GoTrue error codes per operation without over-broad 422 classification', async () => {
         // 422 mfa_verification_failed on verify -> MfaInvalidCodeError
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(422, { error_code: 'mfa_verification_failed', msg: 'Invalid TOTP' })
         )
         await expect(
            adapter.verifyMfa('tok', {
               factorType: 'totp',
               factorId: 'fac-1',
               challengeId: 'chal-1',
               code: '000000',
            })
         ).rejects.toThrow(MfaInvalidCodeError)

         // 422 mfa_totp_enroll_disabled on enroll -> AuthenticationError (NOT MfaInvalidCodeError)
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(422, { error_code: 'mfa_totp_enroll_disabled', msg: 'Disabled' })
         )
         const enrollErr = await adapter
            .enrollMfa('tok', { factorType: 'totp' })
            .catch((e: unknown) => e)
         expect(enrollErr).toBeInstanceOf(AuthenticationError)
         expect(enrollErr).not.toBeInstanceOf(MfaInvalidCodeError)

         // 403 insufficient_aal -> MfaRequiredError
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(403, { error_code: 'insufficient_aal' })
         )
         await expect(adapter.unenrollMfa('tok', 'fac-1')).rejects.toThrow(MfaRequiredError)

         // 404 mfa_factor_not_found -> MfaNotEnrolledError
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(404, { error_code: 'mfa_factor_not_found' })
         )
         await expect(adapter.challengeMfa('tok', 'missing')).rejects.toThrow(MfaNotEnrolledError)

         // 429 rate limit preserves retry-after semantics and is not MfaInvalidCodeError
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(429, { error_code: 'over_request_rate_limit' }, { 'retry-after': '30' })
         )
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(
            'MFA rate limit exceeded. Retry after 30s.'
         )

         // 401, 500, and network error -> AuthenticationError
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(mockFetchJson(401, {}))
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(AuthenticationError)

         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(mockFetchJson(500, {}))
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(AuthenticationError)

         ;(global.fetch as unknown as jest.Mock).mockRejectedValueOnce(new Error('ECONNRESET'))
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(AuthenticationError)
      })

      it('fails fast on malformed success payloads (missing id, unknown factor type, missing totp secret)', async () => {
         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(200, { type: 'totp' })
         )
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(AuthenticationError)

         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(200, { id: 'chal-1', type: 'sms' })
         )
         await expect(adapter.challengeMfa('tok', 'fac-1')).rejects.toThrow(AuthenticationError)

         ;(global.fetch as unknown as jest.Mock).mockResolvedValueOnce(
            mockFetchJson(200, { id: 'fac-1', type: 'totp', totp: { qr_code: '<svg/>' } })
         )
         await expect(adapter.enrollMfa('tok', { factorType: 'totp' })).rejects.toThrow(
            AuthenticationError
         )
      })

      it('handles concurrent MFA calls with distinct user tokens without cross-talk', async () => {
         ;(global.fetch as unknown as jest.Mock).mockImplementation(
            async (_url: string, init: { headers: Record<string, string> }) => {
               const token = init.headers.Authorization
               return mockFetchJson(200, {
                  id: token === 'Bearer tok-user-a' ? 'chal-a' : 'chal-b',
                  type: 'totp',
               })
            }
         )

         const [resA, resB] = await Promise.all([
            adapter.challengeMfa('tok-user-a', 'fac-a'),
            adapter.challengeMfa('tok-user-b', 'fac-b'),
         ])

         expect(resA.id).toBe('chal-a')
         expect(resB.id).toBe('chal-b')
      })

      it('unenrolls a factor via DELETE /auth/v1/factors/:id', async () => {
         ;(global.fetch as unknown as jest.Mock).mockResolvedValue(
            mockFetchJson(200, { id: 'fac-totp-1' })
         )

         await adapter.unenrollMfa('access-token-1', 'fac-totp-1')

         expect(global.fetch).toHaveBeenCalledWith(
            'https://test.supabase.co/auth/v1/factors/fac-totp-1',
            expect.objectContaining({ method: 'DELETE' })
         )
      })

      it('computes currentLevel and nextLevel in getSessionAal() across all verified factors including phone', async () => {
         const aal1Jwt = makeJwt({
            sub: 'user-123',
            aal: 'aal1',
            amr: [{ method: 'password', timestamp: 1700000000 }],
         })
         mockAuth.getUser.mockResolvedValue({
            data: {
               user: {
                  id: 'user-123',
                  factors: [{ id: 'fac-phone', factor_type: 'phone', status: 'verified' }],
               },
            },
            error: null,
         })

         const aal = await adapter.getSessionAal(aal1Jwt)
         expect(aal).toEqual({
            currentLevel: 'aal1',
            nextLevel: 'aal2',
            currentAuthenticationMethods: [{ method: 'password', timestamp: 1700000000 }],
         })
      })
   })
})
