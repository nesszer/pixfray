// Who still has to sign the contributor agreement (CLA.md) before a commit may merge. Pure; scripts/ci-all-box.ts asks
// GitHub who wrote the commits.

// The agreement is with PixFray's owner, so a copy of PixFray on another repository doesn't ask for it.
export const CLA_REPO = "nesszer/pixfray";
const OWNERS = ["finesssee"];
const NO_ACCOUNT = "a commit author without a GitHub account";

// The usernames in docs/CLA_SIGNATURES.md, lowercase: one "| @name | YYYY-MM-DD | 1.0 |" line each.
export function signers(table: string): Set<string> {
  const lines = table.matchAll(/^\|\s*@([a-z\d-]+)\s*\|\s*\d{4}-\d{2}-\d{2}\s*\|\s*1\.0\s*\|\s*$/gim);
  return new Set([...lines].map((m) => (m[1] ?? "").toLowerCase()));
}

// Everyone in people who is neither the owner nor in the table, once each. null is an author GitHub can't match to an account.
export function unsigned(people: (string | null)[], table: string): string[] {
  const signed = signers(table);
  const missing = people.filter(
    (p) => p === null || !(OWNERS.includes(p.toLowerCase()) || signed.has(p.toLowerCase())),
  );
  return [...new Set(missing.map((p) => (p === null ? NO_ACCOUNT : "@" + p)))];
}
