import type { StoredBookmark } from '@/db/storage';
import { XRequestError, retryTime } from './x-errors';
import { mapPosts, type XPostsResponse } from './x-post-map';

export type BookmarkPage = {
  bookmarks: StoredBookmark[];
  page: number;
  fetched: number;
  hasMore: boolean;
  nextToken?: string;
};

export async function* iterateXBookmarks({
  accessToken,
  userId,
  limit,
  startToken,
  pageSize = 100,
}: {
  accessToken: string;
  userId: string;
  limit: number;
  startToken?: string;
  pageSize?: number;
}): AsyncGenerator<BookmarkPage> {
  let paginationToken: string | undefined = startToken;
  let fetched = 0;
  let page = 0;

  while (fetched < limit) {
    const url = new URL(`https://api.x.com/2/users/${userId}/bookmarks`);
    url.searchParams.set('max_results', String(Math.max(1, Math.min(100, pageSize, limit - fetched))));
    url.searchParams.set('tweet.fields', 'id,text,author_id,created_at,lang,entities,public_metrics');
    url.searchParams.set('expansions', 'author_id');
    url.searchParams.set('user.fields', 'id,name,username,profile_image_url');
    if (paginationToken) url.searchParams.set('pagination_token', paginationToken);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new XRequestError(response.status, retryTime(response));
    }

    const payload = (await response.json()) as XPostsResponse;
    const bookmarks = mapPosts(payload);
    fetched += bookmarks.length;
    page += 1;
    paginationToken = payload.meta?.next_token;
    yield {
      bookmarks,
      page,
      fetched,
      hasMore: Boolean(paginationToken),
      nextToken: paginationToken,
    };
    if (!paginationToken || bookmarks.length === 0) break;
  }
}

export async function fetchXBookmarks({
  accessToken,
  userId,
  limit,
}: {
  accessToken: string;
  userId: string;
  limit: number;
}): Promise<{ bookmarks: StoredBookmark[]; hasMore: boolean }> {
  const bookmarks: StoredBookmark[] = [];
  let hasMore = false;
  for await (const page of iterateXBookmarks({ accessToken, userId, limit })) {
    bookmarks.push(...page.bookmarks);
    hasMore = page.hasMore;
  }
  return { bookmarks, hasMore };
}
