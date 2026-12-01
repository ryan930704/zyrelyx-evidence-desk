// Deterministic degraded-mode agents: used when Workers AI is unavailable, rate limited or over budget.
import { tokenize } from './retrieve.js';

export function fallbackPlan(questions) {
  return questions.map(q => {
    const toks = [...new Set(tokenize(q.text))];
    return { id: q.id, category: 'other', queries: [q.text, toks.slice(0, 6).join(' ')].filter(Boolean), source: 'fallback' };
  });
}

/** Extractive answer: best-matching sentence of the best chunk. Never invents a verdict. */
export function fallbackAnswer(question, hits) {
  if (!hits.length) return { verdict: 'not_covered', answer: 'No evidence found in the provided documents.', citations: [], source: 'fallback' };
  const qt = new Set(tokenize(question));
  const top = hits[0].chunk;
  const sents = top.text.split(/(?<=[.!?])\s+/);
  let best = sents[0], bs = -1;
  for (const s of sents) {
    const sc = tokenize(s).filter(t => qt.has(t)).length;
    if (sc > bs) { bs = sc; best = s; }
  }
  return {
    verdict: 'needs_review',
    answer: 'AI unavailable: closest passage shown, verdict left for a human.',
    citations: [{ id: top.id, quote: best }],
    source: 'fallback',
  };
}

export function fallbackBrief(results) {
  const c = k => results.filter(r => r.status === k).length;
  return `${results.length} questions: ${c('verified')} verified with quotes, ${c('not_covered')} not covered by your documents, ` +
    `${c('needs_review')} need a human check, ${c('fallback')} answered in degraded (non-AI) mode. Escalate every non-verified row before sending.`;
}
