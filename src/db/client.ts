import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { relations } from './relations.js';
import * as schema from './schema/index.js';

export type Database = PostgresJsDatabase<typeof relations> & {
  $client: Sql;
};

let clientSingleton: Sql | null = null;
let dbSingleton: Database | null = null;

function isTransactionPoolerUrl(connectionUrl: string): boolean {
  try {
    const parsed = new URL(connectionUrl);
    return parsed.port === '6543';
  } catch {
    return connectionUrl.includes(':6543');
  }
}

export function getDbClient(options?: {
  url?: string;
  maxPool?: number;
}): { db: Database; sqlClient: Sql } {
  if (dbSingleton && clientSingleton) {
    return { db: dbSingleton, sqlClient: clientSingleton };
  }

  const connectionUrl = options?.url ?? process.env.DATABASE_URL;
  if (!connectionUrl) {
    throw new Error('DATABASE_URL is required to initialize the Drizzle client.');
  }

  const maxPool = Math.min(Math.max(options?.maxPool ?? 5, 1), 10);
  const useTransactionPooler = isTransactionPoolerUrl(connectionUrl);

  clientSingleton = postgres(connectionUrl, {
    max: maxPool,
    idle_timeout: 20,
    connect_timeout: 10,
    // Transaction pooler (port 6543) does not support prepared statements
    prepare: !useTransactionPooler,
  });

  dbSingleton = drizzle({
    client: clientSingleton,
    relations,
  });

  return { db: dbSingleton, sqlClient: clientSingleton };
}

export async function closeDbClient(): Promise<void> {
  if (clientSingleton) {
    const active = clientSingleton;
    clientSingleton = null;
    dbSingleton = null;
    await active.end({ timeout: 5 });
  }
}

export { schema, relations };
