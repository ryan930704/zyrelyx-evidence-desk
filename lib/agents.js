// Agent roles: Planner, Answerer, Auditor, Briefer. Each is a prompt + a JSON schema; the orchestrator composes them.
import { PLAN_SCHEMA, ANSWER_SCHEMA, AUDIT_SCHEMA, BRIEF_SCHEMA, CATEGORIES } from './schema.js';

export const MODELS = {
  // Planner and Answerer: small fast non-reasoning model first; Auditor deliberately uses a different model family.
  planner: ['@cf/ibm-granite/granite-4.0-h-micro', '@cf/openai/gpt-oss-20b'],
  answerer: ['@cf/ibm-granite/granite-4.0-h-micro', '@cf/google/gemma-4-26b-a4b-it', '@cf/openai/gpt-oss-20b'],
  auditor: ['@cf/openai/gpt-oss-20b', '@cf/ibm-granite/granite-4.0-h-micro'],
  briefer: ['@cf/ibm-granite/granite-4.0-h-micro', '@cf/openai/gpt-oss-20b'],
  default: ['@cf/ibm-granite/granite-4.0-h-micro', '@cf/openai/gpt-oss-20b'],
};

export async function plan(llm, questions) {
  const system = 'You are the PLANNER agent of a security-questionnaire pipeline. For every question return its id, a category (' +
    CATEGORIES.join('|') + ') and 1-3 short keyword search queries (3-6 words each, no filler) that would find the answer in company policy documents. Reply with ONLY JSON: {"items":[{"id":"Q1","category":"...","queries":["..."]}]}';
  const user = questions.map(q => `${q.id}: ${q.text}`).join('\n');
  const { json } = await llm.call({ agent: 'planner', system, user, schema: PLAN_SCHEMA, maxTokens: 700 });
  const known = new Set(questions.map(q => q.id));
  return json.items.filter(i => known.has(i.id));
}

export async function answer(llm, question, evidence, feedback, qid) {
  const system = 'You are the ANSWERER agent. Answer a vendor security question using ONLY the numbered evidence passages. Rules:\n' +
    '1. verdict is one of: yes, no, partial, not_covered. Use not_covered when the evidence does not address the question; never guess. Use partial when the evidence shows something in progress, limited or conditional.\n' +
    '2. answer: at most 45 words, plain sentences, state only facts that appear in the quotes (copy numbers exactly).\n' +
    '3. citations: 1-3 items, one for every sentence your answer relies on {"id":"<evidence id>","quote":"<exact consecutive words copied from that passage, 8-30 words>"}. Quotes must be verbatim; do not paraphrase inside quotes.\n' +
    '4. If not_covered, citations must be [] and answer must be "No evidence found in the provided documents."\n' +
    'Reply with ONLY JSON: {"verdict":"...","answer":"...","citations":[{"id":"...","quote":"..."}]}';
  const ev = evidence.map(e => `[${e.id}] (${e.doc}) ${e.text}`).join('\n');
  let user = `Question: ${question}\n\nEvidence:\n${ev}`;
  if (feedback && feedback.length) user += `\n\nYour previous attempt was rejected by the verifier for these reasons:\n- ${feedback.join('\n- ')}\nFix them. Copy quotes character-for-character from the evidence.`;
  const { json, model } = await llm.call({ agent: 'answerer', qid, system, user, schema: ANSWER_SCHEMA, maxTokens: 450 });
  return { ...json, model };
}

export async function audit(llm, question, ans, quotes, qid) {
  const system = 'You are the AUDITOR agent, an independent reviewer with a different model than the answerer. Decide whether the quoted evidence, taken together, fully supports the verdict AND every claim in the answer for the question asked. Be strict: a verdict "yes" requires the quotes to affirm it; "no" requires an explicit negation or absence statement; claims or numbers not in the quotes mean supported=false. Reply with ONLY JSON: {"supported":true|false,"issue":"short reason, empty if supported"}';
  const user = `Question: ${question}\nVerdict: ${ans.verdict}\nAnswer: ${ans.answer}\nQuotes:\n${quotes.map(q => `- [${q.id}] "${q.quote}"`).join('\n')}`;
  const { json, model } = await llm.call({ agent: 'auditor', qid, system, user, schema: AUDIT_SCHEMA, maxTokens: 1200 });
  return { ...json, model };
}

export async function brief(llm, results) {
  const gaps = results.filter(r => r.status !== 'verified');
  const verified = results.length - gaps.length;
  const system = 'You are the BRIEFER agent. Write a handoff note of at most 55 words for the sales engineer. Mention ONLY the question ids listed under GAPS, each with a few words on what is missing. Never mention any other id. No marketing language. Reply with ONLY JSON: {"summary":"..."}';
  const lines = gaps.map(r => `${r.id} (${r.status === 'not_covered' ? 'not in the documents' : 'needs human check'}): ${r.text}`);
  const user = `${verified} of ${results.length} answers are verified.\nGAPS:\n${lines.join('\n') || 'none'}`;
  const { json } = await llm.call({ agent: 'briefer', system, user, schema: BRIEF_SCHEMA, maxTokens: 250 });
  // deterministic guard: the note may only mention gap ids, and must mention all of them
  const ids = new Set(json.summary.match(/\bQ\d+\b/g) || []);
  const gapIds = new Set(gaps.map(g => g.id));
  const stray = [...ids].filter(i => !gapIds.has(i)), missing = [...gapIds].filter(i => !ids.has(i));
  if (stray.length || missing.length) throw new Error(`brief mentions wrong ids (stray: ${stray.join(',') || 'none'}; missing: ${missing.join(',') || 'none'})`);
  return json.summary;
}
