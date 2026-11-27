import {ownerUser} from '@/lib/oron/auth';
import {db,runtime} from '@/lib/oron/store';
import {shoppingApi} from '@/lib/oron/shopping-api';
/** Oron's simulated shop: owner-only, test orders only, nothing is charged. */
async function handle(request:Request){const owner=(await ownerUser(request,false,true)).userId;return shoppingApi(db(),runtime().SITE_ORIGIN||new URL(request.url).origin).fixture.handle(owner,request);}
export const GET=handle;
export const POST=handle;
