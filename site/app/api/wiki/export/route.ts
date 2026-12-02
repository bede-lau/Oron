/**
 * GET /api/wiki/export on a host with a response body cap (lib/host/response-stream.ts).
 * The export is built by the existing handler, in process: same owner check, same content, same headers.
 * On the Vercel host the finished body is sent as a stream of bounded chunks, because a buffered Function
 * response over 4.5 MB is refused there. On Sites the handler's response is returned unchanged.
 */
import { GET as apiRoute } from "@/app/api/[...path]/route";
import { download } from "@/lib/host/response-stream";

export const dynamic = "force-dynamic";

export async function GET(request: Request) { return download(apiRoute, request); }
