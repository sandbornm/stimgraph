import type { StoredBookmark } from '@/db/storage';

export type XPost = {
  id: string;
  text: string;
  author_id?: string;
  created_at?: string;
  lang?: string;
  entities?: {
    hashtags?: Array<{ tag: string }>;
    mentions?: Array<{ username: string; id?: string }>;
    urls?: Array<{ expanded_url?: string; unwound_url?: string; display_url?: string }>;
  };
  public_metrics?: Record<string, number>;
};

export type XUser = {
  id: string;
  username: string;
  name: string;
  profile_image_url?: string;
};

export type XPostsResponse = {
  data?: XPost[];
  includes?: { users?: XUser[] };
  errors?: Array<{ value?: string; resource_id?: string; type?: string; title?: string; detail?: string }>;
  meta?: { next_token?: string; result_count?: number };
};

export function mapPosts(payload: XPostsResponse): StoredBookmark[] {
  const users = new Map((payload.includes?.users ?? []).map((user) => [user.id, user]));
  return (payload.data ?? []).map((post) => {
    const author = users.get(post.author_id ?? '');
    return {
      postId: post.id,
      authorId: author?.id ?? post.author_id ?? 'unknown',
      authorUsername: author?.username ?? 'unknown',
      authorName: author?.name ?? 'Unknown author',
      authorProfileImageUrl: author?.profile_image_url,
      text: post.text,
      createdAt: post.created_at,
      language: post.lang,
      entities: post.entities ?? {},
      metrics: post.public_metrics ?? {},
      hashtags: [...new Set((post.entities?.hashtags ?? []).map((item) => item.tag.trim()).filter(Boolean))],
    };
  });
}
