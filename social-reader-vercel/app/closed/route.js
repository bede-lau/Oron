// Every path other than the reader's two is rewritten here (next.config.mjs), including the endpoints the
// framework would otherwise serve by default.
export const dynamic = 'force-dynamic';

const closed = () => new Response(JSON.stringify({ error: 'route' }), { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
export const GET = closed;
export const HEAD = closed;
export const POST = closed;
export const PUT = closed;
export const PATCH = closed;
export const DELETE = closed;
export const OPTIONS = closed;
