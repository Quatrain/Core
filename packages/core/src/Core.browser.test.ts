/**
 * Guards browser compatibility: importing Core must not evaluate any Node.js-only module.
 * Each mock factory throws, so an eager `require()` at import time fails this suite.
 */
const mockLoaded: string[] = []

jest.mock('node-persist', () => {
   mockLoaded.push('node-persist')
   throw new Error('node-persist must not be loaded when importing Core')
})
jest.mock('which', () => {
   mockLoaded.push('which')
   throw new Error('which must not be loaded when importing Core')
})
jest.mock('node:child_process', () => {
   mockLoaded.push('node:child_process')
   throw new Error('node:child_process must not be loaded when importing Core')
})

describe('Core browser compatibility', () => {
   it('does not load Node.js-only modules at import time', () => {
      expect(() => require('./Core')).not.toThrow()
      expect(() => require('./index')).not.toThrow()
      expect(mockLoaded).toEqual([])
   })

   it('loads Node.js-only modules on first use', () => {
      const { Core } = require('./Core')
      expect(() => Core.storage).toThrow('node-persist must not be loaded')
      expect(() => Core.getSystemCommandPath('node')).toThrow(
         'which must not be loaded'
      )
      expect(mockLoaded).toEqual(['node-persist', 'which'])
   })
})
