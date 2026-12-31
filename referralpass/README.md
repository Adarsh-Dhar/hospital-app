# ReferralPass
Node 18+, no install. One command: `pnpm run dev` (or `npm start`) launches Northstar, Meridian and the console together — open http://localhost:4000. `pnpm test` / `npm test` runs the automated checks. Paste each hospital's staff key (printed at startup) into the console.

## How it connects
    Browser -> console :4000 -> /northstar/api/* -> Northstar :4001
                             -> /meridian/api/*  -> Meridian  :4002
    Northstar agent  <-- signed /a2a messages -->  Meridian agent

The agents are the code in each server.js. They talk directly, not through the console.

## Settings
- Northstar: PEER_URL (Meridian's address), PUBLIC_URL, STAFF_KEY
- Meridian: PEER_URL (Northstar's address), PUBLIC_URL, STAFF_KEY
- Console: NORTHSTAR_URL, MERIDIAN_URL

PUBLIC_URL and the other side's PEER_URL must match exactly (no trailing slash).
The console listens on this computer only. Put HTTPS and real logins in front before hosting it.

## Connecting real systems later
- Capacity: have the hospital system call POST /api/capacity {bed, free} with header x-staff-key (needs its own credential).
- AI model: call it from meridian/server.js to summarise or check reports. Never let it call /api/decide.

Not included: Open Agentic Web manifest/runtime, LLM, transport agent, accept with conditions, individual logins. Synthetic data only.
