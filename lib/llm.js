// LLM gateway: model failover chain, call budget, circuit breaker, JSON-schema validation with repair re-ask.
import { extractJSON, validate } from './schema.js';

export class LLMUnavailable extends Error {
  constructor(msg, reason = 'unavailable') { super(msg); this.name = 'LLMUnavailable'; this.reason = reason; }
}

const QUOTA_RE = /4006|neurons|daily free allocation|quota|exceeded/i;
const RATE_RE = /429|rate.?limit|too many|capacity|overloaded|3040|3036/i;

export function textOf(r) {
  if (r == null) return '';
  if (typeof r === 'string') return r;
  if (r.response !== undefined && r.response !== null) return typeof r.response === 'string' ? r.response : JSON.stringify(r.response);
  const m = r.choices && r.choices[0] && r.choices[0].message;
  if (m && m.content) return m.content;
  if (r.result && r.result.response) return String(r.result.response);
  return '';
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms}ms`)), ms))]);

/**
 * ai: Workers AI binding (or any object with run(model, input)).
 * models: { default: [...], <agent>: [...] } failover chains.
 */
export function createLLM({ ai, models, budget = 40, timeoutMs = 25000, emit = () => {}, simulateOutage = false }) {
  const state = { calls: 0, failures: 0, consecutive: 0, degraded: false, degradedReason: '', modelsUsed: {} };

  function degrade(reason) {
    if (!state.degraded) { state.degraded = true; state.degradedReason = reason; emit({ agent: 'gateway', kind: 'circuit_open', msg: `Circuit breaker open: ${reason}. Remaining steps use deterministic fallbacks.` }); }
  }

  async function rawCall(model, messages, maxTokens, schema) {
    state.calls++;
    const input = { messages, max_tokens: maxTokens, temperature: 0 };
    if (schema) input.response_format = { type: 'json_schema', json_schema: schema };
    return withTimeout(ai.run(model, input), timeoutMs);
  }

  /** One logical agent call: returns { json, model, ms, attempts }. Throws LLMUnavailable when AI cannot serve it. */
  async function call({ agent, qid, system, user, schema, maxTokens = 450 }) {
    if (simulateOutage) { degrade('simulated Workers AI outage (demo switch)'); }
    if (state.degraded) throw new LLMUnavailable(state.degradedReason, 'degraded');
    const chain = models[agent] || models.default;
    let messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    let lastErr = '';
    for (const model of chain) {
      for (let repair = 0; repair < 2; repair++) {
        if (state.calls >= budget) { degrade(`call budget of ${budget} exhausted`); throw new LLMUnavailable(state.degradedReason, 'budget'); }
        const t0 = Date.now();
        try {
          const r = await rawCall(model, messages, maxTokens, schema);
          const text = textOf(r);
          let json;
          try { json = extractJSON(text); } catch (pe) { throw Object.assign(pe, { repairable: true, text }); }
          const errs = validate(json, schema);
          if (errs.length) throw Object.assign(new Error('schema: ' + errs.slice(0, 3).join('; ')), { repairable: true, text });
          state.consecutive = 0;
          state.modelsUsed[model] = (state.modelsUsed[model] || 0) + 1;
          emit({ agent, qid, kind: 'llm', msg: `${model.split('/').pop()} ok${repair ? ' (after repair)' : ''}`, ms: Date.now() - t0, data: { model, repair } });
          return { json, model, ms: Date.now() - t0 };
        } catch (e) {
          lastErr = String(e && e.message ? e.message : e);
          const ms = Date.now() - t0;
          if (QUOTA_RE.test(lastErr)) { state.failures++; emit({ agent, qid, kind: 'llm_error', msg: `${model.split('/').pop()}: daily AI quota reached`, ms }); degrade('Workers AI daily free quota reached'); throw new LLMUnavailable(state.degradedReason, 'quota'); }
          if (e && e.repairable && repair === 0) {
            emit({ agent, qid, kind: 'repair', msg: `invalid JSON from ${model.split('/').pop()} (${lastErr}); re-asking once`, ms });
            messages = [...messages, { role: 'assistant', content: String(e.text || '').slice(0, 600) }, { role: 'user', content: `That output was invalid: ${lastErr}. Return ONLY the corrected JSON object.` }];
            continue;
          }
          state.failures++;
          emit({ agent, qid, kind: 'llm_error', msg: `${model.split('/').pop()} failed: ${lastErr.slice(0, 140)}${RATE_RE.test(lastErr) ? ' (rate limited)' : ''}; trying next model`, ms });
          break; // next model in chain
        }
      }
    }
    state.consecutive++;
    if (state.consecutive >= 3) degrade('3 consecutive agent calls failed on every model');
    throw new LLMUnavailable(`all models failed: ${lastErr.slice(0, 160)}`, 'failed');
  }

  return { call, state };
}
