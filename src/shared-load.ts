// One load at a time: callers that arrive while a start is still running wait on the same promise, and a failed
// start clears it so a later caller can retry. A CPU retry waits for a running start, then starts again on the CPU.
export function sharedLoader<S>(
  start: (cpu: boolean) => Promise<S>,
  delegate: (value: S) => "GPU" | "CPU",
): (cpu?: boolean) => Promise<S> {
  let loading: Promise<S> | null = null;
  const load = async (cpu = false): Promise<S> => {
    if (loading) {
      const value = await loading;
      return !cpu || delegate(value) === "CPU" ? value : load(true);
    }
    const p = start(cpu);
    loading = p;
    try {
      return await p;
    } finally {
      if (loading === p) loading = null;
    }
  };
  return load;
}
