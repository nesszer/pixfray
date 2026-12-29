// Loose stand-ins for the Workers globals that the server modules named by the shared test helper
// (tests/fakes.ts) mention, for the tsconfig.node-dom.json program only: that program has DOM and Node types
// but no Workers types, so following those modules there fails their type check, and adding the full Workers
// types breaks the Node Buffer and DOM code in the same program. Nothing here runs; the shapes only need to let
// the named modules type-check.

declare global {
  // any: a stand-in that accepts and returns anything is the point; nothing in this program calls these.
  type Loose = any; // any: see above

  // any: stand-ins are intentionally unconstrained, see the note above.
  type Fetcher = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type DurableObjectNamespace = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type D1Database = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type Ai = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type KVNamespace = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type AnalyticsEngineDataset = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type WorkerVersionMetadata = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type RateLimit = Loose;
  // any: stand-ins are intentionally unconstrained, see the note above.
  type Workflow<T = Loose> = Loose;
  interface SqlStorageCursor<T> {
    toArray(): T[];
    rowsWritten: number;
    [Symbol.iterator](): Iterator<T>;
  }

  interface SqlStorage {
    exec<T>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
  }

  interface DurableObjectState<T = unknown> {
    storage: {
      sql: SqlStorage;
      getAlarm(): Promise<number | null>;
      setAlarm(time: number): Promise<void>;
      deleteAlarm(): Promise<void>;
      transactionSync<R>(fn: () => R): R;
    };
    // any: stand-ins are intentionally unconstrained, see the note above.
    id: any; // any: stand-ins are intentionally unconstrained, see the note above.
    blockConcurrencyWhile: <R>(fn: () => Promise<R>) => Promise<R>;
    // any: stand-ins are intentionally unconstrained, see the note above.
    acceptWebSocket: (ws: any, tags?: string[]) => void; // any: stand-ins are intentionally unconstrained, see the note above.
    // any: stand-ins are intentionally unconstrained, see the note above.
    getWebSockets: (tag?: string) => any[]; // any: stand-ins are intentionally unconstrained, see the note above.
    // any: stand-ins are intentionally unconstrained, see the note above.
    getTags: (ws: any) => string[]; // any: stand-ins are intentionally unconstrained, see the note above.
  }

  interface ExecutionContext {
    // any: stand-ins are intentionally unconstrained, see the note above.
    waitUntil: (promise: any) => void; // any: stand-ins are intentionally unconstrained, see the note above.
    passThroughOnException: () => void;
    props: unknown;
  }

  interface Response {
    // any: stand-ins are intentionally unconstrained, see the note above.
    webSocket: any; // any: stand-ins are intentionally unconstrained, see the note above.
    // any: an unparameterised json() keeps lib.dom's old meaning in this program; see the note above.
    json<T = any>(): Promise<T>; // any: see above
  }

  interface Request {
    // any: an unparameterised json() keeps lib.dom's old meaning in this program; see the note above.
    json<T = any>(): Promise<T>; // any: see above
  }

  // The server code clears a timer that may still be null; lib.dom's clearTimeout takes no null.
  function clearTimeout(timer: unknown): void;
}

export {};
