// Retriever tool: sentence-level chunking + BM25 ranking. Deterministic, no network.
const STOP = new Set(('a an and are as at be by do does for from has have how if in is it of on or our that the their there these this to ' +
  'was we what when where which who will with you your can any all not no per than then them they us also been being into over under after before').split(' '));

export function stem(w) {
  return w.replace(/(ing|edly|ed|es|s)$/i, m => (w.length - m.length >= 3 ? '' : m));
}

export function tokenize(text) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9.\-]*[a-z0-9]|[a-z0-9]/g) || [])
    .map(t => t.replace(/[.\-]+$/, ''))
    .filter(t => t && !STOP.has(t))
    .map(stem);
}

/** Split documents ("# Title" headers) into sentence passages with stable ids like D2.3 */
export function chunkDocuments(raw) {
  const docs = [];
  let cur = null;
  for (const line of String(raw).replace(/\r/g, '').split('\n')) {
    const m = line.match(/^#\s+(.+)$/);
    if (m) { cur = { title: m[1].trim(), body: [] }; docs.push(cur); }
    else { if (!cur) { cur = { title: 'Document', body: [] }; docs.push(cur); } cur.body.push(line); }
  }
  const chunks = [];
  docs.forEach((d, di) => {
    const paras = d.body.join('\n').split(/\n\s*\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    // sentence-level passages: small, citable units keep evidence focused and quotes easy to verify
    const sents = paras.flatMap(p => p.split(/(?<=[.!?])\s+(?=[A-Z])/)).map(s => s.trim()).filter(s => s.length > 20);
    sents.forEach((text, pi) => chunks.push({ id: `D${di + 1}.${pi + 1}`, doc: d.title, text }));
  });
  return chunks;
}

export function buildIndex(chunks) {
  const docs = chunks.map(c => ({ chunk: c, tokens: tokenize(c.doc + ' ' + c.text) }));
  const df = new Map();
  for (const d of docs) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) || 0) + 1);
  const avg = docs.reduce((s, d) => s + d.tokens.length, 0) / Math.max(1, docs.length);
  return { docs, df, avg, n: docs.length };
}

export function search(index, query, k = 4) {
  const q = [...new Set(tokenize(query))];
  const k1 = 1.4, b = 0.75;
  const scored = index.docs.map(d => {
    const tf = new Map();
    for (const t of d.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of q) {
      const f = tf.get(t); if (!f) continue;
      const n = index.df.get(t) || 0;
      const idf = Math.log(1 + (index.n - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.tokens.length / index.avg));
    }
    return { chunk: d.chunk, score };
  }).filter(s => s.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

/** Merge several query results, keep best score per chunk. */
export function multiSearch(index, queries, k = 4) {
  const best = new Map();
  for (const q of queries) for (const r of search(index, q, k)) {
    const cur = best.get(r.chunk.id);
    if (!cur || r.score > cur.score) best.set(r.chunk.id, r);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

/** Share (0..1) of the question's idf mass that appears in a chunk. Terms absent from every document count as unmatched. */
export function coverage(index, question, chunk) {
  const q = [...new Set(tokenize(question))];
  const toks = new Set(tokenize(chunk.doc + ' ' + chunk.text));
  let hit = 0, all = 0;
  for (const t of q) {
    const n = index.df.get(t) || 0;
    const idf = Math.log(1 + (index.n - n + 0.5) / (n + 0.5));
    all += idf; if (toks.has(t)) hit += idf;
  }
  return all ? hit / all : 0;
}
