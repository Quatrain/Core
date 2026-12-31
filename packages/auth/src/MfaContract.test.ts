import {
   AuthenticationError,
   MfaInvalidCodeError,
   MfaNotEnrolledError,
   MfaNotSupportedError,
   MfaRequiredError,
} from './index'
import type {
   MfaVerificationResultInterface,
   MfaVerifyParamsInterface,
} from './index'
import { MockAuthAdapter } from './MockAuthAdapter'

describe('@quatrain/auth MFA contract', () => {
   it('exposes typed MFA errors inheriting AuthenticationError with stable error codes', () => {
      const required = new MfaRequiredError()
      const invalid = new MfaInvalidCodeError()
      const notEnrolled = new MfaNotEnrolledError()
      const notSupported = new MfaNotSupportedError()

      expect(required).toBeInstanceOf(AuthenticationError)
      expect(required.code).toBe('MFA_REQUIRED')

      expect(invalid).toBeInstanceOf(AuthenticationError)
      expect(invalid.code).toBe('MFA_INVALID_CODE')

      expect(notEnrolled).toBeInstanceOf(AuthenticationError)
      expect(notEnrolled.code).toBe('MFA_NOT_ENROLLED')

      expect(notSupported).toBeInstanceOf(AuthenticationError)
      expect(notSupported.code).toBe('MFA_NOT_SUPPORTED')
   })

   it('defaults AbstractAuthAdapter MFA methods to unsupported without breaking existing adapters', async () => {
      const adapter = new MockAuthAdapter()

      expect(adapter.supportsMfa()).toBe(false)
      await expect(adapter.listMfaFactors('tok')).rejects.toThrow(MfaNotSupportedError)
      await expect(
         adapter.enrollMfa('tok', { factorType: 'totp' })
      ).rejects.toThrow(MfaNotSupportedError)
      await expect(adapter.challengeMfa('tok', 'factor-1')).rejects.toThrow(
         MfaNotSupportedError
      )
      await expect(
         adapter.verifyMfa('tok', {
            factorType: 'totp',
            factorId: 'factor-1',
            challengeId: 'chal-1',
            code: '123456',
         })
      ).rejects.toThrow(MfaNotSupportedError)
      await expect(adapter.unenrollMfa('tok', 'factor-1')).rejects.toThrow(
         MfaNotSupportedError
      )
      await expect(adapter.getSessionAal('tok')).rejects.toThrow(MfaNotSupportedError)
      await expect(adapter.generateRecoveryCodes('tok')).rejects.toThrow(
         MfaNotSupportedError
      )
      await expect(adapter.verifyRecoveryCode('tok', 'ABCD-1234')).rejects.toThrow(
         MfaNotSupportedError
      )
   })

   it('enforces discriminated union typing on MfaVerifyParamsInterface and aal2 on verification result', () => {
      const validTotp: MfaVerifyParamsInterface = {
         factorType: 'totp',
         factorId: 'fac-1',
         challengeId: 'chal-1',
         code: '123456',
      }
      const validWebAuthn: MfaVerifyParamsInterface = {
         factorType: 'webauthn',
         factorId: 'fac-2',
         challengeId: 'chal-2',
         credential: {
            id: 'cred-1',
            rawId: 'cred-1',
            type: 'public-key',
            response: {
               clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
               authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M',
               signature: 'MEUCIQDX',
            },
         },
      }

      // @ts-expect-error TOTP verify must require code
      const missingCode: MfaVerifyParamsInterface = {
         factorType: 'totp',
         factorId: 'fac-1',
         challengeId: 'chal-1',
      }

      const mixedTotpAndWebAuthn: MfaVerifyParamsInterface = {
         factorType: 'totp',
         factorId: 'fac-1',
         challengeId: 'chal-1',
         code: '123456',
         // @ts-expect-error TOTP verify must not accept WebAuthn credential
         credential: validWebAuthn.credential,
      }

      const invalidWebAuthn: MfaVerifyParamsInterface = {
         factorType: 'webauthn',
         factorId: 'fac-2',
         challengeId: 'chal-2',
         // @ts-expect-error WebAuthn verify must require credential and reject code
         code: '123456',
      }

      const invalidAal1Result: MfaVerificationResultInterface = {
         accessToken: 'tok',
         // @ts-expect-error MfaVerificationResultInterface must require aal: 'aal2'
         aal: 'aal1',
      }

      expect(validTotp.factorType).toBe('totp')
      expect(validWebAuthn.factorType).toBe('webauthn')
      expect(missingCode).toBeDefined()
      expect(mixedTotpAndWebAuthn).toBeDefined()
      expect(invalidWebAuthn).toBeDefined()
      expect(invalidAal1Result).toBeDefined()
   })
})
