import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { databaseConnectionOptions, hasDatabaseConfiguration } from './connection.js';

if (!hasDatabaseConfiguration()) throw new Error('A PostgreSQL connection is required to run migrations');

const client = new pg.Client(databaseConnectionOptions());
try {
  await client.connect();
  // This session owns the lock for the entire migration, including the journal read.
  await client.query('SELECT pg_advisory_lock(721842197)');
  // The original schema uses uuidv7(), which is built in from PostgreSQL 18.
  // On PostgreSQL 17, preserve the same timestamp, version and variant layout.
  await client.query(`
    DO $compat$
    BEGIN
      IF current_setting('server_version_num')::integer < 180000
         AND to_regprocedure('public.uuidv7()') IS NULL THEN
        CREATE FUNCTION public.uuidv7() RETURNS uuid
        LANGUAGE sql VOLATILE
        SET search_path = pg_catalog
        AS $uuid$
          SELECT (
            lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
            || '7'
            || substr(replace(gen_random_uuid()::text, '-', ''), 14)
          )::uuid
        $uuid$;
      END IF;
    END
    $compat$;
  `);
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)),
  });
  console.log('Database migrations completed.');
} finally {
  await client.end();
}
