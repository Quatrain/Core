import {
   getPostgresTrackingProfile,
   POSTGRES_TRACKING_PROFILES,
} from './profiles'

describe('Postgres tracking profiles', () => {
   it('defines the default profile targeting public.schema_migrations', () => {
      const profile = getPostgresTrackingProfile('default')
      expect(profile).toBe(POSTGRES_TRACKING_PROFILES.default)
      expect(profile.name).toBe('default')
      expect(profile.defaultSchema).toBe('public')
      expect(profile.defaultTable).toBe('schema_migrations')
      expect(profile.storeStatements).toBe(false)
      expect(profile.postMigrationSql).toBeUndefined()
      expect(profile.createColumns.map((c) => c.name)).toEqual([
         'version',
         'name',
         'kind',
         'checksum',
         'status',
         'applied_at',
         'duration_ms',
         'recovered',
      ])
      expect(profile.ensureColumns.map((c) => c.name)).toEqual([
         'name',
         'kind',
         'checksum',
         'status',
         'applied_at',
         'duration_ms',
         'recovered',
      ])
   })

   it('defines the supabase profile targeting supabase_migrations.schema_migrations with reload hook', () => {
      const profile = getPostgresTrackingProfile('supabase')
      expect(profile).toBe(POSTGRES_TRACKING_PROFILES.supabase)
      expect(profile.name).toBe('supabase')
      expect(profile.defaultSchema).toBe('supabase_migrations')
      expect(profile.defaultTable).toBe('schema_migrations')
      expect(profile.storeStatements).toBe(true)
      expect(profile.postMigrationSql).toBe("NOTIFY pgrst, 'reload schema'")
      expect(profile.createColumns.map((c) => c.name)).toEqual([
         'version',
         'statements',
         'name',
      ])
      expect(profile.ensureColumns.map((c) => c.name)).toEqual([
         'kind',
         'checksum',
         'status',
         'applied_at',
         'duration_ms',
         'recovered',
      ])
   })
})
