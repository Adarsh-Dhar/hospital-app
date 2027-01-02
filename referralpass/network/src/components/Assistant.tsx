"use client";

import { useEffect, useRef } from "react";

// Mounts the per-hospital agentic-web assistant: loads
// /h/[orgId]/assistant/site.js (generated per org) which wires the chat UI,
// BYOK settings and this hospital's actions into the slots below. The shared
// runtime lives at /assistant-runtime/.
export default function Assistant({ orgId }: { orgId: string }) {
  const started = useRef("");

  useEffect(() => {
    if (started.current === orgId) return;
    started.current = orgId;
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "/assistant-runtime/assistant.css";
    document.head.appendChild(css);
    const s = document.createElement("script");
    s.type = "module";
    s.src = `/h/${orgId}/assistant/site.js`;
    document.body.appendChild(s);
  }, [orgId]);

  return (
    <section className="card mt-6 p-4" aria-label="AI assistant">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">AI assistant</h2>
      <p id="assistant-status" className="mb-3 text-sm text-slate-500">
        The assistant runs in your browser with your own model key and never sees patient records.
      </p>
      <div id="agent-app" className="rounded-lg border border-slate-200 p-3" />
    </section>
  );
}
