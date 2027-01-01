import { auth } from "@/lib/auth";
import { handleLogout } from "@referralpass/protocol";

export const POST = () => handleLogout(auth);
