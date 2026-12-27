// The MediaPipe model load that src/tap-worker.ts and src/pose-worker.ts share. Each worker is its own bundle, so this
// module imports nothing.
export type Delegate = "GPU" | "CPU";
export type Fileset = { wasmLoaderPath: string; wasmBinaryPath: string };
export type ModelOptions = { modelAssetPath: string; delegate: Delegate };

// The model, checked by size and SHA-256 so a changed file at Google's URL is refused. A failed download clears the
// cache, so a later call tries it again.
export function checkedModel(url: string, size: number, sha256: string) {
  let bytes: Promise<Uint8Array<ArrayBuffer>> | null = null;
  const download = async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error("model download: HTTP " + res.status);
    const data = new Uint8Array(await res.arrayBuffer()),
      hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    if (data.length !== size || hex !== sha256) throw new Error("model file changed");
    return data;
  };
  return () => {
    bytes ??= download();
    return bytes.catch((error: unknown) => {
      bytes = null; // a later call tries the download again
      throw error;
    });
  };
}

// One start of a task: the model goes in as a blob: URL of the checked bytes.
async function start<T>(
  fileset: Fileset,
  bytes: Uint8Array<ArrayBuffer>,
  delegate: Delegate,
  create: (fileset: Fileset, options: ModelOptions) => Promise<T>,
): Promise<T> {
  // The runtime clears self.ModuleFactory after each start, and a second import of the loader is cached and doesn't
  // set it again, so the CPU retry after a failed GPU start sets it from the loader's default export.
  const scopeFactory = self as unknown as { ModuleFactory?: unknown }; // the loader's global, read by the runtime
  if (!scopeFactory.ModuleFactory) {
    const loader: { default: unknown } = await import(/* @vite-ignore */ fileset.wasmLoaderPath);
    scopeFactory.ModuleFactory = loader.default;
  }
  // 0.10.35 reads a URL into its file system, while its modelAssetBuffer path starts a graph with an empty model file.
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    return await create(fileset, { modelAssetPath: url, delegate });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// On WebGL, or on the CPU when `cpu` is set or the WebGL start throws.
export async function openTask<T>(
  fileset: Fileset,
  bytes: Uint8Array<ArrayBuffer>,
  cpu: boolean,
  create: (fileset: Fileset, options: ModelOptions) => Promise<T>,
): Promise<{ task: T; delegate: Delegate }> {
  if (!cpu)
    try {
      return { task: await start(fileset, bytes, "GPU", create), delegate: "GPU" };
    } catch {
      // falls through to the CPU
    }
  return { task: await start(fileset, bytes, "CPU", create), delegate: "CPU" };
}
