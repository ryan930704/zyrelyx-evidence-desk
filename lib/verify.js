// Deterministic grounding checks. The LLM auditor is a second opinion; these checks never trust the model.
const norm = s => String(s).toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').replace(/\s?([.,;:])/g, '$1').trim();

export function quoteInChunk(quote, chunkText) {
  const q = norm(quote).replace(/^[.\s…]+|[.\s…]+$/g, '');
  return q.length >= 12 && norm(chunkText).includes(q);
}

// evidence ids such as D1.1 are labels, not claims
const numbersIn = s => (String(s).replace(/\bD\d+\.\d+\b/g, ' ').match(/\d[\d,.]*\d|\d/g) || []);

/** Returns { ok, problems[], quotes[] }. evidence: [{id,text}] shown to the answerer. */
export function verifyAnswer(ans, evidence) {
  const problems = [];
  const byId = new Map(evidence.map(e => [e.id, e]));
  const cites = ans.citations || [];
  if (ans.verdict === 'not_covered') return { ok: true, problems, quotes: [] };
  if (!cites.length) problems.push('verdict is not "not_covered" but no citation was given');
  const good = [];
  for (const c of cites) {
    const e = byId.get(c.id);
    if (!e) { problems.push(`citation ${c.id} is not one of the evidence ids provided`); continue; }
    if (!quoteInChunk(c.quote, e.text)) { problems.push(`quote for ${c.id} is not a verbatim excerpt of that evidence`); continue; }
    good.push(c);
  }
  if (cites.length && !good.length) problems.push('no citation contains a verbatim quote');
  // numeric grounding: every number stated in the answer must appear in a verified quote
  const quoted = norm(good.map(c => c.quote).join(' '));
  for (const n of numbersIn(ans.answer)) {
    if (!quoted.includes(n)) problems.push(`number "${n}" in the answer does not appear in the cited quotes`);
  }
  const uniq = [...new Set(problems)];
  return { ok: uniq.length === 0, problems: uniq, quotes: good };
}
