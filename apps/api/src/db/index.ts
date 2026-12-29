import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { databaseConnectionOptions } from './connection.js';

export const db = drizzle(new pg.Pool(databaseConnectionOptions()));
