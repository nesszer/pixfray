import { parseChannelKey } from "./platforms.ts";

export function normalizeChannel(value: unknown): string {
  return parseChannelKey(value)?.key || "";
}

// Adds each "name TYPE ..." column the table doesn't have yet.
export function addColumns(sql: SqlStorage, table: string, columns: string[]): void {
  const have = sql
    .exec<{ name: string }>(`PRAGMA table_info(${table})`)
    .toArray()
    .map((c) => c.name);
  for (const column of columns)
    if (!have.includes(column.slice(0, column.indexOf(" ")))) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
}
