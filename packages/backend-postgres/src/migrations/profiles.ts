/**
 * Supported PostgreSQL migration tracking profile names.
 */
export type PostgresTrackingProfileName = 'default' | 'supabase'

/**
 * Column definition used when creating or upgrading a migration tracking table.
 */
export interface PostgresTrackingColumnInterface {
   /** Column name. */
   readonly name: string
   /** PostgreSQL column type and constraint definition. */
   readonly definition: string
}

/**
 * Declarative specification for a PostgreSQL migration tracking profile.
 */
export interface PostgresTrackingProfileInterface {
   /** Profile identifier. */
   readonly name: PostgresTrackingProfileName
   /** Default tracking schema name. */
   readonly defaultSchema: string
   /** Default tracking table name. */
   readonly defaultTable: string
   /** Columns included in `CREATE TABLE IF NOT EXISTS`. */
   readonly createColumns: readonly PostgresTrackingColumnInterface[]
   /** Columns ensured via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. */
   readonly ensureColumns: readonly PostgresTrackingColumnInterface[]
   /** Whether tracking inserts also populate the `statements` column. */
   readonly storeStatements: boolean
   /** Optional SQL statement executed after each committed migration. */
   readonly postMigrationSql?: string
}

/**
 * Built-in PostgreSQL migration tracking profiles.
 */
export const POSTGRES_TRACKING_PROFILES: Readonly<
   Record<PostgresTrackingProfileName, PostgresTrackingProfileInterface>
> = {
   default: {
      name: 'default',
      defaultSchema: 'public',
      defaultTable: 'schema_migrations',
      createColumns: [
         { name: 'version', definition: 'text primary key' },
         { name: 'name', definition: 'text' },
         { name: 'kind', definition: 'text' },
         { name: 'checksum', definition: 'text' },
         { name: 'status', definition: "text not null default 'done'" },
         { name: 'applied_at', definition: 'timestamptz not null default now()' },
         { name: 'duration_ms', definition: 'integer' },
         { name: 'recovered', definition: 'text[]' },
      ],
      ensureColumns: [
         { name: 'name', definition: 'text' },
         { name: 'kind', definition: 'text' },
         { name: 'checksum', definition: 'text' },
         { name: 'status', definition: "text not null default 'done'" },
         { name: 'applied_at', definition: 'timestamptz not null default now()' },
         { name: 'duration_ms', definition: 'integer' },
         { name: 'recovered', definition: 'text[]' },
      ],
      storeStatements: false,
   },
   supabase: {
      name: 'supabase',
      defaultSchema: 'supabase_migrations',
      defaultTable: 'schema_migrations',
      createColumns: [
         { name: 'version', definition: 'text primary key' },
         { name: 'statements', definition: 'text[]' },
         { name: 'name', definition: 'text' },
      ],
      ensureColumns: [
         { name: 'kind', definition: 'text' },
         { name: 'checksum', definition: 'text' },
         { name: 'status', definition: "text not null default 'done'" },
         { name: 'applied_at', definition: 'timestamptz not null default now()' },
         { name: 'duration_ms', definition: 'integer' },
         { name: 'recovered', definition: 'text[]' },
      ],
      storeStatements: true,
      postMigrationSql: "NOTIFY pgrst, 'reload schema'",
   },
}

/**
 * Returns the declarative tracking profile for the given profile name.
 *
 * @param name - Tracking profile name (`'default'` or `'supabase'`).
 * @returns Matching tracking profile definition.
 */
export function getPostgresTrackingProfile(
   name: PostgresTrackingProfileName
): PostgresTrackingProfileInterface {
   return POSTGRES_TRACKING_PROFILES[name]
}
