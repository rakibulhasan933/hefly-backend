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

  const isVercel = process.env.VERCEL === '1';
  const defaultMax = isVercel ? 2 : 5;
  const maxPool = Math.min(
    Math.max(options?.maxPool ?? defaultMax, 1),
    isVercel ? 2 : 10,
  );
  const disablePrepare =
    isTransactionPoolerUrl(connectionUrl) ||
    isVercel ||
    process.env.DB_PREPARE === 'false';

  clientSingleton = postgres(connectionUrl, {
    max: maxPool,
    idle_timeout: 20,
    connect_timeout: 10,
    // Transaction pooler (port 6543) and serverless environments disable prepared statements
    prepare: !disablePrepare,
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
