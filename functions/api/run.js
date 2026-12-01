// POST /api/run  -> streams newline-delimited JSON trace events, then a final {"type":"final"} line.
import { runPipeline, parseQuestions, checkInput } from '../../lib/orchestrator.js';

const hits = new Map(); // best-effort per-isolate rate limit
function limited(ip) {
  const now = Date.now(), win = 3600_000, max = 20;
  const arr = (hits.get(ip) || []).filter(t => now - t < win);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 500) hits.clear();
  return arr.length > max;
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  const questions = parseQuestions(body.questions || '');
  const err = checkInput(body.docs || '', questions);
  if (err) return Response.json({ error: err }, { status: 400 });
  const ip = request.headers.get('cf-connecting-ip') || 'anon';
  const simulateOutage = !!body.simulateOutage || limited(ip); // over the hourly cap -> degraded mode instead of an error

  const enc = new TextEncoder();
  const stream = new TransformStream();
  const w = stream.writable.getWriter();
  const send = o => w.write(enc.encode(JSON.stringify(o) + '\n')).catch(() => {});
  (async () => {
    try {
      const out = await runPipeline({ docsText: body.docs, questions, ai: env.AI, emit: e => send({ type: 'event', ...e }), simulateOutage });
      await send({ type: 'final', ...out });
    } catch (e) {
      await send({ type: 'error', error: String(e && e.message || e) });
    } finally { w.close().catch(() => {}); }
  })();
  return new Response(stream.readable, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}
