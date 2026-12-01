import { MODELS } from '../../lib/agents.js';
import { LIMITS } from '../../lib/orchestrator.js';

export async function onRequestGet({ env }) {
  return Response.json({ ok: true, aiBinding: !!env.AI, models: MODELS, limits: LIMITS });
}
