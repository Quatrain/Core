import {
   AuthenticationError,
   MfaInvalidCodeError,
   MfaNotEnrolledError,
   MfaNotSupportedError,
   MfaRequiredError,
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
            factorId: 'factor-1',
            challengeId: 'chal-1',
            code: '123456',
         })
      ).rejects.toThrow(MfaNotSupportedError)
      await expect(adapter.unenrollMfa('tok', 'factor-1')).rejects.toThrow(
         MfaNotSupportedError
      )
      await expect(adapter.getSessionAal('tok')).rejects.toThrow(MfaNotSupportedError)
   })
})
