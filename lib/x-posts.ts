import { XRequestError, retryTime } from './x-errors.ts';
import { mapPosts, type XPostsResponse } from './x-post-map.ts';
import type { ImportRow } from './manual-import.ts';

export const HYDRATE_BATCH = 100;

export type HydrationResult = {
  rows: ImportRow[];
  missing: string[];
  ambiguous: string[];
  remaining: string[];
  error?: string;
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
      if (!response.ok) throw new XRequestError(response.status, retryTime(response));
      payload = (await response.json()) as XPostsResponse;
    } catch (error) {
      const label = error instanceof XRequestError ? `x_${error.status}` : 'network_error';
      return { rows, missing, ambiguous, remaining: postIds.slice(index), error: label };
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
    const reported = new Set((payload.errors ?? []).flatMap((entry) => [entry.resource_id, entry.value].filter((value): value is string => Boolean(value))));
    for (const postId of batch) {
      if (found.has(postId)) continue;
      if (reported.has(postId)) missing.push(postId);
      else ambiguous.push(postId);
    }
  }
  return { rows, missing, ambiguous, remaining: [] };
}
