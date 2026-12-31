// Registers Meridian's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Actions call this site's own /api routes with the visitor's session cookie, so the
// assistant is bound by the same rules as the page — including the rule that only a
// signed-in clinician can decide. Operations return {ok: false, reason} when the
// site refuses and throw only on unexpected failures.

async function api(path, body) {
  const r = await fetch(path, body === undefined
    ? {}
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, reason: j.error || `request failed (${r.status})` };
  return { ok: true, ...j };
}

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.receiverStateAction());
    actions.register(SiteActions.receiverInfoAction());
    actions.register(SiteActions.setCapacityAction());
    actions.register(SiteActions.decideAction());
  }

  static receiverStateAction() {
    return {
      name: "get_receiver_state",
      description: "Read every incoming transfer with its status, missing details, warnings and receipts, the verified bed capacity, and whether the audit trail is intact. The visitor must be signed in. Changes nothing. Call it before answering about transfers or beds and again in each turn that needs it: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const r = await api("/api/state");
        if (!r.ok) return r;
        return { ok: true, transfers: r.transfers, capacity: r.capacity, audit: r.audit, auditIntact: r.auditIntact };
      },
    };
  }

  static receiverInfoAction() {
    return {
      name: "get_receiver_info",
      description: "Read this hospital's public service directory: the name, the services it accepts, the bed types and the details a transfer request must include. Changes nothing. Call it when the visitor asks what this hospital offers or what a request needs.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const r = await fetch("/.well-known/agent.json");
        if (!r.ok) return { ok: false, reason: "manifest unavailable" };
        const { publicKey, ...info } = await r.json();
        return { ok: true, ...info };
      },
    };
  }

  static setCapacityAction() {
    return {
      name: "set_capacity",
      description: "Record how many beds of a type are free right now, after the receiving team has checked. The visitor must be signed in. Call it only when the visitor asks, with the bed type and a whole number of free beds. Returns ok true, or ok false with the site's reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["bed", "free"],
        properties: {
          bed: { type: "string", enum: ["icu", "general"], description: "The bed type that was checked." },
          free: { type: "integer", minimum: 0, maximum: 100, description: "How many of that bed type are free, from the visitor." },
        },
      },
      execute: args => api("/api/capacity", args),
    };
  }

  static decideAction() {
    return {
      name: "decide_transfer",
      description: "Record a clinician's decision on an incoming transfer: accept, reject, ask for more information, revoke an acceptance, record arrival, or hand over. The visitor must be signed in as clinician or admin. First read website_get_receiver_state for the transfer's status and missing details. The browser asks the visitor to confirm. Accept also needs specialistConfirmed true and verified capacity. Returns the updated status, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "action", "clinician"],
        properties: {
          id: { type: "string", description: "Transfer id such as TR-1234ABCD, from website_get_receiver_state." },
          action: { type: "string", enum: ["accept", "reject", "ask", "revoke", "arrive", "handover"], description: "The decision to record." },
          clinician: { type: "string", minLength: 1, maxLength: 80, description: "The clinician's name, from the visitor." },
          reason: { type: "string", maxLength: 500, description: "Reason or question, required for reject, revoke and ask." },
          specialistConfirmed: { type: "boolean", description: "True only when the visitor confirms the right specialist has seen the case. Needed for accept." },
        },
      },
      execute: args => api("/api/decide", args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
