import { user } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { acceptInvitation } from "@/lib/invitations";

// The invited person accepts with their signed-in Google account; the email
// must match the invitation.
export const POST = route(async (_req, _p, body) => {
  const email = user(_req);
  return acceptInvitation(text(body.token, "token"), email);
});

