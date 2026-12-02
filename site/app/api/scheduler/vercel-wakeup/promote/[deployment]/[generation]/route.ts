// Signed promotion or rollback of the wake-up chain to the named deployment, decided against the named generation. Off by default.
import {wakeAdmin} from '@/lib/host/scheduler/http';

export async function POST(request:Request,context:{params:Promise<{deployment:string;generation:string}>}){return wakeAdmin(request,'promote',{},await context.params);}
