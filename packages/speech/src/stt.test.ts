import { SpeechToTextError, type SpeechToTextErrorCode } from './stt'

describe('SpeechToTextError', () => {
   it('stores the error code, defaults message to code, and defaults terminal to false', () => {
      const codes: SpeechToTextErrorCode[] = [
         'auth',
         'quota',
         'rate_limited',
         'backpressure',
         'input',
         'transport',
         'closed',
         'provider',
      ]
      for (const code of codes) {
         const error = new SpeechToTextError(code)
         expect(error).toBeInstanceOf(Error)
         expect(error).toBeInstanceOf(SpeechToTextError)
         expect(error.name).toBe('SpeechToTextError')
         expect(error.code).toBe(code)
         expect(error.message).toBe(code)
         expect(error.terminal).toBe(false)
      }
   })

   it('accepts an explicit message and terminal option', () => {
      const nonTerminal = new SpeechToTextError('backpressure', 'Audio buffer full', { terminal: false })
      expect(nonTerminal.code).toBe('backpressure')
      expect(nonTerminal.message).toBe('Audio buffer full')
      expect(nonTerminal.terminal).toBe(false)

      const terminal = new SpeechToTextError('transport', 'Connection dropped', { terminal: true })
      expect(terminal.code).toBe('transport')
      expect(terminal.message).toBe('Connection dropped')
      expect(terminal.terminal).toBe(true)
   })
})
