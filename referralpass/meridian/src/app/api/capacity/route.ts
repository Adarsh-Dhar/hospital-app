import { requireRole, unauthorized } from "@/lib/auth";
import { setCapacity } from "@/lib/core";

export async function POST(req: Request) {
  const s = await requireRole();
  if (!s) return unauthorized();
  try {
    const { bed, free } = (await req.json()) as { bed?: string; free?: number };
    if (!bed || free === undefined) throw new Error("bed and free are required");
    return Response.json(setCapacity(bed, Number(free)));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
