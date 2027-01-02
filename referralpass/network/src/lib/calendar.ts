// Google Calendar over REST. Calendar is for clinician schedules and
// coordination only; it never changes or proves bed capacity.
import crypto from "node:crypto";
import { BASE, saveOrg, type Org } from "./store";
import { patchCalendarConnection } from "./v2db";

// Endpoints are env-overridable so tests can point at a mock Google server;
// production defaults are the real Google endpoints.
const SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.app.created",
].join(" ");
const API = () => process.env.GOOGLE_CALENDAR_API || "https://www.googleapis.com/calendar/v3";
const TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const REDIRECT = `${BASE}/api/calendar/callback`;

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not configured`);
  return v;
}

// TOKEN_KEY: 32 random bytes, base64 (from Secret Manager in production).
const key = () => Buffer.from(env("TOKEN_KEY"), "base64");

export function seal(text: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

export function open(sealed: string): string {
  const b = Buffer.from(sealed, "base64url");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

export function consentUrl(orgId: string, email: string): string {
  // Encrypted and expiring state, bound to the person who started the flow.
  const state = seal(JSON.stringify({ orgId, email, exp: Date.now() + 10 * 60e3 }));
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"),
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  })}`;
}

async function token(params: Record<string, string>) {
  const r = await fetch(TOKEN_URL(), {
    method: "POST",
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), ...params }),
    signal: AbortSignal.timeout(10000),
  });
  const j = (await r.json()) as { access_token?: string; refresh_token?: string; scope?: string; error?: string };
  if (!r.ok || !j.access_token) throw new Error(j.error || "Google token request failed");
  return j;
}

export const exchange = (code: string) => token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT });

// Diagnostics are best-effort bookkeeping for the settings page; a failed
// write must never break a calendar operation. Tokens are never recorded.
const note = (org: Org, patch: Parameters<typeof patchCalendarConnection>[2]) =>
  patchCalendarConnection(org.id, "google", patch).catch(() => {});

async function call<T>(org: Org, path: string, body?: unknown): Promise<T> {
  if (!org.calendar) throw new Error("calendar is not connected");
  try {
    const t = await token({ grant_type: "refresh_token", refresh_token: open(org.calendar.refreshToken) });
    await note(org, { lastRefreshAt: Date.now(), scopes: t.scope, lastError: null });
    const r = await fetch(API() + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`Google Calendar error ${r.status}`);
    const out = (await r.json()) as T;
    if (path === "/freeBusy") await note(org, { lastFreeBusyAt: Date.now() });
    return out;
  } catch (e) {
    await note(org, { lastError: (e as Error).message });
    throw e;
  }
}

export const listCalendars = (org: Org) =>
  call<{ items: { id: string; summary: string }[] }>(org, "/users/me/calendarList");

export const freeBusy = (org: Org, from: Date, to: Date) =>
  call<{ calendars: Record<string, { busy: { start: string; end: string }[]; errors?: unknown[] }> }>(org, "/freeBusy", {
    timeMin: from.toISOString(),
    timeMax: to.toISOString(),
    items: (org.calendar?.availability ?? []).map(id => ({ id })),
  });

export async function ensureCoordinationCalendar(org: Org): Promise<void> {
  if (!org.calendar || org.calendar.coordination) return;
  const c = await call<{ id: string }>(org, "/calendars", { summary: "ReferralPass coordination" });
  org.calendar.coordination = c.id;
  await saveOrg(org);
}

// Opaque reference and link only: no patient details ever reach Calendar.
export async function coordinationEvent(org: Org, transferId: string): Promise<void> {
  if (!org.calendar?.coordination) return;
  const start = new Date();
  await call(org, `/calendars/${encodeURIComponent(org.calendar.coordination)}/events`, {
    summary: `Transfer ${transferId}`,
    description: `${BASE}/h/${org.id}/transfers`,
    start: { dateTime: start.toISOString() },
    end: { dateTime: new Date(start.getTime() + 30 * 60e3).toISOString() },
  });
}
