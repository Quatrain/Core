import { BackendError } from '@quatrain/backend'
import { PoolClient } from 'pg'
import { PostgresAdapter, PostgresSessionInterface } from '../PostgresAdapter'

const connection = {
   host: process.env.POSTGRES_HOST || 'localhost',
   port: Number.parseInt(process.env.POSTGRES_PORT || '5432', 10),
   database: process.env.POSTGRES_DB || 'quatrain_test',
   user: process.env.POSTGRES_USER || 'postgres',
   password: process.env.POSTGRES_PASSWORD || 'password',
}

const adapter = new PostgresAdapter({
   config: { ...connection, max: 3 },
})

beforeAll(async () => {
   await adapter.rawQuery('DROP TABLE IF EXISTS acme_session_rollback')
   await adapter.rawQuery('CREATE TABLE acme_session_rollback (id SERIAL PRIMARY KEY, label TEXT NOT NULL)')
})

afterAll(async () => {
   await adapter.rawQuery('DROP TABLE IF EXISTS acme_session_rollback')
   await adapter.disconnect()
})

describe('PostgresAdapter.withSession', () => {
   test('runs all queries in one callback on the same backend connection', async () => {
      await adapter.withSession(async (session) => {
         const first = await session.query('SELECT pg_backend_pid() AS pid')
         const second = await session.query('SELECT pg_backend_pid() AS pid')
         expect(first.rows[0].pid).toBeDefined()
         expect(second.rows[0].pid).toBe(first.rows[0].pid)
      })
   })

   test('supports a transaction spanning several calls', async () => {
      const label = await adapter.withSession(async (session) => {
         await session.query('BEGIN')
         await session.query('CREATE TEMP TABLE widget_tx (label TEXT NOT NULL)')
         await session.query('INSERT INTO widget_tx (label) VALUES ($1)', ['widget-1'])
         await session.query('COMMIT')
         const res = await session.query('SELECT label FROM widget_tx')
         return res.rows[0].label
      })

      expect(label).toBe('widget-1')
   })

   test('holds an advisory lock across calls and releases it after the session ends', async () => {
      await adapter.withSession(async (session) => {
         const acquired = await session.query('SELECT pg_try_advisory_lock(42) AS locked')
         expect(acquired.rows[0].locked).toBe(true)

         const contended = await adapter.withSession(async (other) => {
            const res = await other.query('SELECT pg_try_advisory_lock(42) AS locked')
            return res.rows[0].locked
         })
         expect(contended).toBe(false)
      })

      const separate = new PostgresAdapter({
         config: { ...connection, max: 1 },
      })
      try {
         await separate.withSession(async (session) => {
            const reacquired = await session.query('SELECT pg_try_advisory_lock(42) AS locked')
            expect(reacquired.rows[0].locked).toBe(true)
            await session.query('SELECT pg_advisory_unlock(42)')
         })
      } finally {
         await separate.disconnect()
      }
   })

   test('applies session settings once and does not leak them into the pool', async () => {
      let owner: string | undefined = 'acme'
      const scoped = new PostgresAdapter({
         config: {
            ...connection,
            max: 1,
            sessionSettings: () => (owner ? { 'app.owner': owner } : undefined),
         },
      })

      try {
         await scoped.withSession(async (session) => {
            const first = await session.query(`SELECT current_setting('app.owner', true) AS v`)
            const second = await session.query(`SELECT current_setting('app.owner', true) AS v`)
            expect(first.rows[0].v).toBe('acme')
            expect(second.rows[0].v).toBe('acme')
         })

         owner = undefined
         const after = await scoped.rawQuery(`SELECT current_setting('app.owner', true) AS v`)
         expect(after.rows[0].v ?? '').toBe('')
      } finally {
         await scoped.disconnect()
      }
   })

   test('returns the callback return value', async () => {
      const value = await adapter.withSession(async (session) => {
         const res = await session.query('SELECT $1::text AS name', ['widget'])
         return { name: res.rows[0].name, count: 3 }
      })

      expect(value).toEqual({ name: 'widget', count: 3 })
   })

   test('rethrows the callback error and rolls back an open transaction', async () => {
      const failure = new Error('widget failure')

      await expect(
         adapter.withSession(async (session) => {
            await session.query('BEGIN')
            await session.query('INSERT INTO acme_session_rollback (label) VALUES ($1)', ['uncommitted'])
            throw failure
         })
      ).rejects.toBe(failure)

      const countRes = await adapter.rawQuery('SELECT COUNT(*)::int AS count FROM acme_session_rollback')
      expect(countRes.rows[0].count).toBe(0)
   })

   test('rejects session queries after the callback has finished', async () => {
      let leaked: PostgresSessionInterface | undefined

      await adapter.withSession(async (session) => {
         leaked = session
         await session.query('SELECT 1')
      })

      expect(leaked).toBeDefined()
      await expect(leaked!.query('SELECT 1')).rejects.toThrow(/session is closed/)
      await expect(leaked!.query('SELECT 1')).rejects.toBeInstanceOf(BackendError)
   })

   test('destroys the connection instead of returning it to the pool when cleanup fails', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const realConnect = (PostgresAdapter.prototype as unknown as ConnectableAdapter)._connect.bind(adapter)
      let releaseSpy: jest.SpyInstance | undefined

      const connectSpy = jest
         .spyOn(adapter as unknown as ConnectableAdapter, '_connect')
         .mockImplementation(async () => {
            const conn = await realConnect()
            const realQuery = conn.query.bind(conn) as (...args: unknown[]) => unknown
            let failedOnce = false
            jest.spyOn(conn, 'query').mockImplementation(((...args: unknown[]) => {
               if (!failedOnce && args[0] === 'DISCARD ALL') {
                  failedOnce = true
                  return Promise.reject(new Error('discard failed'))
               }
               return realQuery(...args)
            }) as typeof conn.query)
            releaseSpy = jest.spyOn(conn, 'release')
            return conn
         })

      try {
         await adapter.withSession(async (session) => {
            await session.query('SELECT 1')
         })

         expect(releaseSpy).toHaveBeenCalledWith(true)
      } finally {
         connectSpy.mockRestore()
      }
   })

   test('rejects mid-session queries when session settings change without running the statement', async () => {
      let owner = 'acme'
      const scoped = new PostgresAdapter({
         config: {
            ...connection,
            max: 1,
            sessionSettings: () => ({ 'app.owner': owner }),
         },
      })

      try {
         await scoped.withSession(async (session) => {
            const first = await session.query(`SELECT current_setting('app.owner', true) AS v`)
            expect(first.rows[0].v).toBe('acme')

            owner = 'globex'

            await expect(session.query('SELECT 1')).rejects.toThrow(/session settings changed/)
            await expect(
               session.query('INSERT INTO acme_session_rollback (label) VALUES ($1)', ['settings-changed'])
            ).rejects.toBeInstanceOf(BackendError)
         })

         const countRes = await adapter.rawQuery(
            'SELECT COUNT(*)::int AS count FROM acme_session_rollback WHERE label = $1',
            ['settings-changed']
         )
         expect(countRes.rows[0].count).toBe(0)
      } finally {
         await scoped.disconnect()
      }
   })

   test('rejects before acquiring a connection when a session setting name is invalid', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const invalid = new PostgresAdapter({
         config: {
            ...connection,
            max: 1,
            sessionSettings: () => ({ 'bad name': 'x' }),
         },
      })
      const connectSpy = jest.spyOn(invalid as unknown as ConnectableAdapter, '_connect')
      const callback = jest.fn()

      try {
         await expect(invalid.withSession(callback)).rejects.toBeInstanceOf(BackendError)
         expect(connectSpy).not.toHaveBeenCalled()
         expect(callback).not.toHaveBeenCalled()
      } finally {
         connectSpy.mockRestore()
         await invalid.disconnect()
      }
   })

   test('handles client errors between statements, marks the session broken, and destroys the connection once', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const realConnect = (PostgresAdapter.prototype as unknown as ConnectableAdapter)._connect.bind(adapter)
      let capturedClient: PoolClient | undefined
      let releaseSpy: jest.SpyInstance | undefined
      let onSpy: jest.SpyInstance | undefined

      const connectSpy = jest
         .spyOn(adapter as unknown as ConnectableAdapter, '_connect')
         .mockImplementation(async () => {
            const conn = await realConnect()
            capturedClient = conn
            onSpy = jest.spyOn(conn, 'on')
            releaseSpy = jest.spyOn(conn, 'release')
            return conn
         })

      let queryError: unknown
      let caught: unknown

      try {
         try {
            await adapter.withSession(async (session) => {
               await session.query('SELECT 1')
               capturedClient!.emit('error', new Error('connection lost'))
               try {
                  await session.query('SELECT 1')
               } catch (err) {
                  queryError = err
                  throw err
               }
            })
         } catch (err) {
            caught = err
         }

         expect(queryError).toBeInstanceOf(BackendError)
         expect((queryError as Error).message).toMatch(/session is broken/)
         expect(caught).toBe(queryError)
         expect(releaseSpy).toHaveBeenCalledTimes(1)
         expect(releaseSpy).toHaveBeenCalledWith(true)
         const sessionErrorListener = onSpy!.mock.calls.find(([event]) => event === 'error')?.[1]
         expect(sessionErrorListener).toBeDefined()
         expect(capturedClient!.listeners('error')).not.toContain(sessionErrorListener)
      } finally {
         connectSpy.mockRestore()
      }
   })

   test('does not let a throwing release mask the callback error', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const realConnect = (PostgresAdapter.prototype as unknown as ConnectableAdapter)._connect.bind(adapter)
      const callbackError = new Error('callback failed')

      const connectSpy = jest
         .spyOn(adapter as unknown as ConnectableAdapter, '_connect')
         .mockImplementation(async () => {
            const conn = await realConnect()
            const realRelease = conn.release.bind(conn)
            jest.spyOn(conn, 'release').mockImplementationOnce(() => {
               realRelease(true)
               throw new Error('release failed')
            })
            return conn
         })

      try {
         await expect(
            adapter.withSession(async () => {
               throw callbackError
            })
         ).rejects.toBe(callbackError)
      } finally {
         connectSpy.mockRestore()
      }
   })

   test('rolls back an open transaction when the callback resolves without committing', async () => {
      const result = await adapter.withSession(async (session) => {
         await session.query('BEGIN')
         await session.query('INSERT INTO acme_session_rollback (label) VALUES ($1)', ['open-tx'])
         return 'finished'
      })

      expect(result).toBe('finished')

      const countRes = await adapter.rawQuery(
         'SELECT COUNT(*)::int AS count FROM acme_session_rollback WHERE label = $1',
         ['open-tx']
      )
      expect(countRes.rows[0].count).toBe(0)
   })

   test('does not leak pool connections across mixed outcomes on a single-connection pool', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const single = new PostgresAdapter({
         config: { ...connection, max: 1 },
      })
      const realConnect = (PostgresAdapter.prototype as unknown as ConnectableAdapter)._connect.bind(single)
      let failDiscardNext = false

      const connectSpy = jest
         .spyOn(single as unknown as ConnectableAdapter, '_connect')
         .mockImplementation(async () => {
            const conn = await realConnect()
            if (failDiscardNext) {
               failDiscardNext = false
               const realQuery = conn.query.bind(conn) as (...args: unknown[]) => unknown
               let failedOnce = false
               jest.spyOn(conn, 'query').mockImplementation(((...args: unknown[]) => {
                  if (!failedOnce && args[0] === 'DISCARD ALL') {
                     failedOnce = true
                     return Promise.reject(new Error('discard failed'))
                  }
                  return realQuery(...args)
               }) as typeof conn.query)
            }
            return conn
         })

      try {
         // 1. Success
         await single.withSession(async (session) => {
            await session.query('SELECT 1')
         })

         // 2. Thrown callback
         await expect(
            single.withSession(async (session) => {
               await session.query('SELECT 1')
               throw new Error('callback error 1')
            })
         ).rejects.toThrow('callback error 1')

         // 3. Cleanup failure
         failDiscardNext = true
         await single.withSession(async (session) => {
            await session.query('SELECT 1')
         })

         // 4. Thrown callback with cleanup failure
         failDiscardNext = true
         await expect(
            single.withSession(async (session) => {
               await session.query('SELECT 1')
               throw new Error('callback error 2')
            })
         ).rejects.toThrow('callback error 2')

         // 5. Success
         await single.withSession(async (session) => {
            await session.query('SELECT 1')
         })

         const finalRes = await single.rawQuery('SELECT 1 AS ok')
         expect(finalRes.rows[0].ok).toBe(1)
      } finally {
         connectSpy.mockRestore()
         await single.disconnect()
      }
   }, 10000)

   test('destroys the connection on release when discard is true (success and error)', async () => {
      type ConnectableAdapter = { _connect: () => Promise<PoolClient> }
      const realConnect = (PostgresAdapter.prototype as unknown as ConnectableAdapter)._connect.bind(adapter)
      const releaseSpies: jest.SpyInstance[] = []

      const connectSpy = jest
         .spyOn(adapter as unknown as ConnectableAdapter, '_connect')
         .mockImplementation(async () => {
            const conn = await realConnect()
            releaseSpies.push(jest.spyOn(conn, 'release'))
            return conn
         })

      try {
         await adapter.withSession(
            async (session) => {
               await session.query('SELECT 1')
            },
            { discard: true }
         )
         expect(releaseSpies[0]).toHaveBeenCalledTimes(1)
         expect(releaseSpies[0]).toHaveBeenCalledWith(true)

         const failure = new Error('discard error')
         await expect(
            adapter.withSession(
               async (session) => {
                  await session.query('SELECT 1')
                  throw failure
               },
               { discard: true }
            )
         ).rejects.toBe(failure)
         expect(releaseSpies[1]).toHaveBeenCalledTimes(1)
         expect(releaseSpies[1]).toHaveBeenCalledWith(true)
      } finally {
         connectSpy.mockRestore()
      }
   })
})
