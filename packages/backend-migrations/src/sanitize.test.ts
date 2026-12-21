import { MigrationError } from './MigrationError'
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

   it('keeps the sanitized message for MigrationError', () => {
      const err = new MigrationError(
         'M008',
         'Lock failed for postgres://app:s3cret@db.example.org/acme'
      )
      const result = describeError(err)

      expect(result).toContain('[MIG] Lock failed for postgres://app:***@db.example.org/acme')
      expect(result).not.toContain('s3cret')
   })
})
