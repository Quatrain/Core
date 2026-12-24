import {
   isSqlScriptSession,
   type SqlScriptSessionInterface,
} from './types'

describe('isSqlScriptSession', () => {
   it('returns true for objects exposing a runScript method', () => {
      const minimal: SqlScriptSessionInterface = {
         async runScript(): Promise<void> {
            return undefined
         },
      }
      expect(isSqlScriptSession(minimal)).toBe(true)

      const withExtra = {
         async query(): Promise<void> {
            return undefined
         },
         async runScript(): Promise<void> {
            return undefined
         },
      }
      expect(isSqlScriptSession(withExtra)).toBe(true)
   })

   it('returns false for null, primitives, arrays, and objects without a runScript function', () => {
      expect(isSqlScriptSession(null)).toBe(false)
      expect(isSqlScriptSession(undefined)).toBe(false)
      expect(isSqlScriptSession('session')).toBe(false)
      expect(isSqlScriptSession(42)).toBe(false)
      expect(isSqlScriptSession(true)).toBe(false)
      expect(isSqlScriptSession([])).toBe(false)
      expect(isSqlScriptSession({})).toBe(false)
      expect(isSqlScriptSession({ runScript: 'SELECT 1' })).toBe(false)
      expect(isSqlScriptSession({ runScript: null })).toBe(false)
      expect(isSqlScriptSession({ runScript: 123 })).toBe(false)
   })
})
