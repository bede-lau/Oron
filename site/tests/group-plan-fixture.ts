import {AsyncLocalStorage} from 'node:async_hooks';
import {registerHooks} from 'node:module';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import {env} from 'cloudflare:workers';

const sessions = new AsyncLocalStorage<Headers>();
Object.assign(globalThis, {__groupPlanHeaders: () => sessions.getStore() ?? new Headers()});
registerHooks({resolve(name, context, next) {
  return name === 'next/headers'
    ? {url:'data:text/javascript,export const headers=async()=>globalThis.__groupPlanHeaders()',shortCircuit:true}
    : next(name, context);
}});
const {GET, POST} = await import('../app/api/[...path]/route.ts');

export function groupPlanFixture() {
  const store = new DatabaseSync(':memory:');
  store.exec('CREATE TABLE records(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, data TEXT, created_at INTEGER, updated_at INTEGER)');
  store.exec('CREATE TABLE keys(key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
  Object.assign(env, {GROUP_COORDINATION_PREVIEW:'true', GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify(['sam','mira','jay','owner','member']), DB:{
    prepare: (sql: string) => ({bind: (...args: SQLInputValue[]) => ({
      first: async () => store.prepare(sql).get(...args) ?? null,
      all: async () => ({results:store.prepare(sql).all(...args)}),
      run: async () => ({meta:{changes:store.prepare(sql).run(...args).changes}}),
    })}),
  }});
  function request(actor: string | null, path: string, body?: object) {
    const headers = new Headers();
    if (actor) {
      headers.set('oai-authenticated-user-id', actor);
      headers.set('oai-authenticated-user-email', actor + '@example.test');
    }
    const url = 'http://localhost/api/group-coordination' + (path ? '/' + path : '');
    return sessions.run(headers, () => body
      ? POST(new Request(url, {method:'POST', headers:{origin:'http://localhost','content-type':'application/json'}, body:JSON.stringify(body)}))
      : GET(new Request(url)));
  }
  return {request, sqlite:store, close:() => store.close()};
}
