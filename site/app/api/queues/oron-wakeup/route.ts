// Vercel Queue push consumer for the `oron-wakeup` topic. Private only when vercel.json declares the queue trigger
// for this file (lib/host/scheduler/vercel-functions.json); on every other host and by default it answers 404.
import {wakeConsumer} from '@/lib/host/scheduler/http';

export const maxDuration=300;
export async function POST(request:Request){return wakeConsumer(request);}
