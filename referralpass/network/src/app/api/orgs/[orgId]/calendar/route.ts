import { member } from "@/lib/auth";
import { consentUrl, ensureCoordinationCalendar, freeBusy, listCalendars } from "@/lib/calendar";
import { list, route } from "@/lib/http";
import { saveOrg } from "@/lib/store";
import { calendarConnections, putCalendarConnection, putCalendarMapping } from "@/lib/v2db";

type P = { orgId: string };
const ADMIN = ["owner", "calendar_admin"] as const;

export const GET = route<P>(async (req, { orgId }) => {
  const q = new URL(req.url).searchParams;
  if (q.has("availability")) {
    const { org } = await member(req, orgId, [...ADMIN, "coordinator", "clinician"]);
    return freeBusy(org, new Date(), new Date(Date.now() + 8 * 3600e3));
  }
  const { email, org } = await member(req, orgId, [...ADMIN]);
  if (q.has("connect")) return Response.redirect(consentUrl(orgId, email));
  // Connection diagnostics for the settings page: account, granted scopes,
  // last successful refresh / FreeBusy and the latest error. Token material
  // is never exposed.
  // Read diagnostics AFTER the Google call: a failed call records lastError
  // during the attempt, so a snapshot taken beforehand would be stale.
  let result: { items?: unknown; error?: string };
  try {
    result = await listCalendars(org);
  } catch (e) {
    result = { items: [], error: (e as Error).message };
  }
  const conn = (await calendarConnections(orgId)).find(c => c.id === "google");
  const connection = conn && {
    email: conn.email,
    scopes: conn.scopes,
    calendars: conn.calendars,
    coordinationId: conn.coordinationId,
    createdAt: conn.createdAt,
    lastRefreshAt: conn.lastRefreshAt,
    lastFreeBusyAt: conn.lastFreeBusyAt,
    lastError: conn.lastError,
  };
  return { ...result, connection };
});

export const POST = route<P>(async (req, { orgId }, body) => {
  const { org } = await member(req, orgId, [...ADMIN], { write: true });
  if (!org.calendar) throw new Error("calendar is not connected");
  org.calendar.availability = list(body.availability);
  await saveOrg(org);
  // Mirror calendar selections into the mappings store (one row per chosen
  // calendar, target = this hospital's availability pool).
  const conn = (await calendarConnections(orgId)).find(c => c.id === "google");
  if (conn) {
    for (const calId of org.calendar.availability) {
      await putCalendarMapping({ connectionId: conn.id, calendarId: calId, targetKind: "availability", targetId: orgId }, orgId);
    }
  }
  await ensureCoordinationCalendar(org);
  if (conn && org.calendar.coordination) {
    await putCalendarConnection({ ...conn, calendars: org.calendar.availability, coordinationId: org.calendar.coordination }, orgId);
  }
  return { ok: true };
});
