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
    // The agentic-web spec: public agent files allow cross-site reads; the
    // sandbox worker is locked down; agentic files are never cached. Every
    // hospital's assistant bundle lives under /h/<orgId>/assistant/ and the
    // shared runtime under /assistant-runtime/.
    const agentic = [CORS, NO_STORE];
    return [
      { source: "/assistant-runtime/:path*", headers: agentic },
      { source: "/assistant-runtime/runtime/sandbox-worker.js", headers: [AGENTIC_CSP] },
      { source: "/h/:orgId/assistant/:path*", headers: agentic },
    ];
  },
};

export default nextConfig;
