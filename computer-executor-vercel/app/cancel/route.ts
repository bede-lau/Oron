import { after } from 'next/server';
import { route } from '../../lib/binding.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A job may run for 5 minutes and its teardown for 20 seconds more; the run continues after the response.
export const maxDuration = 360;

const handle = route(work => after(work));
export const GET = handle;
export const POST = handle;
