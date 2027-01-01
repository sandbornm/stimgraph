import { appendFileSync, readFileSync } from 'node:fs';
if (process.env.X_CLIENT_ID !== 'stimgraph-local-test' || !process.env.STIMGRAPH_TEST_SCENARIO) {
  throw new Error('Mock provider requires the isolated test environment.');
}
const original = globalThis.fetch;
let refreshTokenRevoked = false;
function revokeBody(body) {
  if (typeof body === 'string') return new URLSearchParams(body);
  if (body instanceof URLSearchParams) return body;
  return new URLSearchParams();
}
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'api.x.com') {
    const scenario = JSON.parse(readFileSync(process.env.STIMGRAPH_TEST_SCENARIO, 'utf8'));
    if (url.pathname === '/2/oauth2/revoke') {
      if (scenario.revokeFailure) return Response.json({}, { status: scenario.revokeFailure });
      const hint = revokeBody(init?.body).get('token_type_hint');
      if (hint === 'refresh_token') refreshTokenRevoked = true;
      if (hint === 'access_token' && refreshTokenRevoked) return Response.json({ error: 'invalid_token' }, { status: 400 });
      return Response.json({ revoked: true });
    }
    if (url.pathname === '/2/oauth2/token') {
      if (scenario.refreshFailure) return Response.json({}, { status: scenario.refreshFailure });
      return Response.json({ access_token: 'inert-refreshed', refresh_token: 'inert-rotated', expires_in: 7200 });
    }
    if (url.pathname === '/2/tweets') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      if (scenario.lookupLog) appendFileSync(scenario.lookupLog, JSON.stringify(ids) + '\n');
      if (scenario.lookupFailure) return Response.json({}, { status: scenario.lookupFailure, headers: { 'Retry-After': '120' } });
      if (scenario.lookupDelay) await new Promise((done) => setTimeout(done, scenario.lookupDelay));
      if (scenario.deferLookups) {
        return Response.json({ errors: ids.map((postId) => ({ resource_id: postId, type: 'https://api.twitter.com/2/problems/usage-capped' })) });
      }
      const known = ids.filter((postId) => Number(postId) >= 900000 && Number(postId) < 900600);
      return Response.json({
        data: known.map((postId) => ({ id: postId, text: `Hydrated post ${postId}`, author_id: 'fixture-author', created_at: '2021-02-03T04:05:06.000Z' })),
        includes: { users: [{ id: 'fixture-author', username: 'fixture', name: 'Fixture' }] },
        errors: ids.filter((postId) => !known.includes(postId) && postId !== scenario.omitLookupId).map((postId) => ({ resource_id: postId, value: postId, type: postId === '900700' ? 'https://api.twitter.com/2/problems/usage-capped' : 'https://api.twitter.com/2/problems/resource-not-found' })),
      });
    }
    if (scenario.failure) return Response.json({}, { status: scenario.failure, headers: { 'Retry-After': '900' } });
    const size = Number(url.searchParams.get('max_results'));
    const offset = Number(url.searchParams.get('pagination_token') ?? 0);
    return Response.json({ data: Array.from({ length: Math.max(0, Math.min(size, scenario.count - offset)) }, (_, i) => ({
      id: String(scenario.count - offset - i), text: `Synthetic bookmark ${scenario.count - offset - i}`, author_id: 'fixture-author', created_at: '2020-01-01T00:00:00Z',
    })), includes: { users: [{ id: 'fixture-author', username: 'fixture', name: 'Fixture' }] },
    meta: { next_token: offset + size < scenario.count ? String(offset + size) : undefined } });
  }
  if (url.hostname === 'api.typesafe.ai') {
    const body = JSON.parse(init.body);
    const id = Number(String(body.state.post).match(/(\d+)$/)?.[1] ?? 0);
    const choice = id % 2 === 0 ? 'code' : 'other';
    return Response.json({ model: 'jev-test', answers: { topic: { type: 'choice', choice, confidence: choice === 'code' ? 0.9 : 0.3,
      probabilities: { [choice]: 1 } } }, usage: { input_tokens: 100, output_tokens: 10 } });
  }
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Test blocked an unexpected network destination.');
  return original(input, init);
};
