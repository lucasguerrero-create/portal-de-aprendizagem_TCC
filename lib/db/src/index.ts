import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { sql, type SQL } from "drizzle-orm";
import { portalPostgresConnectionString } from "./runtime-postgres-config";

const { Pool } = pg;
export const databaseBackend = "postgres";

if (process.env.PORTAL_DB_BACKEND !== "postgres")
  throw new Error("Este build exige PORTAL_DB_BACKEND=postgres explicitamente; nenhum banco foi aberto.");

export const pool = new Pool({
  connectionString: portalPostgresConnectionString(process.env),
});
export const db = drizzle(pool, { schema });

export * from "./schema";

/** Locks live until the transaction commits/rolls back, on both dialects. */
export async function lockPortalTransaction(
  tx: { execute(query: SQL): PromiseLike<unknown> },
  resource: "bootstrap" | "password-reset-limits",
) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(728194200, ${resource === "bootstrap" ? 1 : 2})`);
}
