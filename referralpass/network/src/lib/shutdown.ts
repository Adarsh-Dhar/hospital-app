// Graceful-shutdown flush for the agent-state write queue. This is a
// secondary safeguard only: request paths already await agent.flush() before
// acknowledging state changes, so a kill -9 loses at most writes that were
// never acknowledged. On SIGTERM/SIGINT we drain the queue (bounded wait)
// and then exit — a listener that never exits would swallow the signal.
import { dbEnabled } from "./db";
import { flushAgentState } from "./transferdb";

const g = globalThis as { __rpShutdownFlush?: boolean };

export function installShutdownFlush(): void {
  if (g.__rpShutdownFlush || !dbEnabled()) return;
  g.__rpShutdownFlush = true;
  const shutdown = () => {
    const bail = setTimeout(() => process.exit(0), 5000);
    bail.unref();
    flushAgentState()
      .catch(e => console.error("[shutdown] agent-state flush failed:", (e as Error).message))
      .finally(() => {
        clearTimeout(bail);
        process.exit(0);
      });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
