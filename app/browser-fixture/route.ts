import {ownerUser} from '@/lib/oron/auth';
import {BROWSER_FIXTURE_HTML} from '@/lib/oron/browser-api';
export async function GET(request:Request){await ownerUser(request);return new Response(BROWSER_FIXTURE_HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
