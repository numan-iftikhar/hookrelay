import type { PoolConfig } from 'pg';

export function hasDatabaseConfiguration(): boolean {
  return Boolean(process.env.DATABASE_URL || process.env.DB_HOST);
}

export function databaseConnectionOptions(): PoolConfig {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL };
  }

  const port = Number(process.env.DB_PORT ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DB_PORT must be a valid TCP port');
  }

  return {
    host: process.env.DB_HOST,
    port,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl: process.env.DB_TLS === 'true' ? { rejectUnauthorized: true } : undefined,
  };
}
