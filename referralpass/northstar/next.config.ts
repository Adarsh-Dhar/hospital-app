import type { NextConfig } from "next";

const CORS = { key: "Access-Control-Allow-Origin", value: "*" };
const NO_STORE = { key: "Cache-Control", value: "no-store" };
const AGENTIC_CSP = {
  key: "Content-Security-Policy",
  value: "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'",
};

const nextConfig: NextConfig = {
  transpilePackages: ["@referralpass/protocol"],
  async headers() {
    // The agentic-web spec: public agent files allow cross-site reads; the sandbox
    // worker is locked down; agentic files are never cached.
    const agentic = [CORS, NO_STORE];
    return [
      { source: "/agent-manifest.json", headers: agentic },
      { source: "/links.json", headers: agentic },
      { source: "/agent-mcp.json", headers: agentic },
      { source: "/northstar_network.network.json", headers: agentic },
      { source: "/.well-known/:path*", headers: agentic },
      { source: "/runtime/:path*", headers: agentic },
      { source: "/bridge/:path*", headers: agentic },
      { source: "/runtime/sandbox-worker.js", headers: [AGENTIC_CSP] },
    ];
  },
};

export default nextConfig;
