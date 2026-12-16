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

      await adapter.withSession(async (session) => {
         const reacquired = await session.query('SELECT pg_try_advisory_lock(42) AS locked')
         expect(reacquired.rows[0].locked).toBe(true)
         await session.query('SELECT pg_advisory_unlock(42)')
      })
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
})
