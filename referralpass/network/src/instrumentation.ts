export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installShutdownFlush } = await import("./lib/shutdown");
    installShutdownFlush();
  }
}
