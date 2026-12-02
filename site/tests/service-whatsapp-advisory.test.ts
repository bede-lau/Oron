import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const state: { calls: { owner: string; limit: number }[] } = { calls: [] };
(globalThis as Record<string, unknown>).__oronServiceAdvisoryTest = state;
const modules: Record<string, string> = {
  auth: 'export class HttpError extends Error { constructor(status,message){ super(message); this.status=status; } }',
  store: 'const statement={bind:()=>statement,run:async()=>({meta:{changes:0}}),first:async()=>null,all:async()=>({results:[]})}; export const db=()=>({prepare:()=>statement}); export const runtime=()=>({}); export const keyGet=async()=>null; export const keySet=async()=>{}; export const settings=async()=>({}); export const saveSettings=async()=>{};',
  sources: 'export const syncAllSources=async()=>({hasMore:false});',
  telegram: 'export const drainTelegram=async()=>({}); export const pollBot=async()=>({}); export const webhookStatus=async()=>({active:false,registered:false});',
  scheduling: 'export const tickScheduled=async()=>({}); export const getBriefStatus=async()=>({});',
  'service-capability': 'export const serviceAccessEnabled=()=>true;',
  followups: 'export const checkDuePublicWatches=async()=>({});',
  jobs: 'export const GOAL_RUN_SOURCE_PATHS={schedulerIngress:"/api/scheduler/tick",serviceTick:"/api/service/tick",internalServiceTick:"/internal/serviceTick",internalGoalTick:"/internal/serviceGoalTick"}; export const tickJobs=async()=>({}); export const tickAccountabilityJobs=async(owner,now,sourcePath)=>{globalThis.__oronServiceAdvisoryTest.calls.push({goalPass:owner,sourcePath}); return {due:0,sent:0,failed:0,uncertain:0,skipped:0,deferred:0};};',
  'event-consumer': 'export const consumeEvents=async()=>({});',
  'voice-input': 'export const purgeExpiredTranscripts=async()=>0;',
  'telegram-images': 'export const sweepTelegramImages=async()=>({references:0,retired:0,scrubbed:0});',
  'skill-improvement': 'export const purgeExpiredTraces=async()=>0;',
  'inbox-advisory': 'export const drainWhatsAppAdvisories=async(owner,{limit})=>{globalThis.__oronServiceAdvisoryTest.calls.push({owner,limit}); return {processed:2};};',
  inbox: 'export const ownerInbox=()=>({drain:async()=>({})});',
  'inbox-telegram': 'export const deliverTelegramInbox=async()=>{};',
  'workflow-chat': 'export const tickWorkflows=async()=>({});',
  'auto-memory': 'export const refreshAutoMemory=async()=>({}); export const refreshAutoMemoryForTick=async()=>({});',
  'proactive-email': 'export const checkProactiveEmail=async()=>({status:"not_connected"});',
};
registerHooks({
  resolve(specifier, context, next) {
    const key = specifier.startsWith('./') ? specifier.slice(2).replace(/\.ts$/, '') : '';
    if (context.parentURL?.endsWith('/lib/oron/service.ts') && modules[key]) return { url: `oron-service-advisory:${key}`, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('oron-service-advisory:')) return { format: 'module', source: modules[url.slice('oron-service-advisory:'.length)], shortCircuit: true };
    return next(url, context);
  },
});

test('service tick scans WhatsApp advisory recovery once with bounded work', async () => {
  const { serviceTick } = await import('../lib/oron/service.ts');
  const result = await serviceTick('owner-1', '/api/scheduler/tick' as Parameters<typeof serviceTick>[1]) as { whatsappAdvisories: { processed: number }; goalJobs: { due: number; sent: number }; degraded?: unknown };
  // Due accountability check-ins run first, then the bounded advisory scan runs exactly once.
  assert.deepEqual(state.calls, [{ goalPass: 'owner-1', sourcePath: '/api/scheduler/tick' }, { owner: 'owner-1', limit: 3 }], 'the first-priority goal pass receives the real serviceTick sourcePath');
  assert.deepEqual(result.goalJobs, { due: 0, sent: 0, failed: 0, uncertain: 0, skipped: 0, deferred: 0 });
  assert.deepEqual(result.whatsappAdvisories, { processed: 2 });
  assert.equal(result.degraded, undefined, 'no segment failed in the stubbed tick');
});
