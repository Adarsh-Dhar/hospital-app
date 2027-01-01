// Registers Northstar's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Actions call this site's own /api routes with the visitor's session cookie, so the
// assistant is bound by the same rules as the page. Operations return {ok: false,
// reason} when the site refuses and throw only on unexpected failures.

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
    actions.register(SiteActions.referralStateAction());
    actions.register(SiteActions.senderInfoAction());
    actions.register(SiteActions.requestTransferAction());
    actions.register(SiteActions.sendInfoAction());
    actions.register(SiteActions.reportEtaAction());
    actions.register(SiteActions.departAction());
    actions.register(SiteActions.listReceiversAction());
  }

  static referralStateAction() {
    return {
      name: "get_referral_state",
      description: "Read every transfer on this page with its status, missing details, receipt and warning, whether the audit trail is intact, and today's date. The visitor must be signed in. Changes nothing. Call it before answering about transfers and again in each turn that needs it: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const r = await api("/api/state");
        if (!r.ok) return r;
        return { ok: true, transfers: r.transfers, audit: r.audit, auditIntact: r.auditIntact, today: new Date().toISOString().slice(0, 10) };
      },
    };
  }

  static senderInfoAction() {
    return {
      name: "get_sender_info",
      description: "Read this hospital's public agent manifest: its name and the fields a transfer request needs. Changes nothing. Call it when the visitor asks what this hospital is or what a request requires.",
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

  static listReceiversAction() {
    return {
      name: "list_receivers",
      description: "List the receiving hospitals a request can be sent to, with each one's url and services. Changes nothing. Call it before request_transfer.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const r = await fetch("/api/receivers");
        if (!r.ok) return { ok: false, reason: "sign in required" };
        return { ok: true, receivers: await r.json() };
      },
    };
  }

  static requestTransferAction() {
    return {
      name: "request_transfer",
      description: "Send a new transfer request to the receiving hospital. First collect patientRef (must start with SIM-, synthetic patients only), the approving clinician, service, bed type, urgency, and consentRef and report if the visitor has them. The visitor must be signed in; the browser asks them to confirm. Returns the transfer id and status, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["patientRef", "approvedBy", "service", "bed", "urgency"],
        properties: {
          patientRef: { type: "string", minLength: 1, maxLength: 60, description: "Synthetic patient reference from the visitor, such as SIM-PAT-001." },
          approvedBy: { type: "string", minLength: 1, maxLength: 80, description: "The approving clinician's name, from the visitor." },
          receiver: { type: "string", description: "Receiving hospital url from website_list_receivers. Omit for the default partner." },
          service: { type: "string", description: "A service that the chosen receiver lists." },
          bed: { type: "string", enum: ["icu", "general"], description: "The bed type required." },
          urgency: { type: "string", enum: ["high", "routine"], description: "How urgent the transfer is." },
          consentRef: { type: "string", maxLength: 80, description: "Consent reference, if the visitor has one." },
          report: { type: "string", maxLength: 2000, description: "Report summary, if the visitor has one." },
        },
      },
      execute: args => api("/api/request", args),
    };
  }

  static sendInfoAction() {
    return {
      name: "send_transfer_info",
      description: "Send the missing consent reference and report summary for a transfer that is waiting for information. Call it only when the visitor asks, with the transfer id from website_get_referral_state. Returns the updated status, or ok false with the site's reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string", description: "Transfer id such as TR-1234ABCD, from website_get_referral_state." },
          consentRef: { type: "string", maxLength: 80, description: "Consent reference from the visitor." },
          report: { type: "string", maxLength: 2000, description: "Report summary from the visitor." },
        },
      },
      execute: args => api("/api/info", args),
    };
  }

  static reportEtaAction() {
    return {
      name: "report_eta",
      description: "Report a new estimated arrival time, in minutes, for a transfer that is en route. Call it only when the visitor asks, with the transfer id from website_get_referral_state. Returns the updated status and any warning, or ok false with the site's reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "etaMinutes"],
        properties: {
          id: { type: "string", description: "Transfer id such as TR-1234ABCD, from website_get_referral_state." },
          etaMinutes: { type: "integer", minimum: 1, maximum: 1440, description: "New estimated minutes until arrival, from the visitor." },
        },
      },
      execute: args => api("/api/eta", args),
    };
  }

  static departAction() {
    return {
      name: "depart_transfer",
      description: "Record that the patient has departed for an accepted transfer, with the estimated travel minutes. The visitor must be signed in; the browser asks them to confirm. Returns the updated status, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "etaMinutes"],
        properties: {
          id: { type: "string", description: "Transfer id such as TR-1234ABCD, from website_get_referral_state." },
          etaMinutes: { type: "integer", minimum: 1, maximum: 1440, description: "Estimated minutes until arrival, from the visitor." },
        },
      },
      execute: args => api("/api/depart", args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
