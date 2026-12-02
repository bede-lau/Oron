import { route } from '../../../lib/binding.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Above the 38 second read deadline, at the lease expiry.
export const maxDuration = 60;

const handle = route();
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
