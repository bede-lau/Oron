// Vercel Cron recovery sweep for the wake-up candidate: 24 daily jobs, one per hour slot. Off by default.
import {wakeSweep} from '@/lib/host/scheduler/http';

export const dynamic='force-dynamic';
export async function GET(request:Request,context:{params:Promise<{slot:string}>}){return wakeSweep(request,(await context.params).slot);}
