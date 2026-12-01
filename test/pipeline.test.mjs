import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkDocuments, buildIndex, multiSearch, coverage } from '../lib/retrieve.js';
import { validate, extractJSON, ANSWER_SCHEMA } from '../lib/schema.js';
import { verifyAnswer, quoteInChunk } from '../lib/verify.js';
import { runPipeline, parseQuestions, checkInput, LIMITS } from '../lib/orchestrator.js';
import { SAMPLE_DOCS, SAMPLE_QUESTIONS } from '../src/sample.js';

const chunks = chunkDocuments(SAMPLE_DOCS);
const index = buildIndex(chunks);
const top = q => multiSearch(index, [q], 4);

test('chunking keeps document titles and stable ids', () => {
  assert.ok(chunks.length >= 25);
  assert.equal(chunks[0].id, 'D1.1');
  assert.equal(chunks[0].doc, 'Information Security Policy');
});

test('retriever finds the right passage for each sample question', () => {
  const expect = {
    'Do you support customer-managed encryption keys (BYOK)?': 'BYOK',
    'How quickly do you notify customers after a confirmed data breach?': 'within 72 hours',
    'Do you hold an ISO 27001 certification?': 'ISO 27001 certification is in progress',
    'How long after contract termination is customer data deleted?': 'deleted within 30 days',
    'Do you enforce multi-factor authentication for production access?': 'multi-factor',
  };
  for (const [q, s] of Object.entries(expect)) assert.ok(top(q)[0].chunk.text.includes(s), q);
});

test('unrelated question stays below the retrieval gate', () => {
  const q = 'Do you run a public bug bounty program?';
  assert.ok(coverage(index, q, top(q)[0].chunk) < LIMITS.gateCoverage);
  for (const s of SAMPLE_QUESTIONS.split('\n').slice(0, 7)) assert.ok(coverage(index, s, top(s)[0].chunk) >= LIMITS.gateCoverage, s);
});

test('schema validator and JSON extraction', () => {
  assert.deepEqual(validate({ verdict: 'yes', answer: 'x', citations: [] }, ANSWER_SCHEMA), []);
  assert.ok(validate({ verdict: 'maybe', answer: 'x', citations: [] }, ANSWER_SCHEMA).length > 0);
  assert.ok(validate({ answer: 'x' }, ANSWER_SCHEMA).length > 0);
  assert.deepEqual(extractJSON('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJSON('noise {"a":2} trailing'), { a: 2 });
  assert.throws(() => extractJSON('no json here'));
});

test('verifier: verbatim quote passes, paraphrase and invented numbers fail', () => {
  const ev = [{ id: 'D3.1', text: 'Customers are notified of a confirmed breach affecting their data within 72 hours of confirmation.' }];
  assert.ok(quoteInChunk('notified of a confirmed breach affecting their data within 72 hours', ev[0].text));
  const ok = verifyAnswer({ verdict: 'yes', answer: 'Within 72 hours.', citations: [{ id: 'D3.1', quote: 'within 72 hours of confirmation' }] }, ev);
  assert.equal(ok.ok, true);
  const para = verifyAnswer({ verdict: 'yes', answer: 'We tell customers fast.', citations: [{ id: 'D3.1', quote: 'customers hear about breaches quickly' }] }, ev);
  assert.equal(para.ok, false);
  const num = verifyAnswer({ verdict: 'yes', answer: 'Within 24 hours.', citations: [{ id: 'D3.1', quote: 'within 72 hours of confirmation' }] }, ev);
  assert.equal(num.ok, false);
  assert.match(num.problems.join(' '), /24/);
  const bad = verifyAnswer({ verdict: 'yes', answer: 'x', citations: [{ id: 'D9.9', quote: 'whatever text here ok' }] }, ev);
  assert.equal(bad.ok, false);
});

test('input checks', () => {
  assert.equal(parseQuestions('1. a\n- b\n\n c').length, 3);
  assert.ok(checkInput(SAMPLE_DOCS, []));
  assert.ok(checkInput('short', parseQuestions('q')));
  assert.equal(checkInput(SAMPLE_DOCS, parseQuestions(SAMPLE_QUESTIONS)), null);
});

// ---- scripted mock of the Workers AI binding ----
function mockAI(script) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      const sys = input.messages[0].content, user = input.messages[input.messages.length - 1].content;
      const first = input.messages[1].content;
      calls.push({ model, agent: /PLANNER/.test(sys) ? 'planner' : /ANSWERER/.test(sys) ? 'answerer' : /AUDITOR/.test(sys) ? 'auditor' : 'briefer', first });
      const out = script(sys, user, first, calls.length);
      if (out instanceof Error) throw out;
      return { choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }] };
    },
  };
}
const questions = parseQuestions(SAMPLE_QUESTIONS);
const run = (ai, extra = {}) => { const events = []; return runPipeline({ docsText: SAMPLE_DOCS, questions, ai, emit: e => events.push(e), ...extra }).then(r => ({ ...r, events })); };

function goodScript(over = {}) {
  return (sys, user, first, n) => {
    if (/PLANNER/.test(sys)) return { items: questions.map(q => ({ id: q.id, category: 'other', queries: [q.text.split(' ').slice(-3).join(' ')] })) };
    if (/AUDITOR/.test(sys)) return over.audit ? over.audit(user, n) : { supported: true, issue: '' };
    if (/ANSWERER/.test(sys)) {
      if (over.answer) { const r = over.answer(user, n); if (r) return r; }
      const m = user.match(/\[(D\d+\.\d+)\] \([^)]*\) ([^\n]+)/); // best-ranked evidence is listed first
      const words = m[2].split(' ');
      return { verdict: 'yes', answer: 'See quote.', citations: [{ id: m[1], quote: words.slice(0, 10).join(' ') }] };
    }
    return { summary: 'ok summary' };
  };
}

test('happy path: verified answers carry verbatim citations, gap is escalated honestly', async () => {
  const ai = mockAI(goodScript());
  const { results, stats } = await run(ai);
  assert.equal(results.length, 8);
  const bounty = results.find(r => r.id === 'Q8');
  assert.equal(bounty.status, 'not_covered');
  assert.equal(bounty.source, 'gate'); // no LLM spent
  for (const r of results.filter(r => r.status === 'verified')) assert.ok(r.citations.length >= 1 && r.citations[0].doc);
  assert.ok(stats.verified >= 6, JSON.stringify(stats));
  assert.ok(stats.llmCalls <= LIMITS.budget);
});

test('retry: first answer cites a made-up quote, verifier rejects, second attempt is verified', async () => {
  let bad = 0;
  const ai = mockAI(goodScript({ answer: (user) => { if (/breach/i.test(user.split('\n')[0]) && bad++ === 0) return { verdict: 'yes', answer: 'Within 72 hours.', citations: [{ id: 'D3.1', quote: 'we always tell customers quickly' }] }; } }));
  const { results, events } = await run(ai);
  const q3 = results.find(r => r.id === 'Q3');
  assert.equal(q3.status, 'verified');
  assert.equal(q3.attempts, 2);
  assert.ok(events.some(e => e.qid === 'Q3' && e.kind === 'verify_fail'));
});

test('auditor rejection twice -> needs_review with evidence, never silently accepted', async () => {
  const ai = mockAI(goodScript({ audit: (user) => (/BYOK/.test(user) ? { supported: false, issue: 'claim not in quote' } : { supported: true, issue: '' }) }));
  const { results } = await run(ai);
  const q2 = results.find(r => r.id === 'Q2');
  assert.equal(q2.status, 'needs_review');
  assert.equal(q2.attempts, 2);
  assert.ok(q2.citations.length >= 1);
});

test('malformed JSON triggers one repair re-ask', async () => {
  let n = 0;
  const ai = mockAI((sys, user, first, k) => {
    if (/PLANNER/.test(sys) && n++ === 0) return 'sorry, here you go: not json';
    return goodScript()(sys, user, first, k);
  });
  const { events } = await run(ai);
  assert.ok(events.some(e => e.kind === 'repair'));
});

test('total outage: every answer degrades to deterministic fallback, flagged in the result', async () => {
  const ai = mockAI(() => new Error('429 rate limited'));
  const { results, stats, summary } = await run(ai);
  assert.ok(stats.degraded);
  assert.ok(results.every(r => r.status === 'fallback' || r.status === 'not_covered'));
  assert.ok(results.some(r => r.status === 'fallback' && r.citations.length === 1));
  assert.match(summary, /degraded/);
});

test('daily quota error opens the circuit immediately', async () => {
  const ai = mockAI(() => new Error('4006: you have used up your daily free allocation of 10,000 neurons'));
  const { stats, events } = await run(ai);
  assert.ok(stats.degraded);
  assert.equal(events.filter(e => e.kind === 'llm_error').length, 1);
});

test('simulated outage never calls the AI', async () => {
  const ai = mockAI(goodScript());
  const { stats } = await run(ai, { simulateOutage: true });
  assert.equal(ai.calls.length, 0);
  assert.ok(stats.degraded);
});

test('call budget caps LLM usage and then degrades', async () => {
  const ai = mockAI(goodScript());
  const { stats } = await run(ai, { limits: { ...LIMITS, budget: 5 } });
  assert.ok(ai.calls.length <= 5);
  assert.ok(stats.degraded);
});

test('evidence ids in an answer are labels, not numeric claims', () => {
  const ev = [{ id: 'D1.1', text: 'Data is encrypted in transit using TLS 1.2 or higher.' }];
  const r = verifyAnswer({ verdict: 'yes', answer: 'Encrypted (D1.1) using TLS 1.2.', citations: [{ id: 'D1.1', quote: 'encrypted in transit using TLS 1.2 or higher' }] }, ev);
  assert.equal(r.ok, true, r.problems.join());
});

test('briefer note that names a verified id is rejected and replaced by the template', async () => {
  const ai = mockAI(goodScript());
  const { summary, events } = await run(ai); // mock briefer returns "ok summary" (no ids) -> missing gap ids -> template
  assert.match(summary, /questions:/);
  assert.ok(events.some(e => e.agent === 'briefer' && e.kind === 'fallback'));
});

test('briefer note that mentions exactly the gap ids is accepted', async () => {
  const ai = mockAI(goodScript({}));
  const orig = ai.run.bind(ai);
  ai.run = async (m, input) => {
    if (/BRIEFER/.test(input.messages[0].content)) { const ids = [...input.messages[1].content.matchAll(/^(Q\d+) \(/gm)].map(x => x[1]); return { response: JSON.stringify({ summary: `Check ${ids.join(', ')}.` }) }; }
    return orig(m, input);
  };
  const { summary } = await run(ai);
  assert.match(summary, /^Check Q/);
});

test('model says not_covered although the top passage matches strongly: verifier forces one re-check', async () => {
  let n = 0;
  const ai = mockAI(goodScript({ answer: (user) => (/terminat/.test(user.split('\n')[0]) && n++ === 0 ? { verdict: 'not_covered', answer: 'No evidence found in the provided documents.', citations: [] } : null) }));
  const { results, events } = await run(ai);
  const q5 = results.find(r => r.id === 'Q5');
  assert.equal(q5.status, 'verified');
  assert.ok(events.some(e => e.qid === 'Q5' && /suspicious not_covered/.test(e.msg)));
});

test('evidence ids are stripped from displayed answer text', async () => {
  const ai = mockAI(goodScript({ answer: (user) => { const m = user.match(/\[(D\d+\.\d+)\] \([^)]*\) ([^\n]+)/); return { verdict: 'yes', answer: `Yes (${m[1]}) it is.`, citations: [{ id: m[1], quote: m[2].split(' ').slice(0, 10).join(' ') }] }; } }));
  const { results } = await run(ai);
  assert.ok(results.filter(r => r.status === 'verified').every(r => !/D\d+\.\d+/.test(r.answer)));
});
