"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, SignInButton, useOrgs } from "@/components/auth";
import { HospitalNav } from "@/components/nav";

type CalendarItem = { id: string; summary: string };
type Connection = {
  email?: string;
  scopes?: string;
  calendars?: string[];
  coordinationId?: string;
  lastRefreshAt?: number;
  lastFreeBusyAt?: number;
  lastError?: string;
};
type Config = { calendar?: { availability: string[]; coordination?: string } };
type CalendarResponse = { items?: CalendarItem[]; error?: string; connection?: Connection };

const CALENDAR_ROLES = ["owner", "calendar_admin"];

export default function CalendarPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { orgs, reload } = useOrgs();
  const [calendars, setCalendars] = useState<CalendarItem[] | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");

  const me = orgs?.find(o => o.id === orgId);
  const canManage = !!me?.roles.some(r => CALENDAR_ROLES.includes(r));

  const load = useCallback(() => {
    api<Config>(`/api/orgs/${orgId}/config`).then(c => {
      setConfig(c);
      setSelected(new Set(c.calendar?.availability ?? []));
    }).catch(() => {});
    api<CalendarResponse>(`/api/orgs/${orgId}/calendar`)
      .then(j => {
        setCalendars(j.items ?? []);
        setConnection(j.connection ?? null);
        if (j.error) setError(j.error);
      })
      .catch(e => {
        setCalendars(null);
        setError((e as Error).message);
      });
  }, [orgId]);
  useEffect(load, [load]);

  if (!orgs) return <main><SignInButton onDone={reload} /></main>;
  if (!me) return <main>Not a member of this hospital.</main>;
  if (!canManage) return <main><HospitalNav orgId={orgId} /><p>Calendar settings need the owner or calendar_admin role.</p></main>;

  const connected = !!config?.calendar;

  return (
    <main>
      <HospitalNav orgId={orgId} />
      <h1>Calendar</h1>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {msg && <p>{msg}</p>}
      <p style={{ color: "#666" }}>
        Calendar is for clinician schedules and coordination only — it never changes or proves bed capacity.
      </p>

      {!connected ? (
        <p>
          No Google Calendar connected.{" "}
          {/* eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full-page OAuth redirect */}
          <button onClick={() => { window.location.href = `/api/orgs/${orgId}/calendar?connect`; }}>
            Connect Google Calendar
          </button>
        </p>
      ) : calendars === null ? (
        <p>Loading calendars…</p>
      ) : (
        <>
        {connection && (
          <div style={{ color: "#666", fontSize: "0.9em" }}>
            <p>
              Connected account: <strong>{connection.email ?? "unknown"}</strong>
              {" · "}Scopes: <code>{connection.scopes ?? "unknown"}</code>
            </p>
            <p>
              Last successful sign-in:{" "}
              {connection.lastRefreshAt ? new Date(connection.lastRefreshAt).toLocaleString() : "never"}
              {" · "}Last successful availability check:{" "}
              {connection.lastFreeBusyAt ? new Date(connection.lastFreeBusyAt).toLocaleString() : "never"}
            </p>
            {connection.lastError && (
              <p style={{ color: "crimson" }}>
                Last calendar error: {connection.lastError}{" "}
                {/* eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full-page OAuth redirect */}
                <button onClick={() => { window.location.href = `/api/orgs/${orgId}/calendar?connect`; }}>
                  Reconnect Google Calendar
                </button>
              </p>
            )}
          </div>
        )}
        <form
          onSubmit={e => {
            e.preventDefault();
            setError(""); setMsg("");
            api(`/api/orgs/${orgId}/calendar`, { availability: [...selected] })
              .then(() => { setMsg("Saved."); load(); })
              .catch(err => setError((err as Error).message));
          }}
        >
          <p>Availability is checked on these calendars:</p>
          <ul>
            {calendars.map(c => (
              <li key={c.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={e => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(c.id); else next.delete(c.id);
                      setSelected(next);
                    }}
                  />{" "}
                  {c.summary || c.id}
                </label>
              </li>
            ))}
            {calendars.length === 0 && <li>No calendars found on this account.</li>}
          </ul>
          {config?.calendar?.coordination && (
            <p style={{ color: "#666" }}>Coordination calendar: <code>{config.calendar.coordination}</code></p>
          )}
          <button>Save availability</button>
        </form>
        </>
      )}
    </main>
  );
}
