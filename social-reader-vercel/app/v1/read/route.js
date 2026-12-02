import { route } from '../../../lib/binding.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Above the 38 second read deadline and below the 60 second lease expiry, so the platform ends a stuck
// invocation before its slot can be given to another.
export const maxDuration = 45;

const handle = route();
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
