/**
 * Loggers created through Core.addLogger() must honour the LOGLEVEL environment variable,
 * including for classes extending Core and for the shared `loglevel` output.
 */
describe('Core log level from environment', () => {
   const originalLogLevel = process.env.LOGLEVEL

   afterEach(() => {
      if (originalLogLevel === undefined) {
         delete process.env.LOGLEVEL
      } else {
         process.env.LOGLEVEL = originalLogLevel
      }
   })

   const loadIsolated = () => {
      let modules: { core: any; log: any; loglevel: any } = {} as any
      jest.isolateModules(() => {
         modules = {
            core: require('./Core'),
            log: require('@quatrain/log'),
            loglevel: require('loglevel'),
         }
      })
      return modules
   }

   it('uses LOGLEVEL for Core and for loggers of subclasses', () => {
      process.env.LOGLEVEL = 'INFO'
      const { core, log, loglevel } = loadIsolated()

      class Example extends core.Core {
         static readonly logger = this.addLogger('Example')
      }

      expect(core.Core.logLevel).toBe(log.LogLevel.INFO)
      expect((Example.logger as any)._logLevel).toBe(log.LogLevel.INFO)
      expect(loglevel.getLevel()).toBe(log.LogLevel.INFO)
   })

   it('falls back to DEBUG when LOGLEVEL is not set', () => {
      delete process.env.LOGLEVEL
      const { core, log } = loadIsolated()

      expect(core.Core.logLevel).toBe(log.LogLevel.DEBUG)
   })
})
