// UDS client for the root helper. Speaks newline-delimited JSON, correlating
// responses to requests by id so a single connection can carry many commands
// (used by the Path-A closed loop and the long-lived MCP server).

import {
  helperSocketCandidates,
  type HelperRequest,
  type HelperResponse,
} from "./protocol.ts";

export class HelperUnavailableError extends Error {}

interface Waiter {
  resolve: (r: HelperResponse) => void;
  reject: (e: Error) => void;
}

// Minimal view of the Bun socket — only what we use.
interface SocketLike {
  write(data: string | Uint8Array): number;
  end(): void;
  flush?(): void;
}

export class HelperClient {
  private socket: SocketLike | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Waiter>();
  private closedReason: Error | null = null;

  static async connect(): Promise<HelperClient> {
    const c = new HelperClient();
    await c.open();
    return c;
  }

  private async open(): Promise<void> {
    const candidates = helperSocketCandidates();
    let lastErr: unknown = null;
    for (const path of candidates) {
      try {
        const sock = await Bun.connect({
          unix: path,
          socket: {
            data: (_s, chunk) => this.onData(chunk),
            close: () => this.onClose(new Error("helper connection closed")),
            error: (_s, e) => this.onClose(e instanceof Error ? e : new Error(String(e))),
          },
        });
        this.socket = sock as unknown as SocketLike;
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    const last = candidates[candidates.length - 1]!;
    throw new HelperUnavailableError(
      `cannot reach the vhidio helper (tried: ${candidates.join(", ")}).\n` +
        `  dev:     sudo vhidio-helper --foreground --socket ${last} --allow-uid $(id -u)\n` +
        `  install: sudo vhidio setup` +
        (lastErr ? `\n  (last error: ${(lastErr as Error).message ?? String(lastErr)})` : ""),
    );
  }

  private onData(chunk: Buffer | Uint8Array): void {
    this.buf += Buffer.from(chunk).toString("utf8");
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: HelperResponse;
      try {
        msg = JSON.parse(line) as HelperResponse;
      } catch {
        continue;
      }
      const id = typeof msg.id === "number" ? msg.id : -1;
      const waiter = this.pending.get(id);
      if (waiter) {
        this.pending.delete(id);
        waiter.resolve(msg);
      }
    }
  }

  private onClose(err: Error): void {
    this.closedReason = err;
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
    this.socket = null;
  }

  request(req: HelperRequest, timeoutMs = 15000): Promise<HelperResponse> {
    if (!this.socket) {
      return Promise.reject(this.closedReason ?? new Error("helper not connected"));
    }
    const id = this.nextId++;
    const line = JSON.stringify({ id, ...req }) + "\n";
    return new Promise<HelperResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`helper request timed out: ${req.cmd}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.socket!.write(line);
      this.socket!.flush?.();
    });
  }

  // Send a request and throw if the helper reports failure.
  async requestOk(req: HelperRequest, timeoutMs?: number): Promise<HelperResponse> {
    const res = await this.request(req, timeoutMs);
    if (!res.ok) throw new Error(res.error ?? `helper rejected ${req.cmd}`);
    return res;
  }

  close(): void {
    if (this.socket) {
      try {
        this.socket.end();
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
  }
}

// One-shot convenience: connect, run, always close.
export async function withHelper<T>(fn: (h: HelperClient) => Promise<T>): Promise<T> {
  const h = await HelperClient.connect();
  try {
    return await fn(h);
  } finally {
    h.close();
  }
}
