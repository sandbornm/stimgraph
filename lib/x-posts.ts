import { XRequestError, retryTime } from './x-errors.ts';
import { mapPosts, type XPostsResponse } from './x-post-map.ts';
import type { ImportRow } from './manual-import.ts';

export const HYDRATE_BATCH = 100;
export const FALLBACK_RETRY_COOLDOWN_MS = 60_000;

export type HydrationResult = {
  rows: ImportRow[];
  missing: string[];
  deferred: string[];
  ambiguous: string[];
  remaining: string[];
  error?: string;
  retryAt?: number;
};

export async function hydratePosts({
  accessToken,
  postIds,
  fetchImpl = fetch,
}: {
  accessToken: string;
  postIds: string[];
  fetchImpl?: typeof fetch;
}): Promise<HydrationResult> {
  const rows: ImportRow[] = [];
  const missing: string[] = [];
  const deferred: string[] = [];
  const ambiguous: string[] = [];
  for (let index = 0; index < postIds.length; index += HYDRATE_BATCH) {
    const batch = postIds.slice(index, index + HYDRATE_BATCH);
    const url = new URL('https://api.x.com/2/tweets');
    url.searchParams.set('ids', batch.join(','));
    url.searchParams.set('tweet.fields', 'id,text,author_id,created_at,lang,entities,public_metrics');
    url.searchParams.set('expansions', 'author_id');
    url.searchParams.set('user.fields', 'id,name,username,profile_image_url');
    let payload: XPostsResponse;
    try {
      const response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const now = Date.now();
        const retryAt = retryTime(response, now);
        throw new XRequestError(response.status, retryAt > now ? retryAt : 0);
      }
      payload = (await response.json()) as XPostsResponse;
      if (payload.data !== undefined && !Array.isArray(payload.data)) throw new Error('unexpected X response');
    } catch (error) {
      const label = error instanceof XRequestError ? `x_${error.status}` : 'network_error';
      const retryable = error instanceof XRequestError && (error.status === 429 || error.status >= 500);
      const retry = retryable
        ? { retryAt: error.retryAt > Date.now() ? error.retryAt : Date.now() + FALLBACK_RETRY_COOLDOWN_MS } : {};
      return { rows, missing, deferred, ambiguous, remaining: postIds.slice(index), error: label, ...retry };
    }
    const found = new Set<string>();
    for (const post of mapPosts(payload)) {
      found.add(post.postId);
      rows.push({
        postId: post.postId,
        authorId: post.authorId,
        authorUsername: post.authorUsername,
        authorName: post.authorName,
        authorProfileImageUrl: post.authorProfileImageUrl,
        text: post.text,
        createdAt: post.createdAt,
        language: post.language,
        entities: post.entities,
        metrics: post.metrics,
        hashtags: post.hashtags,
        source: 'x_api',
      });
    }
    const reported = new Map<string, boolean>();
    for (const entry of payload.errors ?? []) {
      const notFound = /resource-not-found/i.test(entry.type ?? '') || /^not found/i.test(entry.title ?? '');
      for (const id of [entry.resource_id, entry.value]) {
        if (id) reported.set(id, notFound || reported.get(id) === true);
      }
    }
    for (const postId of batch) {
      if (found.has(postId)) continue;
      if (reported.get(postId)) missing.push(postId);
      else if (reported.has(postId)) deferred.push(postId);
      else ambiguous.push(postId);
    }
  }
  return { rows, missing, deferred, ambiguous, remaining: [] };
}
