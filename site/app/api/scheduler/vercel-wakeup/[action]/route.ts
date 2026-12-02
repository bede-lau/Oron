// Signed admin entry for the Vercel wake-up candidate (start, stop, repair, recover, health). Off by default.
import {wakeAdmin} from '@/lib/host/scheduler/http';

type Context={params:Promise<{action:string}>};
export async function GET(request:Request,context:Context){return wakeAdmin(request,(await context.params).action);}
export async function POST(request:Request,context:Context){return wakeAdmin(request,(await context.params).action);}
