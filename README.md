# Evidence Desk

A multi-agent pipeline that answers vendor security questionnaires from your own policy documents. Every answer carries a verbatim quote that a deterministic verifier and an independent second model have checked. Anything that cannot be proven is escalated to a human instead of guessed.

- Live demo: https://zyrelyx-evidence-desk.pages.dev/ (click "Run the sample questionnaire")
- Built for the Zyrelyx Global AI Hackathon (Dec 1-7, 2026). All code was written during the sprint window.
- License: MIT

## The problem

B2B sales engineers spend days answering 100+ question security reviews by searching policy PDFs. A single wrong "Yes" is a liability, so naive LLM answering is unusable. Evidence Desk makes the model show its proof and makes the proof machine-checkable.

## What it does

1. Paste questions and policy text (or use the built-in fictional sample: 8 questions, 4 documents).
2. Six agents run on Cloudflare Workers AI and stream a live trace to the UI.
3. Each row ends as one of: **Verified** (checked quote), **Gap** (documents are silent), **Needs review** (could not be verified after retries), **Fallback** (AI unavailable, extractive quote only).
4. Export answers as Markdown or the full trace as JSON.

## Architecture

```mermaid
flowchart TD
  UI[Browser UI<br/>live trace + cards] -- POST /api/run --> API[Pages Function<br/>NDJSON stream]
  API --> ORCH[Orchestrator<br/>lib/orchestrator.js]
  ORCH --> PL[Planner agent<br/>category + search queries]
  PL --> RET[[Retriever tool<br/>BM25 over sentence passages]]
  RET --> GATE{Retrieval gate<br/>term coverage >= 40%?}
  GATE -- no --> GAP[Not covered<br/>0 model calls]
  GATE -- yes --> ANS[Answerer agent<br/>JSON: verdict, answer, quotes]
  ANS --> VER{Verifier<br/>deterministic}
  VER -- fail + reasons --> ANS
  VER -- ok --> AUD[Auditor agent<br/>different model family]
  AUD -- unsupported + issue --> ANS
  AUD -- supported --> OK[Verified]
  ANS -. 2 attempts exhausted .-> REV[Needs review<br/>best evidence shown]
  ORCH -. AI error / quota / budget .-> FB[Deterministic fallback<br/>extractive, labeled]
  OK --> BR[Briefer agent<br/>handoff note, id-checked]
  GAP --> BR
  REV --> BR
  FB --> BR
```

### Agents

| Agent | Kind | Responsibility |
|---|---|---|
| Planner | LLM (granite-4.0-h-micro) | Classifies each question and writes 1-3 keyword queries. JSON schema enforced. Fallback: keyword extraction |
| Retriever | Tool (no LLM) | Sentence-level passages, BM25 ranking, multi-query merge. Returns ids and scores into the trace |
| Retrieval gate | Code | If the best passage covers less than 40% of the question's idf-weighted terms, answers "Not covered" without any model call. If the model says "not covered" while coverage is 60% or more, forces one re-check |
| Answerer | LLM (granite-4.0-h-micro, then gemma-4, then gpt-oss-20b) | Returns `{verdict, answer, citations[{id, quote}]}` using only supplied passages |
| Verifier | Code | Citation ids must exist; each quote must be a verbatim substring of its passage; every number in the answer must appear in a verified quote; non-"not covered" verdicts need a citation. Failure reasons are fed back to the Answerer |
| Auditor | LLM (gpt-oss-20b, then granite) | An independent model judges whether the quotes justify the verdict and every claim. Rejections go back to the Answerer once |
| Briefer | LLM + code guard | Writes a 55-word handoff note. A guard rejects notes that mention verified ids or omit gap ids and substitutes a template |

### Data flow and state

`POST /api/run` accepts `{docs, questions, simulateOutage}` and streams newline-delimited JSON: `event` lines (agent, kind, message, timing, data) and a final `final` line with results and stats. No database; nothing is stored. Up to 3 questions are processed concurrently.

### Error handling

- **Schema validation and repair**: every LLM output is parsed tolerantly and validated against a JSON schema; one repair re-ask carries the validation error.
- **Model failover**: each agent has a chain of models; failures, timeouts (25 s) and rate limits move to the next model.
- **Call budget**: 40 model calls per run (typical run uses 16-25), protecting the free daily neuron quota.
- **Circuit breaker**: a quota error (daily neurons), budget exhaustion or 3 consecutive failures opens the breaker; remaining steps use the deterministic fallback, and the UI shows a degraded banner and `Fallback` labels. A "Simulate an AI outage" switch demonstrates this path.
- **Input limits**: 10 questions, 30,000 characters of documents, per-IP hourly cap (over the cap the run degrades instead of failing).
- **Honesty rules**: the fallback never invents a verdict; unverified drafts are labeled "Unverified draft" and escalated.

### Scalability notes

Stateless Pages Functions scale horizontally; cost is bounded per run by the call budget. Retrieval is in-memory BM25 per request, which suits a few hundred passages. For large knowledge bases, swap the Retriever for Vectorize or D1 FTS behind the same tool interface. Questions run with a concurrency of 3 and the stream shows progress immediately.

## Run it

```bash
npm install
npm test            # 19 unit/integration tests with a scripted mock of Workers AI
npm run build       # outputs dist/
npx wrangler pages dev dist --ai AI   # local functions (needs a Cloudflare login for the AI binding)
npm run deploy      # wrangler pages deploy (project: zyrelyx-evidence-desk)
node test/e2e.cjs https://zyrelyx-evidence-desk.pages.dev/ ./shots   # Playwright end-to-end run against a deployment
```

## Tech

Vanilla JS + Vite, Cloudflare Pages Functions, Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`, `@cf/openai/gpt-oss-20b`, `@cf/google/gemma-4-26b-a4b-it`), Node test runner, Playwright. No paid services; everything runs on free tiers.

## Limitations

- BM25 retrieval is lexical; paraphrased questions can miss passages (the gate then reports "Not covered", which is safe but incomplete).
- Small free-tier models vary between runs; the verifier and auditor exist for that reason, and a few rows may be escalated.
- The demo company, "Northwind Analytics", and its documents are fictional.

## AI use disclosure

The code, prompts and copy were written by an AI coding agent (Claude, Anthropic) under human direction during the hackathon window. The running application uses open-weight models served by Cloudflare Workers AI. Third-party components: Vite (MIT), Cloudflare Wrangler and Workers AI, Playwright (test only).

## Credits

Built by Ryan Wang with Claude.
