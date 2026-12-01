export async function onRequestPost({ request, env }) {
  const { model, schema } = await request.json();
  const t = Date.now();
  const body = { messages: [{ role: 'system', content: 'Return only JSON.' }, { role: 'user', content: 'Give verdict "yes" for: is the sky blue? JSON: {"verdict":"yes|no","answer":"short"}' }], max_tokens: 200, temperature: 0 };
  if (schema) body.response_format = { type: 'json_schema', json_schema: { type: 'object', properties: { verdict: { type: 'string' }, answer: { type: 'string' } }, required: ['verdict', 'answer'] } };
  try {
    const r = await env.AI.run(model, body);
    return Response.json({ ms: Date.now() - t, r });
  } catch (e) { return Response.json({ err: String(e), ms: Date.now() - t }); }
}
