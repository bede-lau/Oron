// Offline harness for the cloud computer executor: an OpenAI-shaped scripted Responses endpoint. Fixture evidence only.
export const PRODUCTS = [
  { path: '/shop-fixture/p/B0FIXCT2PK', title: 'Cotton Bath Towel 2 Pack', price: '£9.50' },
  { path: '/shop-fixture/p/B0FIXMF1PK', title: 'Microfibre Gym Towel', price: '£6.00' },
];
export const ORIGIN = 'https://shop.example';
export const START = `${ORIGIN}/shop-fixture/?q=towel`;
let n = 0;
export const fnCall = (name, args) => ({ type: 'function_call', call_id: `fc_${++n}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });
export const computerCall = (actions, extra = {}) => ({ type: 'computer_call', call_id: `cc_${++n}`, actions, status: 'completed', ...extra });
export const say = text => ({ type: 'message', content: [{ type: 'output_text', text }] });
export const report = (items, extra = {}) => say(JSON.stringify({ status: 'done', blocker: null, summary: 'Saw the results.', items, ...extra }));
/** Each step is an output array or a function of (requestBody, context) returning one. `context.jobId`/`leaseId` come from the first request. */
export function scriptedOpenAI(steps, options = {}) {
  const requests = []; const context = { jobId: '', leaseId: '' }; let index = 0;
  const fetcher = async (url, init) => {
    if (options.delayMs) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, options.delayMs); init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason); }); });
    const body = JSON.parse(init.body); requests.push({ url: String(url), headers: init.headers, body });
    if (typeof body.input === 'string' && body.input.startsWith('{')) { try { context.jobId = JSON.parse(body.input).job_id ?? context.jobId; } catch { /* not the first outer request */ } }
    if (context.jobId) context.leaseId = `lease_${context.jobId}`;
    const step = steps[index++];
    if (!step) return new Response(JSON.stringify({ error: { message: 'script exhausted' } }), { status: 500 });
    if (step === 'http_error') return new Response('{}', { status: 500 });
    const output = typeof step === 'function' ? step(body, context) : step;
    return new Response(JSON.stringify({ id: `resp_${index}`, output }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetcher, requests, context, remaining: () => steps.length - index };
}
const L = { firstResult: { x: 400, y: 220 } };
/** The happy path: lease, look, open the first product link, report it, release. */
export const happyScript = (inner = null) => [
  (_, c) => [fnCall('create_sandbox_vm', { job_id: c.jobId })],
  (_, c) => [fnCall('run_computer_task', { job_id: c.jobId, lease_id: c.leaseId, instruction: 'Open the first towel and note its price.' })],
  ...(inner ?? [
    [computerCall([{ type: 'screenshot' }])],
    [computerCall([{ type: 'scroll', x: 500, y: 400, scroll_x: 0, scroll_y: 300 }, { type: 'click', button: 'left', x: L.firstResult.x, y: L.firstResult.y }])],
    [report([{ title: PRODUCTS[0].title, price: PRODUCTS[0].price, url: `${ORIGIN}${PRODUCTS[0].path}` }])],
  ]),
  (_, c) => [fnCall('destroy_sandbox_vm', { job_id: c.jobId, lease_id: c.leaseId })],
  [say('Done')],
];
