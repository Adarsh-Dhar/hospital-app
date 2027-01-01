import { auth } from "@/lib/auth";
import { handleMe } from "@referralpass/protocol";

export const GET = (req: Request) => handleMe(auth, req);
