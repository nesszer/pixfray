// Balances never go negative, even from a direct write (docs/CONTRACTS.md §6). The two triggers block that. A room
// missing either one (from before them, or stopped between the two CREATEs) gets the clamp, which also repairs rows
// written before the triggers existed. A room that has the balance_triggers mark (written after both triggers exist)
// reads one row on start and no profile rows.
const BALANCE_MARK = "balance_triggers";

export function ensureBalanceTriggers(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS room_marks (name TEXT PRIMARY KEY) WITHOUT ROWID");
  if (sql.exec("SELECT name FROM room_marks WHERE name = ?", BALANCE_MARK).toArray().length === 1) return;
  const triggers = sql
    .exec(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('profiles_money_nonneg_update', 'profiles_money_nonneg_insert')",
    )
    .toArray();
  if (triggers.length !== 2) {
    sql.exec(
      "UPDATE profiles SET dollars = MAX(dollars, 0), style_dollars = MAX(style_dollars, 0) WHERE dollars < 0 OR style_dollars < 0",
    );
    sql.exec(
      "CREATE TRIGGER IF NOT EXISTS profiles_money_nonneg_update BEFORE UPDATE OF dollars, style_dollars ON profiles WHEN NEW.dollars < 0 OR NEW.style_dollars < 0 BEGIN SELECT RAISE(ABORT, 'negative balance'); END;",
    );
    sql.exec(
      "CREATE TRIGGER IF NOT EXISTS profiles_money_nonneg_insert BEFORE INSERT ON profiles WHEN NEW.dollars < 0 OR NEW.style_dollars < 0 BEGIN SELECT RAISE(ABORT, 'negative balance'); END;",
    );
  }
  sql.exec("INSERT OR REPLACE INTO room_marks (name) VALUES (?)", BALANCE_MARK);
}
