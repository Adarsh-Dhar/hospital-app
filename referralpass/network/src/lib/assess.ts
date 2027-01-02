// Feasibility: the one function that decides what the agent may promise.
// The governing rule — only what is configured, currently confirmed and not
// already held counts as available. Anything unknown is unconfirmed; a
// clinician still makes the decision.
import {
  codeResolver,
  heldBedIds,
  holds,
  knownCodes,
  onCall,
  resourceStates,
  shifts,
  teams,
} from "./v2db";
import { bedsUnder, covers, descendants, nodePath, pathOf, servicesAt } from "./structure";
import { published, storeFor } from "./structure-store";
import type {
  Bed,
  Hours,
  Offering,
  Resource,
  Structure,
} from "./structure-types";

const STALE = Number(process.env.BED_STALE_MS || 4 * 3600e3);

export interface AssessRequest {
  service: string;
  bed: string; // bed category code
  requires?: string[];
}

export interface Reason {
  check: string;
  ok: boolean;
  detail: string;
  // hard failures make the request not_possible; soft ones only unconfirmed.
  hard?: boolean;
}

export interface AssessOption {
  nodeId: string;
  bedId: string;
  bedCode: string;
  path: string[];
  resourceIds: string[];
}

export interface Assessment {
  verdict: "feasible" | "unconfirmed" | "not_possible";
  reasons: Reason[];
  options: AssessOption[];
}

const fresh = (updatedAt: number | undefined) =>
  !!updatedAt && Date.now() - updatedAt <= STALE;

function openAt(hours: Hours | undefined, at: number): boolean {
  if (!hours || hours === "always") return true;
  const d = new Date(at);
  const mins = d.getHours() * 60 + d.getMinutes();
  if (hours.close > hours.open) {
    return hours.days.includes(d.getDay()) && mins >= hours.open && mins < hours.close;
  }
  // Overnight window (close earlier than open): the evening side belongs to
  // the listed day, the early-morning side to the day before it.
  if (mins >= hours.open) return hours.days.includes(d.getDay());
  if (mins < hours.close) return hours.days.includes(new Date(at - 864e5).getDay());
  return false;
}

const resourceMode = (r: Resource) =>
  r.mode ?? (["theatre", "imaging", "laboratory"].includes(r.kind) ? "session" : "quantity");

// The offering that governs a service at a node: the nearest one on the path
// (self first) whose resolved service matches. Legacy serviceCodes nodes have
// no offering and are always-on with no extra requirements.
function offeringFor(s: Structure, nodeId: string, service: string, resolve: (c: string) => string): Offering | undefined {
  const path = nodePath(s, nodeId); // root -> self
  for (let i = path.length - 1; i >= 0; i--) {
    const o = (s.offerings ?? []).find(x => x.nodeId === path[i].id && resolve(x.service) === service);
    if (o) return o;
  }
  return undefined;
}

interface Candidate {
  bed: Bed;
  nodeId: string;
  path: string[];
  offering?: Offering;
}

export async function assess(
  orgId: string,
  req: AssessRequest,
  at = Date.now(),
  opts: { excludeTransferId?: string; structuralOnly?: boolean } = {},
): Promise<Assessment> {
  const reasons: Reason[] = [];
  const options: AssessOption[] = [];
  const push = (check: string, ok: boolean, detail: string, hard = false) =>
    reasons.push({ check, ok, detail, hard });

  const store = storeFor(orgId);
  const s = await published(store);
  if (!s) {
    push("structure", false, "no published structure", true);
    return { verdict: "not_possible", reasons, options };
  }

  const [resolve, known, heldAll, allHoldsAll, rstates, teamList, callList, shiftList, data] = await Promise.all([
    codeResolver(orgId),
    knownCodes(orgId),
    heldBedIds(orgId, opts.excludeTransferId),
    holds(orgId),
    resourceStates(orgId),
    teams(orgId),
    onCall(orgId),
    shifts(orgId),
    store.load(),
  ]);
  const stateByResource = new Map(rstates.map(r => [r.resourceId, r]));
  const held = heldAll;
  // Units of each resource already committed to live transfers.
  const resourceHeld = new Map<string, number>();
  for (const h of allHoldsAll) {
    if (h.kind === "resource" && h.transferId !== opts.excludeTransferId) {
      resourceHeld.set(h.refId, (resourceHeld.get(h.refId) ?? 0) + (h.qty ?? 1));
    }
  }

  const service = String(req.service ?? "");
  const bedCategory = String(req.bed ?? "");
  const requires = [...new Set((req.requires ?? []).map(String).filter(Boolean))];

  // Fail closed on codes nobody recognises: they can never be satisfied, and
  // a local capability can never satisfy a partner's requirement.
  const unknownCaps = requires.filter(c => !known.capabilities.has(c));
  if (unknownCaps.length) {
    push("capabilities", false, `unrecognised required capabilities: ${unknownCaps.join(", ")}`, true);
    return { verdict: "not_possible", reasons, options };
  }
  const localReq = requires.filter(c => c.startsWith("local:"));
  if (localReq.length) {
    push("capabilities", false, `local capabilities cannot be required by a partner: ${localReq.join(", ")}`, true);
    return { verdict: "not_possible", reasons, options };
  }

  const activePath = (nodeId: string) => {
    const p = nodePath(s, nodeId);
    return p.length > 0 && p.every(n => n.active);
  };

  // ---- Checks 1+2: an active unit offers the service; a free bed of the
  // requested category carries every required capability. -------------------
  let serviceSeen = false;
  const candidates: Candidate[] = [];
  for (const bed of s.beds) {
    if (!bed.active || !activePath(bed.nodeId)) continue;
    const type = s.bedTypes.find(t => t.id === bed.bedTypeId);
    // Local bed categories match under their core parent.
    if (!type || resolve(type.category) !== resolve(bedCategory)) continue;
    if (!servicesAt(s, bed.nodeId).map(resolve).includes(service)) continue;
    serviceSeen = true;
    const caps = new Set(bed.capabilities ?? []);
    if (requires.some(c => !caps.has(c))) continue;
    candidates.push({
      bed,
      nodeId: bed.nodeId,
      path: pathOf(s, bed.nodeId),
      offering: offeringFor(s, bed.nodeId, service, resolve),
    });
  }

  if (!serviceSeen) {
    push("service", false, `no active unit offers ${service} with bed category ${bedCategory}`, true);
    return { verdict: "not_possible", reasons, options };
  }
  if (!candidates.length) {
    push("capabilities", false, `no ${bedCategory} bed has the required capabilities`, true);
    return { verdict: "not_possible", reasons, options };
  }

  // Structural-only mode answers "could this hospital ever serve the
  // request" — used by accepts() so a full ward still reaches the clinician
  // instead of being rejected outright.
  if (opts.structuralOnly) {
    for (const c of candidates) {
      options.push({ nodeId: c.nodeId, bedId: c.bed.id, bedCode: c.bed.code, path: c.path, resourceIds: [] });
    }
    return { verdict: "feasible", reasons, options };
  }

  // ---- Checks 3-6 per candidate ------------------------------------------
  let anyStale = false;
  const failures = { hours: 0, resources: 0, team: 0, bed: 0 };

  const resourceUsable = (r: Resource): { ok: boolean; stale: boolean } => {
    const st = stateByResource.get(r.id);
    const heldQty = resourceHeld.get(r.id) ?? 0;
    if (resourceMode(r) === "quantity") {
      const cap = (r.quantity ?? r.capacity ?? 1) - heldQty;
      const usable = (st?.usable ?? 0) - heldQty;
      return { ok: cap > 0 && usable > 0 && fresh(st?.updatedAt), stale: !fresh(st?.updatedAt) };
    }
    // occupancy/session resources commit as a single unit.
    return {
      ok: !heldQty && ["open", "available", "usable"].includes(st?.status ?? "") && fresh(st?.updatedAt),
      stale: !fresh(st?.updatedAt),
    };
  };

  const neededResources = (c: Candidate): { ok: boolean; ids: string[]; stale: boolean; missing: string[] } => {
    const needed = c.offering?.needsResources ?? [];
    if (!needed.length) return { ok: true, ids: [], stale: false, missing: [] };
    const scopeRoot = c.offering?.nodeId ?? c.nodeId;
    const scope = new Set([scopeRoot, ...descendants(s, scopeRoot)]);
    const ids: string[] = [];
    const missing: string[] = [];
    let stale = false;
    for (const typeCode of needed) {
      const want = resolve(typeCode);
      const rs = (s.resources ?? []).filter(r =>
        r.active && scope.has(r.nodeId) && activePath(r.nodeId) && resolve(r.type ?? r.kind) === want,
      );
      const usable = rs.filter(r => resourceUsable(r).ok);
      stale ||= rs.some(r => resourceUsable(r).stale);
      if (!usable.length) {
        missing.push(rs.length ? `${typeCode} (not usable)` : typeCode);
        continue;
      }
      // One patient commits one unit of each required resource — holding
      // every matching resource would overstate the reservation.
      ids.push(usable[0].id);
    }
    return { ok: !missing.length, ids: [...new Set(ids)], stale, missing };
  };

  const onCallOk = (c: Candidate): boolean => {
    const specialty = c.offering?.needsTeam;
    if (!specialty) return true;
    // A team with no unit list is hospital-wide and covers every unit.
    const team = teamList.find(t =>
      t.specialty === specialty && (t.nodeIds.length === 0 || t.nodeIds.some(nid => covers(s, nid, c.offering!.nodeId))),
    );
    return !!team && callList.some(o =>
      o.teamId === team.id && o.fromAt <= at && at < o.toAt && team.members.includes(o.member),
    );
  };

  for (const c of candidates) {
    const st = data.bedStatus[c.bed.id];
    if (!fresh(st?.updatedAt) || st?.status === "unknown") { anyStale = true; failures.bed++; continue; }
    if (st.status !== "available" || held.has(c.bed.id)) { failures.bed++; continue; }
    if (c.offering && !openAt(c.offering.hours, at)) { failures.hours++; continue; }
    const res = neededResources(c);
    if (res.stale) anyStale = true;
    if (!res.ok) { failures.resources++; continue; }
    if (!onCallOk(c)) { failures.team++; continue; }

    options.push({
      nodeId: c.nodeId,
      bedId: c.bed.id,
      bedCode: c.bed.code,
      path: c.path,
      resourceIds: res.ids,
    });
  }

  if (!options.length) {
    const why = [
      failures.hours && `${failures.hours} closed by hours`,
      failures.resources && `${failures.resources} missing usable resources`,
      failures.team && `${failures.team} without specialist on call`,
      failures.bed && `${failures.bed} beds not free/confirmed`,
    ].filter(Boolean).join("; ");
    push("capacity", false, `no free bed satisfies the request${why ? ` (${why})` : ""}`, true);
    return { verdict: anyStale ? "unconfirmed" : "not_possible", reasons, options };
  }

  // ---- Check 4: specialty coverage, reported once --------------------------
  const specialties = [...new Set(
    candidates.map(c => c.offering?.needsTeam).filter((x): x is string => !!x),
  )];
  for (const specialty of specialties) {
    const covered = teamList.some(t => t.specialty === specialty) &&
      callList.some(o => o.fromAt <= at && at < o.toAt &&
        teamList.some(t => t.id === o.teamId && t.specialty === specialty && t.members.includes(o.member)));
    push("on_call", covered, covered ? `${specialty} on call` : `no ${specialty} specialist on call`, !covered);
  }

  // ---- Check 5: nurse staffing — no nurses blocks; an insufficient ratio
  // only makes the assessment unconfirmed. Occupied and held beds count
  // against the ratio alongside this patient. ------------------------------
  const hour = new Date(at).getHours();
  const shiftName = hour >= 7 && hour < 19 ? "day" : "night";
  for (const nodeId of new Set(options.map(o => o.nodeId))) {
    const shift = shiftList.find(x => x.nodeId === nodeId && x.shift === shiftName);
    if (!shift) {
      push("staffing", true, `no ${shiftName} staffing data — unverified`, false);
      continue;
    }
    push("staffing", shift.nurses > 0, `${shift.nurses} nurses on ${shiftName} shift (max ratio ${shift.maxRatio}:1)`, shift.nurses <= 0);
    const committed = bedsUnder(s, nodeId)
      .filter(b => held.has(b.id) || data.bedStatus[b.id]?.status === "occupied").length;
    const needed = committed + 1;
    const capacity = shift.nurses * shift.maxRatio;
    push(
      "staffing",
      needed <= capacity,
      `${committed} occupied/held + this patient = ${needed} vs ${shift.nurses} nurses × ${shift.maxRatio}:1`,
      false,
    );
  }

  // ---- Check 6: freshness — only the resources this request actually
  // needs; an unrelated stale resource must not poison the assessment. -----
  if (anyStale) push("freshness", false, "some live status is stale or unconfirmed", false);
  const neededResourceIds = new Set(options.flatMap(o => o.resourceIds));
  if ([...neededResourceIds].some(id => {
    const st = stateByResource.get(id);
    return st && !fresh(st.updatedAt);
  })) push("freshness", false, "a required resource state is stale", false);

  const hardFail = reasons.some(r => r.hard && !r.ok);
  const softFail = reasons.some(r => !r.ok);
  const verdict = hardFail ? "not_possible" : softFail ? "unconfirmed" : "feasible";
  return { verdict, reasons, options };
}
