import { auth } from "@/lib/auth";
import { handleLogin } from "@referralpass/protocol";

export const POST = (req: Request) => handleLogin(auth, req);
