import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FALLBACK_RETRY_COOLDOWN_MS, HYDRATE_BATCH, hydratePosts } from './x-posts.ts';

function payload(ids: string[], missing: string[] = []) {
  return {
    data: ids.filter((postId) => !missing.includes(postId)).map((postId) => ({ id: postId, text: 'text ' + postId, author_id: '9' })),
    includes: { users: [{ id: '9', username: 'ada', name: 'Ada' }] },
    errors: missing.map((postId) => ({ resource_id: postId, value: postId, title: 'Not Found Error' })),
  };
}

describe('hydratePosts', () => {
  it('requests ids in batches of 100 with the bearer token and maps rows as x_api', async () => {
    const urls: string[] = [];
    const tokens: string[] = [];
    const ids = Array.from({ length: 250 }, (_, index) => String(5000 + index));
    const fetchImpl = (async (input: URL, init: RequestInit) => {
      urls.push(String(input));
      tokens.push(String((init.headers as Record<string, string>).Authorization));
      return Response.json(payload(new URL(String(input)).searchParams.get('ids')!.split(',')));
    }) as unknown as typeof fetch;
    const result = await hydratePosts({ accessToken: 'tok', postIds: ids, fetchImpl });
    assert.equal(HYDRATE_BATCH, 100);
    assert.equal(urls.length, 3);
    assert.deepEqual(urls.map((url) => new URL(url).searchParams.get('ids')!.split(',').length), [100, 100, 50]);
    assert.ok(urls.every((url) => url.startsWith('https://api.x.com/2/tweets?')));
    assert.deepEqual([...new Set(tokens)], ['Bearer tok']);
    assert.equal(result.rows.length, 250);
    assert.equal(result.rows[0].source, 'x_api');
    assert.equal(result.rows[0].authorUsername, 'ada');
    assert.deepEqual(result.remaining, []);
    assert.equal(result.error, undefined);
  });

  it('reports posts X could not find as missing', async () => {
    const fetchImpl = (async (input: URL) => Response.json(
      payload(new URL(String(input)).searchParams.get('ids')!.split(','), ['2']),
    )) as unknown as typeof fetch;
    const result = await hydratePosts({ accessToken: 'tok', postIds: ['1', '2', '3'], fetchImpl });
    assert.deepEqual(result.rows.map((row) => row.postId), ['1', '3']);
    assert.deepEqual(result.missing, ['2']);
  });

  it('stops on a rate limit, keeps earlier rows, and returns the unprocessed ids without leaking the token', async () => {
    let calls = 0;
    const fetchImpl = (async (input: URL) => {
      calls += 1;
      if (calls === 2) return new Response('{}', { status: 429, headers: { 'Retry-After': '30' } });
      return Response.json(payload(new URL(String(input)).searchParams.get('ids')!.split(',')));
    }) as unknown as typeof fetch;
    const ids = Array.from({ length: 150 }, (_, index) => String(9000 + index));
    const result = await hydratePosts({ accessToken: 'secret-token', postIds: ids, fetchImpl });
    assert.equal(result.rows.length, 100);
    assert.equal(result.error, 'x_429');
    assert.deepEqual(result.remaining, ids.slice(100));
    assert.equal(JSON.stringify(result).includes('secret-token'), false);
  });

  it('reports network failures as a plain error code', async () => {
    const fetchImpl = (async () => { throw new TypeError('offline'); }) as unknown as typeof fetch;
    const result = await hydratePosts({ accessToken: 'tok', postIds: ['1'], fetchImpl });
    assert.equal(result.error, 'network_error');
    assert.deepEqual(result.remaining, ['1']);
  });

  it('keeps ids X neither returned nor reported as errors out of the missing list', async () => {
    const fetchImpl = (async () => Response.json({
      data: [{ id: '1', text: 'one', author_id: '9' }],
      errors: [{ resource_id: '2', value: '2', title: 'Not Found Error' }],
    })) as unknown as typeof fetch;
    const result = await hydratePosts({ accessToken: 'tok', postIds: ['1', '2', '3'], fetchImpl });
    assert.deepEqual(result.missing, ['2']);
    assert.deepEqual(result.ambiguous, ['3']);
  });

  it('marks only definitive lookup errors as missing', async () => {
    const result = await hydratePosts({
      accessToken: 'test-token',
      postIds: ['1', '2', '3', '4', '5'],
      fetchImpl: async () => Response.json({
        errors: [
          { resource_id: '1', title: 'Authorization Error' },
          { value: '1', type: 'https://api.x.com/2/problems/resource-not-found' },
          { resource_id: '1', title: 'Authorization Error' },
          { resource_id: '2', title: 'Authorization Error' },
          { value: '3', title: 'Not Found Error' },
        ],
        data: [{ id: '5', text: 'Found post' }],
      }),
    });
    assert.deepEqual(result.missing, ['1', '3']);
    assert.deepEqual(result.deferred, ['2']);
    assert.deepEqual(result.ambiguous, ['4']);
    assert.deepEqual(result.rows.map((row) => row.postId), ['5']);
    assert.deepEqual(result.remaining, []);
  });

  it('uses a bounded fallback cooldown when a 429 has no future retry time', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch;
    const before = Date.now();
    const result = await hydratePosts({ accessToken: 'token', postIds: ['1'], fetchImpl });
    assert.equal(result.error, 'x_429');
    assert.ok(result.retryAt && result.retryAt >= before + FALLBACK_RETRY_COOLDOWN_MS);
    assert.ok(result.retryAt! <= Date.now() + FALLBACK_RETRY_COOLDOWN_MS);
  });

  it('treats an unexpected success body as a hydration error instead of throwing', async () => {
    const fetchImpl = (async () => Response.json({ data: {} })) as unknown as typeof fetch;
    const result = await hydratePosts({ accessToken: 'token', postIds: ['1'], fetchImpl });
    assert.equal(result.error, 'network_error');
    assert.deepEqual(result.remaining, ['1']);
    assert.deepEqual(result.rows, []);
  });

  it('keeps earlier batches when a later success body has malformed errors', async () => {
    let calls = 0;
    const fetchImpl = (async (input: URL) => {
      calls += 1;
      if (calls === 2) return Response.json({ errors: {} });
      return Response.json(payload(new URL(String(input)).searchParams.get('ids')!.split(',')));
    }) as unknown as typeof fetch;
    const ids = Array.from({ length: 150 }, (_, index) => String(9100 + index));
    const result = await hydratePosts({ accessToken: 'token', postIds: ids, fetchImpl });
    assert.equal(result.rows.length, 100);
    assert.equal(result.error, 'network_error');
    assert.deepEqual(result.remaining, ids.slice(100));
  });
});
