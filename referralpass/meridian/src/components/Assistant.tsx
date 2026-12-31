"use client";

import { useEffect, useRef } from "react";

// Mounts the agentic-web assistant: loads /site.js (ES module) which wires the
// chat UI, BYOK settings and site actions into the slots below.
export default function Assistant() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "/assistant.css";
    document.head.appendChild(css);
    const s = document.createElement("script");
    s.type = "module";
    s.src = "/site.js";
    document.body.appendChild(s);
  }, []);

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
