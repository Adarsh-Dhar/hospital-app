import { member } from "@/lib/auth";
import { consentUrl, ensureCoordinationCalendar, freeBusy, listCalendars } from "@/lib/calendar";
import { list, route } from "@/lib/http";
import { saveOrg } from "@/lib/store";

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
  return listCalendars(org);
});

export const POST = route<P>(async (req, { orgId }, body) => {
  const { org } = await member(req, orgId, [...ADMIN], { write: true });
  if (!org.calendar) throw new Error("calendar is not connected");
  org.calendar.availability = list(body.availability);
  await saveOrg(org);
  await ensureCoordinationCalendar(org);
  return { ok: true };
});
