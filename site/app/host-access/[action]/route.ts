import { hostAccessRoute } from "@/lib/host/identity";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ action: string }> };

export async function GET(request: Request, { params }: Context) {
  return hostAccessRoute(request, (await params).action);
}
export async function POST(request: Request, { params }: Context) {
  return hostAccessRoute(request, (await params).action);
}
