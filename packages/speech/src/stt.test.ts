import { SpeechToTextError, type SpeechToTextErrorCode } from './stt'

describe('SpeechToTextError', () => {
   it('stores the error code and defaults the message to the code', () => {
      const codes: SpeechToTextErrorCode[] = ['auth', 'quota', 'rate_limited', 'input', 'transport', 'closed', 'provider']
      for (const code of codes) {
         const error = new SpeechToTextError(code)
         expect(error).toBeInstanceOf(Error)
         expect(error).toBeInstanceOf(SpeechToTextError)
         expect(error.name).toBe('SpeechToTextError')
         expect(error.code).toBe(code)
         expect(error.message).toBe(code)
      }
   })

   it('accepts an explicit message', () => {
      const error = new SpeechToTextError('transport', 'Connection dropped')
      expect(error.code).toBe('transport')
      expect(error.message).toBe('Connection dropped')
   })
})
