// Feasibility: the one function that decides what the agent may promise.
// The governing rule — only what is configured, currently confirmed and not
// already held counts as available. Anything unknown is unconfirmed; a
// clinician still makes the decision.
import {
  assets,
  codeResolver,
  heldBedIds,
  holds,
  knownCodes,
  onCall,
  resourceStates,
  shifts,
  staffCredentials,
  teams,
} from "./v2db";
import { bedsUnder, covers, descendants, nodePath, pathOf, servicesAt } from "./structure";
import { published, storeFor } from "./structure-store";
import { getOrg } from "./store";
import type {
  Bed,
  EquipmentAsset,
  Hours,
  Offering,
  Resource,
  Shift,
  Structure,
} from "./structure-types";

const STALE = Number(process.env.BED_STALE_MS || 4 * 3600e3);

export interface AssessRequest {
  service: string;
  bed: string; // bed category code
  requires?: string[];
  // Optional reserved window for session-mode resources (e.g. a theatre
  // slot). Holds outside this window do not conflict with it.
  window?: { startAt: number; endAt: number };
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

// Wall-clock parts (weekday, minutes-of-day, hour) in the hospital's own
// time zone. Falls back to server-local time when no zone is configured or
// the zone is invalid.
function zonedParts(at: number, tz?: string): { day: number; minutes: number; hour: number } {
  const fallback = () => {
    const d = new Date(at);
    return { day: d.getDay(), minutes: d.getHours() * 60 + d.getMinutes(), hour: d.getHours() };
  };
  if (!tz) return fallback();
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(at));
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
    const days: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const day = days[get("weekday")];
    if (day === undefined) return fallback();
    const hour = Number(get("hour")) % 24;
    return { day, minutes: hour * 60 + Number(get("minute")), hour };
  } catch {
    return fallback();
  }
}

function openAt(hours: Hours | undefined, at: number, tz?: string): boolean {
  if (!hours || hours === "always") return true;
  const { day, minutes } = zonedParts(at, tz);
  if (hours.close > hours.open) {
    return hours.days.includes(day) && minutes >= hours.open && minutes < hours.close;
  }
  // Overnight window (close earlier than open): the evening side belongs to
  // the listed day, the early-morning side to the day before it.
  if (minutes >= hours.open) return hours.days.includes(day);
  if (minutes < hours.close) return hours.days.includes((day + 6) % 7);
  return false;
}

// A resource is inside its operating hours for the whole requested window:
// both endpoints must be open (an instant inside a closed gap fails).
function hoursCover(hours: Hours | undefined, at: number, window: { startAt: number; endAt: number } | undefined, tz?: string): boolean {
  if (!hours || hours === "always") return true;
  if (window) {
    return openAt(hours, window.startAt, tz) && openAt(hours, window.endAt - 1, tz);
  }
  return openAt(hours, at, tz);
}

const resourceMode = (r: Resource) =>
  r.mode ?? (["theatre", "imaging", "laboratory"].includes(r.kind) ? "session" : "quantity");

// The protected span of a booking: configured buffers widen the requested
// window — preparation before the start, cleaning + turnover after the end.
// Only session-mode resources carry buffers.
function bufferedWindow(r: Resource, w: { startAt: number; endAt: number } | undefined, at: number) {
  if (!w) return { startAt: at, endAt: at };
  if (resourceMode(r) !== "session") return w;
  return {
    startAt: w.startAt - (r.prepBufferMin ?? 0) * 60e3,
    endAt: w.endAt + ((r.cleanBufferMin ?? 0) + (r.turnoverBufferMin ?? 0)) * 60e3,
  };
}

// A resource is closed on the configured weekdays — checked at both ends of
// the protected span so a booking cannot straddle into a closed day.
function closedOn(r: Resource, w: { startAt: number; endAt: number }, tz?: string): boolean {
  if (!r.closedDays?.length) return false;
  return [w.startAt, w.endAt - 1].some(t => r.closedDays!.includes(zonedParts(t, tz).day));
}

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

  const window = req.window && Number.isFinite(req.window.startAt) && Number.isFinite(req.window.endAt) && req.window.endAt > req.window.startAt
    ? req.window
    : undefined;

  const [resolve, known, heldAll, allHoldsAll, rstates, teamList, callList, shiftList, creds, assetList, data, org] = await Promise.all([
    codeResolver(orgId),
    knownCodes(orgId),
    heldBedIds(orgId, opts.excludeTransferId),
    holds(orgId),
    resourceStates(orgId),
    teams(orgId),
    onCall(orgId),
    shifts(orgId),
    staffCredentials(orgId),
    assets(orgId),
    store.load(),
    getOrg(orgId),
  ]);
  const tz = org.timezone;
  const stateByResource = new Map(rstates.map(r => [r.resourceId, r]));
  const held = heldAll;
  // Active holds per resource. Windowed session holds only conflict with a
  // request whose window overlaps theirs; windowless holds block everything.
  const holdsByResource = new Map<string, typeof allHoldsAll>();
  for (const h of allHoldsAll) {
    if (h.kind === "resource" && h.transferId !== opts.excludeTransferId) {
      const list = holdsByResource.get(h.refId) ?? [];
      list.push(h);
      holdsByResource.set(h.refId, list);
    }
  }
  const heldQtyFor = (refId: string): number =>
    (holdsByResource.get(refId) ?? [])
      .filter(h =>
        !window || h.startAt == null || h.endAt == null ||
        (h.startAt < window.endAt && h.endAt > window.startAt),
      )
      .reduce((n, h) => n + (h.qty ?? 1), 0);

  // ---- Equipment assets ---------------------------------------------------
  // An asset counts only while it is available and outside any maintenance
  // window. Assets linked to a resource act as that resource's individual
  // units; unlinked assets can satisfy a requirement directly by equipment
  // type or capability.
  const assetUsable = (a: EquipmentAsset): boolean =>
    a.status === "available" && !(a.maintenanceUntil != null && a.maintenanceUntil > at);
  const assetMatches = (a: EquipmentAsset, want: string): boolean =>
    resolve(a.equipment) === want || (a.capabilities ?? []).some(c => resolve(c) === want);
  const assetsByResource = new Map<string, EquipmentAsset[]>();
  for (const a of assetList) {
    if (!a.resourceId) continue;
    const list = assetsByResource.get(a.resourceId) ?? [];
    list.push(a);
    assetsByResource.set(a.resourceId, list);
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
    const heldQty = heldQtyFor(r.id);
    // Operating hours and closed weekdays are part of availability: a
    // resource outside its configured window cannot be committed, and the
    // check covers the buffer-protected span, not just the requested slot.
    const eff = bufferedWindow(r, window, at);
    if (!hoursCover(r.hours, at, eff, tz) || closedOn(r, eff, tz)) return { ok: false, stale: false };
    if (resourceMode(r) === "quantity") {
      const cap = (r.quantity ?? r.capacity ?? 1) - heldQty;
      const usable = (st?.usable ?? 0) - heldQty;
      // Maintenance and closed pools are down regardless of the last count.
      const down = st?.status === "maintenance" || st?.status === "closed";
      return { ok: cap > 0 && usable > 0 && fresh(st?.updatedAt) && !down, stale: !fresh(st?.updatedAt) };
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
      stale ||= rs.some(r => resourceUsable(r).stale);
      let picked: string | undefined;
      for (const r of rs) {
        const linked = assetsByResource.get(r.id) ?? [];
        if (linked.length) {
          // Asset-backed resource: the individual assets are the units. The
          // pool's usable count is advisory here — what matters is that the
          // resource itself is open, inside its hours and not down.
          const st = stateByResource.get(r.id);
          const down = st?.status === "maintenance" || st?.status === "closed";
          const poolHeld = heldQtyFor(r.id);
          const hoursOk = hoursCover(r.hours, at, bufferedWindow(r, window, at), tz) && !closedOn(r, bufferedWindow(r, window, at), tz);
          const free = linked.find(a => assetUsable(a) && heldQtyFor(a.id) === 0);
          if (hoursOk && !down && !poolHeld && fresh(st?.updatedAt) && free) {
            picked = free.id;
            break;
          }
          continue;
        }
        if (!resourceUsable(r).ok) continue;
        // One patient commits one unit of each required resource — holding
        // every matching resource would overstate the reservation.
        picked = r.id;
        break;
      }
      if (!picked) {
        // Standalone inventory: an asset matching the requirement by
        // equipment type or capability, scoped to this unit (or
        // hospital-wide when it has no node).
        const freeAsset = assetList.find(a =>
          assetMatches(a, want) && assetUsable(a) && heldQtyFor(a.id) === 0 &&
          (!a.nodeId || scope.has(a.nodeId)),
        );
        if (freeAsset) picked = freeAsset.id;
      }
      if (!picked) {
        missing.push(rs.length ? `${typeCode} (not usable)` : typeCode);
        continue;
      }
      ids.push(picked);
    }
    return { ok: !missing.length, ids: [...new Set(ids)], stale, missing };
  };

  // ---- Specialist coverage ------------------------------------------------
  // A covering assignment needs all of: a team of the right specialty whose
  // units include the offering's node, an on-call entry inside its window, a
  // team member who is an organisation member holding the clinician role,
  // and a verified, unexpired credential for that specialty. Any eligible
  // team can satisfy the requirement — the first match is not privileged.
  const credKey = (email: string, specialty: string) => `${email}|${specialty}`;
  const credByKey = new Map(creds.map(c => [credKey(c.email, c.specialty), c]));
  const isClinician = (email: string) =>
    (org.members[email.toLowerCase()] ?? []).some(m => m.role === "clinician");
  const credentialOk = (email: string, specialty: string): boolean => {
    const c = credByKey.get(credKey(email.toLowerCase(), specialty));
    return !!c && c.status === "verified" && (c.expiresAt === undefined || c.expiresAt > at);
  };
  const memberCovered = (teamId: string, member: string, specialty: string): boolean => {
    const team = teamList.find(t => t.id === teamId);
    return !!team && team.members.includes(member) && isClinician(member) && credentialOk(member, specialty);
  };
  const specialistCovered = (specialty: string, nodeId: string): boolean =>
    teamList.some(t =>
      t.specialty === specialty &&
      (t.nodeIds.length === 0 || t.nodeIds.some(nid => covers(s, nid, nodeId))) &&
      callList.some(o => o.teamId === t.id && o.fromAt <= at && at < o.toAt && memberCovered(t.id, o.member, specialty)),
    );

  const onCallOk = (c: Candidate): boolean => {
    const specialty = c.offering?.needsTeam;
    if (!specialty) return true;
    return specialistCovered(specialty, c.offering!.nodeId);
  };

  for (const c of candidates) {
    const st = data.bedStatus[c.bed.id];
    if (!fresh(st?.updatedAt) || st?.status === "unknown") { anyStale = true; failures.bed++; continue; }
    if (st.status !== "available" || held.has(c.bed.id)) { failures.bed++; continue; }
    if (c.offering && !openAt(c.offering.hours, at, tz)) { failures.hours++; continue; }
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
    const covered = candidates.some(c =>
      c.offering?.needsTeam === specialty && specialistCovered(specialty, c.offering.nodeId));
    push("on_call", covered, covered ? `${specialty} on call` : `no verified ${specialty} specialist on call`, !covered);
  }

  // ---- Check 5: nurse staffing — no nurses blocks; missing data or an
  // insufficient ratio only makes the assessment unconfirmed. Occupied and
  // held beds count against the ratio alongside this patient. Shift windows
  // are evaluated in the hospital's own time zone. Shifts may define their
  // own start/end minutes and weekdays; rows without a window are the legacy
  // day (07:00–19:00) / night shifts. --------------------------------------
  const { day: nowDay, minutes: nowMin, hour } = zonedParts(at, tz);
  const legacyShift = hour >= 7 && hour < 19 ? "day" : "night";
  const dayOk = (x: Shift): boolean => {
    if (!x.days?.length) return true;
    if (x.days.includes(nowDay)) return true;
    // The early-morning tail of an overnight window belongs to the previous
    // day's schedule.
    const overnightTail = x.startMin != null && x.endMin != null && x.endMin <= x.startMin && nowMin < x.endMin;
    return overnightTail && x.days.includes((nowDay + 6) % 7);
  };
  const inWindow = (x: Shift): boolean => {
    if (x.startMin == null || x.endMin == null) return x.shift === legacyShift;
    if (x.endMin === x.startMin) return false;
    if (x.endMin > x.startMin) return nowMin >= x.startMin && nowMin < x.endMin;
    return nowMin >= x.startMin || nowMin < x.endMin;
  };
  const shiftApplies = (x: Shift): boolean =>
    (x.effectiveFrom == null || at >= x.effectiveFrom) &&
    (x.effectiveTo == null || at < x.effectiveTo) &&
    dayOk(x) && inWindow(x);

  for (const nodeId of new Set(options.map(o => o.nodeId))) {
    const matching = shiftList.filter(x => x.nodeId === nodeId && shiftApplies(x));
    // Custom-windowed shifts win over legacy day/night rows for the same unit.
    const custom = matching.filter(x => x.startMin != null && x.endMin != null);
    const active = custom.length ? custom : matching;
    if (!active.length) {
      // Missing staffing data is unverified, never silently feasible.
      push("staffing", false, `no ${legacyShift} staffing data for this unit — unverified`, false);
      continue;
    }
    const nurses = active.reduce((n, x) => n + x.nurses, 0);
    const label = active.map(x => x.shift).join("+");
    push("staffing", nurses > 0, `${nurses} nurses on ${label} shift`, nurses <= 0);
    const committed = bedsUnder(s, nodeId)
      .filter(b => held.has(b.id) || data.bedStatus[b.id]?.status === "occupied").length;
    const needed = committed + 1;
    const capacity = active.reduce((n, x) => n + x.nurses * x.maxRatio, 0);
    push(
      "staffing",
      needed <= capacity,
      `${committed} occupied/held + this patient = ${needed} vs ${label} capacity ${capacity.toFixed(0)} patients`,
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
