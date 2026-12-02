// Every path other than the executor's five is rewritten here (next.config.ts), including the endpoints the
// framework would otherwise serve by default.
export const dynamic = 'force-dynamic';

const closed = () => new Response(JSON.stringify({ error: 'Not found.', code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const GET = closed;
export const HEAD = closed;
export const POST = closed;
export const PUT = closed;
export const PATCH = closed;
export const DELETE = closed;
export const OPTIONS = closed;
