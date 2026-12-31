import { engineError, isEngineError, MigrationError } from './MigrationError'
import { describeError, sanitizeMessage } from './sanitize'

describe('sanitizeMessage', () => {
   it('redacts passwords in URLs while preserving scheme, user, and host', () => {
      const input =
         'connect failed: postgres://app:s3cret@db.example.org:5432/acme'
      expect(sanitizeMessage(input)).toBe(
         'connect failed: postgres://app:***@db.example.org:5432/acme'
      )
   })

   it('redacts token-only credentials in URLs', () => {
      const input = 'request to https://tok_s3cret@api.example.org/widgets failed'
      expect(sanitizeMessage(input)).toBe(
         'request to https://***@api.example.org/widgets failed'
      )
   })

   it('redacts sensitive key=value and key: value pairs case-insensitively', () => {
      const input = [
         'password=s3cret',
         'PWD: my_pwd',
         'Passwd="quoted secret"',
         "secret='single secret'",
         'token=tok123',
         'apikey: key456',
         'API_KEY=key789',
         'host=db.example.org',
      ].join(' ')

      const output = sanitizeMessage(input)

      expect(output).not.toContain('s3cret')
      expect(output).not.toContain('my_pwd')
      expect(output).not.toContain('quoted secret')
      expect(output).not.toContain('single secret')
      expect(output).not.toContain('tok123')
      expect(output).not.toContain('key456')
      expect(output).not.toContain('key789')
      expect(output).toContain('password=***')
      expect(output).toContain('PWD: ***')
      expect(output).toContain('token=***')
      expect(output).toContain('apikey: ***')
      expect(output).toContain('API_KEY=***')
      expect(output).toContain('host=db.example.org')
   })

   it('redacts both URL credentials and key=value secrets in the same message', () => {
      const input =
         'connect failed: postgres://app:s3cret@db.example.org:5432/acme password=s3cret'
      const output = sanitizeMessage(input)

      expect(output).toBe(
         'connect failed: postgres://app:***@db.example.org:5432/acme password=***'
      )
      expect(output).not.toContain('s3cret')
   })

   it('redacts Authorization Bearer/Basic headers and bare tokens case-insensitively', () => {
      expect(sanitizeMessage('Authorization: Bearer tok123')).toBe(
         'Authorization: Bearer ***'
      )
      expect(sanitizeMessage('authorization: bearer tok123')).toBe(
         'authorization: bearer ***'
      )
      expect(sanitizeMessage('Authorization: Basic dXNlcjpwYXNz==')).toBe(
         'Authorization: Basic ***'
      )
      expect(sanitizeMessage('authorization: basic dXNlcjpwYXNz==')).toBe(
         'authorization: basic ***'
      )
      expect(sanitizeMessage('Bearer tok123')).toBe('Bearer ***')
      expect(sanitizeMessage('Basic dXNlcjpwYXNz==')).toBe('Basic ***')
      expect(
         sanitizeMessage('Authorization: Bearer tok123 password=abc,def')
      ).toBe('Authorization: Bearer *** password=***')
   })

   it('redacts unquoted secret values including commas up to whitespace, semicolon, ampersand, or EOL', () => {
      expect(sanitizeMessage('password=abc,def')).toBe('password=***')
      expect(sanitizeMessage('password=abc,def; host=db.example.org')).toBe(
         'password=***; host=db.example.org'
      )
      expect(sanitizeMessage('password=abc,def&user=app')).toBe(
         'password=***&user=app'
      )
      expect(sanitizeMessage('password=abc,def\nnext=ok')).toBe(
         'password=***\nnext=ok'
      )
      expect(
         sanitizeMessage('token="quoted,secret;with&chars" host=db.example.org')
      ).toBe('token=*** host=db.example.org')
      expect(
         sanitizeMessage("secret='single,quoted;val&1' host=db.example.org")
      ).toBe('secret=*** host=db.example.org')
   })

   it('leaves ordinary messages without secrets unchanged', () => {
      const input = 'migration 20261216000001 applied to acme at https://example.org/status'
      expect(sanitizeMessage(input)).toBe(input)
   })
})

describe('describeError', () => {
   it('returns only class name and valid driver code without the raw message', () => {
      const err = Object.assign(
         new Error('password=abc,def Authorization: Bearer tok123'),
         { code: '28P01' }
      )
      const result = describeError(err)

      expect(result).toBe('Error (28P01)')
      expect(result).not.toContain('abc')
      expect(result).not.toContain('def')
      expect(result).not.toContain('tok123')
   })

   it('uses a custom error class name when valid and supports Node error codes', () => {
      class DatabaseError extends Error {
         public readonly code: string
         constructor(message: string, code: string) {
            super(message)
            this.code = code
         }
      }

      const err = new DatabaseError(
         'postgres://app:s3cret@db.example.org/acme\nline2',
         'ECONNREFUSED'
      )
      const result = describeError(err)

      expect(result).toBe('DatabaseError (ECONNREFUSED)')
      expect(result).not.toContain('s3cret')
      expect(result).not.toContain('line2')
   })

   it('falls back to Error when error.name is invalid and drops invalid codes', () => {
      const err = Object.assign(new Error('secret'), {
         name: 'bad name with spaces!',
         code: 'password=abc',
      })
      expect(describeError(err)).toBe('Error')
   })

   it('returns non-error value for non-Error values', () => {
      expect(describeError('password=abc,def')).toBe('non-error value')
      expect(describeError({ code: '28P01', message: 's3cret' })).toBe(
         'non-error value'
      )
      expect(describeError(null)).toBe('non-error value')
      expect(describeError(undefined)).toBe('non-error value')
   })

   it('keeps the sanitized message only for engine-created MigrationError', () => {
      const err = engineError(
         'M008',
         'Lock failed for postgres://app:s3cret@db.example.org/acme'
      )
      expect(isEngineError(err)).toBe(true)
      const result = describeError(err)

      expect(result).toContain(
         '[MIG] Lock failed for postgres://app:***@db.example.org/acme'
      )
      expect(result).not.toContain('s3cret')
   })

   it('redacts externally constructed MigrationError to class name and code', () => {
      const err = new MigrationError(
         'M012',
         'Authorization: Bearer tok123 password=abc,def'
      )
      expect(isEngineError(err)).toBe(false)
      expect(isEngineError(new Error('plain'))).toBe(false)
      expect(isEngineError(null)).toBe(false)

      const result = describeError(err)

      expect(result).toBe('MigrationError (M012)')
      expect(result).not.toContain('tok123')
      expect(result).not.toContain('abc')
      expect(result).not.toContain('def')
   })

   it('never throws on hostile errors, proxies, or objects with throwing toString', () => {
      const throwingGettersError = new Error('sensitive message')
      Object.defineProperty(throwingGettersError, 'name', {
         get() {
            throw new Error('name getter failed')
         },
      })
      Object.defineProperty(throwingGettersError, 'code', {
         get() {
            throw new Error('code getter failed')
         },
      })

      const throwTrap = (): never => {
         throw new Error('proxy trap failed')
      }
      const throwingProxy = new Proxy(
         {},
         {
            get: throwTrap,
            set: throwTrap,
            has: throwTrap,
            deleteProperty: throwTrap,
            ownKeys: throwTrap,
            getOwnPropertyDescriptor: throwTrap,
            defineProperty: throwTrap,
            getPrototypeOf: throwTrap,
            setPrototypeOf: throwTrap,
            isExtensible: throwTrap,
            preventExtensions: throwTrap,
            apply: throwTrap,
            construct: throwTrap,
         }
      )

      const throwingToStringObject = {
         toString(): string {
            throw new Error('toString failed')
         },
      }
      const throwingToStringError = Object.assign(new Error('secret'), {
         toString(): string {
            throw new Error('toString failed')
         },
      })

      expect(describeError(throwingGettersError)).toBe('unprintable error')
      expect(describeError(throwingProxy)).toBe('unprintable error')
      expect(describeError(throwingToStringObject)).toBe('non-error value')
      expect(describeError(throwingToStringError)).toBe('Error')
   })

   it('appends statement index when error carries a positive integer statementIndex', () => {
      class DatabaseError extends Error {
         public readonly code: string
         constructor(message: string, code: string) {
            super(message)
            this.code = code
         }
      }

      const coded = Object.assign(
         new DatabaseError('syntax error near secret=xyz', '42601'),
         { statementIndex: 3 }
      )
      expect(describeError(coded)).toBe('DatabaseError (42601) at statement 3')

      const uncoded = Object.assign(new Error('secret=xyz'), {
         statementIndex: 2,
      })
      expect(describeError(uncoded)).toBe('Error at statement 2')
   })

   it('ignores non-positive, non-integer, or non-numeric statementIndex values', () => {
      const zero = Object.assign(new Error('msg'), {
         code: '42601',
         statementIndex: 0,
      })
      const negative = Object.assign(new Error('msg'), {
         code: '42601',
         statementIndex: -2,
      })
      const floatVal = Object.assign(new Error('msg'), {
         code: '42601',
         statementIndex: 1.5,
      })
      const nanVal = Object.assign(new Error('msg'), {
         code: '42601',
         statementIndex: Number.NaN,
      })
      const stringVal = Object.assign(new Error('msg'), {
         code: '42601',
         statementIndex: '3',
      })

      expect(describeError(zero)).toBe('Error (42601)')
      expect(describeError(negative)).toBe('Error (42601)')
      expect(describeError(floatVal)).toBe('Error (42601)')
      expect(describeError(nanVal)).toBe('Error (42601)')
      expect(describeError(stringVal)).toBe('Error (42601)')
      expect(describeError({ statementIndex: 1 })).toBe('non-error value')
   })
})
