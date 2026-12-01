// Pipeline: Planner -> Retriever (tool) -> Answerer -> Verifier (deterministic) -> Auditor (2nd model) -> retry loop -> Briefer.
import { chunkDocuments, buildIndex, multiSearch, coverage } from './retrieve.js';
import { createLLM, LLMUnavailable } from './llm.js';
import { MODELS, plan, answer, audit, brief } from './agents.js';
import { verifyAnswer } from './verify.js';
import { fallbackPlan, fallbackAnswer, fallbackBrief } from './fallback.js';

export const LIMITS = { maxQuestions: 10, maxQuestionChars: 300, maxDocChars: 30000, budget: 40, concurrency: 3, maxAttempts: 2, gateCoverage: 0.4 };

// evidence ids like (D1.1) are labels for the citation list, not prose
const tidy = s => String(s).replace(/\s*\(\s*D\d+\.\d+(?:\s*,\s*D\d+\.\d+)*\s*\)/g, '').replace(/\s*\bD\d+\.\d+\b/g, '').trim();

export function parseQuestions(raw) {
  return String(raw).split(/\r?\n/).map(s => s.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean)
    .map((text, i) => ({ id: `Q${i + 1}`, text }));
}

export function checkInput(docsText, questions) {
  if (!questions.length) return 'Add at least one question.';
  if (questions.length > LIMITS.maxQuestions) return `At most ${LIMITS.maxQuestions} questions per run (free-tier budget).`;
  if (questions.some(q => q.text.length > LIMITS.maxQuestionChars)) return `Each question must be under ${LIMITS.maxQuestionChars} characters.`;
  if (String(docsText).length < 40) return 'Add some policy text to search.';
  if (String(docsText).length > LIMITS.maxDocChars) return `Documents are limited to ${LIMITS.maxDocChars} characters.`;
  return null;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

export async function runPipeline({ docsText, questions, ai, emit: sink, simulateOutage = false, models = MODELS, limits = LIMITS }) {
  const t0 = Date.now();
  let seq = 0;
  const emit = e => sink({ seq: ++seq, t: Date.now() - t0, ...e });
  const llm = createLLM({ ai, models, budget: limits.budget, emit, simulateOutage });
  const chunks = chunkDocuments(docsText);
  const index = buildIndex(chunks);
  const docOf = new Map(chunks.map(c => [c.id, c.doc]));
  emit({ agent: 'orchestrator', kind: 'start', msg: `${questions.length} questions, ${chunks.length} passages indexed from ${new Set(chunks.map(c => c.doc)).size} documents`, data: { simulateOutage } });

  // 1. Planner
  let plans;
  try {
    plans = await plan(llm, questions);
    emit({ agent: 'planner', kind: 'plan', msg: `planned ${plans.length} questions: ${plans.map(p => p.category).join(', ')}`, data: { plans } });
  } catch (e) {
    plans = fallbackPlan(questions);
    emit({ agent: 'planner', kind: 'fallback', msg: `Planner AI unavailable (${e.message}); using keyword plan`, data: { plans } });
  }
  const planOf = new Map(plans.map(p => [p.id, p]));

  const results = new Array(questions.length);

  async function handle(q, idx) {
    const p = planOf.get(q.id) || fallbackPlan([q])[0];
    const queries = [q.text, ...p.queries].slice(0, 4);
    const hits = multiSearch(index, queries, 4);
    emit({ agent: 'retriever', qid: q.id, kind: 'tool', msg: `search(${queries.length} queries) -> ${hits.map(h => `${h.chunk.id}:${h.score.toFixed(1)}`).join(' ') || 'no hits'}`, data: { queries, hits: hits.map(h => ({ id: h.chunk.id, score: +h.score.toFixed(2) })) } });
    const evidence = hits.map(h => ({ id: h.chunk.id, doc: h.chunk.doc, text: h.chunk.text }));
    const base = { id: q.id, text: q.text, category: p.category, evidence: evidence.map(e => e.id), attempts: 0 };
    const withDoc = cs => cs.map(c => ({ id: c.id, doc: docOf.get(c.id) || '', quote: c.quote }));
    const done = r => { results[idx] = r; emit({ agent: 'orchestrator', qid: q.id, kind: 'result', msg: `${q.id} -> ${r.status} (${r.verdict})`, data: { status: r.status, verdict: r.verdict, result: r } }); };

    const cov = hits.length ? coverage(index, q.text, hits[0].chunk) : 0;
    if (!hits.length || cov < limits.gateCoverage) {
      emit({ agent: 'verifier', qid: q.id, kind: 'gate', msg: `retrieval gate: best passage covers ${Math.round(cov * 100)}% of the question's terms (< ${Math.round(limits.gateCoverage * 100)}%), so the documents do not address it; LLM skipped` });
      return done({ ...base, status: 'not_covered', verdict: 'not_covered', answer: 'No evidence found in the provided documents.', citations: [], source: 'gate' });
    }

    let feedback = [], last = null, lastQuotes = [];
    for (let attempt = 1; attempt <= limits.maxAttempts; attempt++) {
      base.attempts = attempt;
      try {
        emit({ agent: 'answerer', qid: q.id, kind: 'start', msg: `attempt ${attempt}${feedback.length ? ' with verifier feedback' : ''}` });
        const ans = await answer(llm, q.text, evidence, feedback, q.id);
        last = ans;
        const v = verifyAnswer(ans, evidence);
        lastQuotes = v.quotes;
        emit({ agent: 'verifier', qid: q.id, kind: v.ok ? 'verify_ok' : 'verify_fail', msg: v.ok ? `deterministic check passed (${v.quotes.length} verbatim quote${v.quotes.length === 1 ? '' : 's'})` : `rejected: ${v.problems.join('; ')}`, data: { verdict: ans.verdict, problems: v.problems } });
        if (!v.ok) { feedback = v.problems; continue; }
        if (ans.verdict === 'not_covered' && cov >= 0.6 && attempt < limits.maxAttempts) {
          feedback = [`the top passage ${evidence[0].id} matches ${Math.round(cov * 100)}% of the question's terms; re-read the evidence and answer from it unless it truly does not address the question`];
          emit({ agent: 'verifier', qid: q.id, kind: 'verify_fail', msg: `suspicious not_covered: ${evidence[0].id} matches ${Math.round(cov * 100)}% of the question; asking the Answerer to re-check` });
          continue;
        }
        if (ans.verdict === 'not_covered') {
          return done({ ...base, status: 'not_covered', verdict: 'not_covered', answer: 'No evidence found in the provided documents.', citations: [], source: 'ai', model: ans.model });
        }
        const a = await audit(llm, q.text, ans, v.quotes, q.id);
        emit({ agent: 'auditor', qid: q.id, kind: a.supported ? 'audit_ok' : 'audit_fail', msg: a.supported ? 'independent audit: supported' : `independent audit: NOT supported - ${a.issue}`, data: { supported: a.supported, issue: a.issue, model: a.model } });
        if (a.supported) {
          return done({ ...base, status: 'verified', verdict: ans.verdict, answer: tidy(ans.answer), citations: withDoc(v.quotes), source: 'ai', model: ans.model, auditor: { model: a.model } });
        }
        feedback = [`auditor: ${a.issue || 'claims are not supported by the quotes'}`];
      } catch (e) {
        if (!(e instanceof LLMUnavailable)) throw e;
        const fb = fallbackAnswer(q.text, hits);
        emit({ agent: 'orchestrator', qid: q.id, kind: 'fallback', msg: `AI unavailable (${e.reason}); deterministic extractive fallback used` });
        return done({ ...base, status: fb.verdict === 'not_covered' ? 'not_covered' : 'fallback', verdict: fb.verdict, answer: fb.answer, citations: withDoc(fb.citations), source: 'fallback' });
      }
    }
    emit({ agent: 'orchestrator', qid: q.id, kind: 'escalate', msg: `could not be verified after ${limits.maxAttempts} attempts; escalated to a human with best evidence` });
    const best = lastQuotes.length ? lastQuotes : (hits[0] ? [{ id: hits[0].chunk.id, quote: hits[0].chunk.text.slice(0, 200) }] : []);
    done({ ...base, status: 'needs_review', verdict: last ? last.verdict : 'needs_review', answer: last ? `Unverified draft: ${last.answer}` : 'Could not produce a verified answer.', citations: withDoc(best), source: 'ai' });
  }

  await pool(questions, limits.concurrency, handle);

  // 3. Briefer
  let summary;
  try {
    summary = await brief(llm, results);
    emit({ agent: 'briefer', kind: 'brief', msg: 'handoff note written and checked against the result table' });
  } catch (e) {
    summary = fallbackBrief(results);
    emit({ agent: 'briefer', kind: 'fallback', msg: `Briefer note rejected or unavailable (${e.message}); template note used` });
  }
  const count = k => results.filter(r => r.status === k).length;
  const stats = { verified: count('verified'), not_covered: count('not_covered'), needs_review: count('needs_review'), fallback: count('fallback'), total: results.length, llmCalls: llm.state.calls, budget: limits.budget, degraded: llm.state.degraded, degradedReason: llm.state.degradedReason, models: llm.state.modelsUsed, ms: Date.now() - t0 };
  emit({ agent: 'orchestrator', kind: 'done', msg: `done in ${(stats.ms / 1000).toFixed(1)}s, ${stats.llmCalls}/${stats.budget} LLM calls`, data: { stats } });
  return { results, summary, stats };
}
