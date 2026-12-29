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
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)),
  });
  console.log('Database migrations completed.');
} finally {
  await client.end();
}
