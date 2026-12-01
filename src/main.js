import './style.css';
import { SAMPLE_DOCS, SAMPLE_QUESTIONS } from './sample.js';
import { parseQuestions, checkInput } from '../lib/orchestrator.js';

const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const VERDICT = { yes: 'Yes', no: 'No', partial: 'Partial', not_covered: 'Not covered', needs_review: 'Needs review' };
const STATUS = { verified: 'Verified', not_covered: 'Gap: not in your documents', needs_review: 'Escalate to a human', fallback: 'Fallback (no AI)' };
const AGENTS = ['planner', 'retriever', 'answerer', 'verifier', 'auditor', 'briefer'];

let events = [], finalOut = null, running = false, qs = [];

$('#q').value = SAMPLE_QUESTIONS;
$('#docs').value = SAMPLE_DOCS;

function resetUI() {
  events = []; finalOut = null;
  $('#trace').replaceChildren();
  $('#stats').hidden = true; $('#brief').hidden = true;
  $('#exp-md').disabled = true; $('#exp-json').disabled = true;
  document.querySelectorAll('#pipe li').forEach(li => { li.className = ''; li.querySelector('i').textContent = '0'; });
  $('#filter').replaceChildren(new Option('All steps', ''));
}

function renderPending(questions) {
  const box = $('#cards'); box.replaceChildren();
  for (const q of questions) {
    const c = el('article', 'card pending'); c.id = 'card-' + q.id;
    const h = el('div', 'q'); h.append(el('span', 'qid', q.id), el('span', 'qt', q.text));
    c.append(h, el('p', 'meta pending-dots', 'Queued'));
    box.append(c);
    $('#filter').append(new Option(`${q.id}: ${q.text.slice(0, 44)}${q.text.length > 44 ? '…' : ''}`, q.id));
  }
}

const kindClass = k => (/fail|error|circuit|escalate/.test(k) ? 'bad' : /ok|result|done/.test(k) ? 'good' : /fallback|repair|gate/.test(k) ? 'warn' : '');

function addTrace(e) {
  events.push(e);
  const f = $('#filter').value;
  const li = traceRow(e); if (f && e.qid !== f) li.hidden = true;
  const ul = $('#trace'); ul.append(li);
  ul.scrollTop = ul.scrollHeight;
  const chip = document.querySelector(`#pipe li[data-a="${e.agent}"]`);
  if (chip) { chip.classList.add('on'); const n = chip.querySelector('i'); n.textContent = String(+n.textContent + 1); }
}
function traceRow(e) {
  const li = el('li', 'ev ' + kindClass(e.kind)); li.dataset.qid = e.qid || '';
  li.append(el('span', 't', (e.t / 1000).toFixed(1) + 's'), el('span', 'a a-' + e.agent, e.agent + (e.qid ? ' ' + e.qid : '')), el('span', 'm', e.msg + (e.ms ? ` (${e.ms}ms)` : '')));
  return li;
}
$('#filter').addEventListener('change', () => {
  const f = $('#filter').value;
  document.querySelectorAll('#trace li.ev').forEach(li => { li.hidden = !!f && li.dataset.qid !== f; });
});

function renderCard(r) {
  const c = $('#card-' + r.id); if (!c) return;
  c.className = 'card ' + r.status;
  c.replaceChildren();
  const h = el('div', 'q'); h.append(el('span', 'qid', r.id), el('span', 'qt', r.text));
  const badges = el('div', 'badges');
  badges.append(el('span', 'badge b-' + (r.status === 'verified' || r.status === 'fallback' ? r.verdict : r.verdict === 'not_covered' ? 'not_covered' : 'needs_review'), VERDICT[r.verdict] || 'Needs review'));
  badges.append(el('span', 'badge b-' + (r.status === 'verified' ? 'verified' : r.status === 'fallback' ? 'fallback' : r.status === 'needs_review' ? 'escalate' : 'not_covered'), (r.status === 'verified' ? '✓ ' : r.status === 'not_covered' ? '' : '⚠ ') + STATUS[r.status]));
  c.append(h, badges, el('p', 'ans', r.answer));
  for (const ct of r.citations || []) {
    const b = el('blockquote'); b.append(document.createTextNode('“' + ct.quote + '”'));
    b.append(el('cite', null, `${ct.doc || 'Document'} · passage ${ct.id}`));
    c.append(b);
  }
  const meta = el('div', 'meta');
  meta.textContent = r.source === 'gate' ? 'Retrieval gate: no model call spent' : r.source === 'fallback' ? 'Deterministic fallback' : `${r.attempts} attempt${r.attempts === 1 ? '' : 's'} · answered by ${(r.model || '').split('/').pop()}${r.auditor ? ' · audited by ' + r.auditor.model.split('/').pop() : ''}`;
  const tb = el('button', 'linkbtn', 'Show this answer’s trace'); tb.type = 'button'; tb.setAttribute('aria-expanded', 'false');
  const mini = el('ol', 'mini'); mini.hidden = true;
  tb.addEventListener('click', () => {
    mini.hidden = !mini.hidden; tb.setAttribute('aria-expanded', String(!mini.hidden));
    tb.textContent = mini.hidden ? 'Show this answer’s trace' : 'Hide trace';
    mini.replaceChildren(...events.filter(e => e.qid === r.id).map(e => { const li = el('li', null, `${(e.t / 1000).toFixed(1)}s ${e.agent}: ${e.msg}`); return li; }));
  });
  c.append(meta, tb, mini);
}

function renderSummary(out) {
  const s = out.stats;
  const t = (n, label, cls) => { const d = el('div', 'tile ' + (cls || '')); d.append(el('b', null, String(n)), el('span', null, label)); return d; };
  $('#stats').replaceChildren(
    t(`${s.verified}/${s.total}`, 'verified with checked quotes', 'good'),
    t(s.not_covered, 'honest gaps'), t(s.needs_review + s.fallback, 'need a human', s.needs_review + s.fallback ? 'warn' : ''),
    t(`${s.llmCalls}/${s.budget}`, 'model calls (budget)'), t((s.ms / 1000).toFixed(1) + 's', 'total time'));
  $('#stats').hidden = false;
  const b = $('#brief'); b.replaceChildren();
  if (s.degraded) { const d = el('div', 'banner'); d.append(el('b', null, 'Degraded mode: '), document.createTextNode(`${s.degradedReason}. Rows marked Fallback were produced by the deterministic extractor, not by AI.`)); b.append(d); }
  const bb = el('div', 'briefbox'); bb.append(el('b', null, 'Briefer agent: '), document.createTextNode(out.summary)); b.append(bb);
  b.hidden = false;
  document.querySelectorAll('#pipe li.on').forEach(li => li.classList.replace('on', 'done'));
  $('#exp-md').disabled = false; $('#exp-json').disabled = false;
}

function setStatus(msg, err) { const s = $('#status'); s.textContent = msg; s.classList.toggle('err', !!err); }

async function run(docs, questionsText) {
  if (running) return;
  qs = parseQuestions(questionsText);
  const bad = checkInput(docs, qs);
  if (bad) { setStatus(bad, true); return; }
  running = true; resetUI(); renderPending(qs);
  ['#run', '#run2'].forEach(s => { $(s).disabled = true; });
  setStatus('Agents are working. Watch the trace on the right.');
  $('#answers').scrollIntoView({ block: 'start' });
  try {
    const res = await fetch('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ docs, questions: questionsText, simulateOutage: $('#outage').checked }) });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Server returned ${res.status}`); }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.type === 'event') { addTrace(m); if (m.kind === 'result' && m.data.result) renderCard(m.data.result); }
        else if (m.type === 'final') { finalOut = m; renderSummary(m); }
        else if (m.type === 'error') throw new Error(m.error);
      }
    }
    if (!finalOut) throw new Error('The stream ended before the run finished.');
    setStatus(`Finished in ${(finalOut.stats.ms / 1000).toFixed(1)}s: ${finalOut.stats.verified} verified, ${finalOut.stats.not_covered} gaps, ${finalOut.stats.needs_review + finalOut.stats.fallback} for a human.`);
  } catch (e) {
    setStatus('Run failed: ' + e.message + '. Try again, or tick "Simulate an AI outage" to see the fallback path.', true);
  } finally {
    running = false; ['#run', '#run2'].forEach(s => { $(s).disabled = false; });
  }
}

const download = (name, text, type) => { const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
$('#exp-md').addEventListener('click', () => {
  if (!finalOut) return;
  const rows = finalOut.results.map(r => `## ${r.id}. ${r.text}\n\n**${VERDICT[r.verdict] || r.verdict}** (${STATUS[r.status]})\n\n${r.answer}\n\n${(r.citations || []).map(c => `> "${c.quote}"  \n> ${c.doc} (${c.id})`).join('\n\n')}\n`);
  download('evidence-desk-answers.md', `# Questionnaire answers\n\n${finalOut.summary}\n\n${rows.join('\n')}`, 'text/markdown');
});
$('#exp-json').addEventListener('click', () => { if (finalOut) download('evidence-desk-trace.json', JSON.stringify({ stats: finalOut.stats, events, results: finalOut.results }, null, 2), 'application/json'); });
$('#run').addEventListener('click', () => { $('#q').value = SAMPLE_QUESTIONS; $('#docs').value = SAMPLE_DOCS; run(SAMPLE_DOCS, SAMPLE_QUESTIONS); });
$('#run2').addEventListener('click', () => run($('#docs').value, $('#q').value));
