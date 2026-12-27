// A MediaPipe model file: downloaded to a cache path when missing, then checked against its size and SHA-256 before use.
// Used by the tap model (tap-model.ts) and the pose model (rig-score.ts). No DOM types, so unit tests can import it.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export async function cachedModel({
  url,
  bytes: size,
  sha256,
  file,
}: {
  url: string;
  bytes: number;
  sha256: string;
  file: string;
}) {
  if (!existsSync(file)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`model download: HTTP ${res.status}`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, new Uint8Array(await res.arrayBuffer()));
  }
  const bytes = readFileSync(file),
    sha = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== size || sha !== sha256)
    throw new Error(`${file}: ${bytes.length} bytes, sha256 ${sha}; delete it to download again`);
  return bytes;
}
