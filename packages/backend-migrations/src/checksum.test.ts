import { createHash } from 'node:crypto'
import { migrationChecksum } from './checksum'

describe('migrationChecksum', () => {
   it('produces the same checksum for CRLF and LF content', () => {
      const lf = 'acme\nwidget\nexample.org\n'
      const crlf = 'acme\r\nwidget\r\nexample.org\r\n'

      const lfSum = migrationChecksum(lf)
      const crlfSum = migrationChecksum(crlf)
      const bytesSum = migrationChecksum(new TextEncoder().encode(crlf))

      expect(crlfSum).toBe(lfSum)
      expect(bytesSum).toBe(lfSum)
   })

   it('matches node:crypto sha256 of the LF-normalized content as 64 lowercase hex chars', () => {
      const content = 'create_widgets\r\nacme\r\n'
      const expected = createHash('sha256')
         .update('create_widgets\nacme\n', 'utf8')
         .digest('hex')

      const actual = migrationChecksum(content)

      expect(actual).toBe(expected)
      expect(actual).toMatch(/^[0-9a-f]{64}$/)
   })
})
