import { sanitizeMessage } from './sanitize'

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
