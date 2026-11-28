const topAuthors = `SELECT author_id, COUNT(*) AS bookmark_count
  FROM bookmarks WHERE owner_id = ?
  GROUP BY author_id ORDER BY bookmark_count DESC, author_id LIMIT ?`;

export const graphFollows = `SELECT user_id, username, name, profile_image_url, description
  FROM follows WHERE owner_id = ?
  ORDER BY username COLLATE NOCASE, user_id LIMIT ?`;

export const graphAuthors = `WITH ranked AS (${topAuthors})
  SELECT r.author_id, b.author_username, b.author_name, b.author_profile_image_url, r.bookmark_count
  FROM ranked r JOIN bookmarks b ON b.rowid = (
    SELECT latest.rowid FROM bookmarks latest
    WHERE latest.owner_id = ? AND latest.author_id = r.author_id
    ORDER BY latest.synced_at DESC, latest.post_id DESC LIMIT 1
  )
  ORDER BY r.bookmark_count DESC, r.author_id`;

export const graphAuthorAffinities = `WITH ranked AS (${topAuthors}), followed AS (${graphFollows}),
  visible AS (SELECT author_id FROM ranked UNION SELECT user_id FROM followed),
  author_topics AS (
    SELECT DISTINCT b.author_id, bt.topic_id
    FROM visible v
    JOIN bookmarks b ON b.author_id = v.author_id AND b.owner_id = ?
    JOIN bookmark_topics bt ON bt.owner_id = b.owner_id AND bt.post_id = b.post_id
  )
  SELECT a.author_id AS first_author_id, b.author_id AS second_author_id, COUNT(*) AS shared_topics
  FROM author_topics a JOIN author_topics b ON b.topic_id = a.topic_id AND b.author_id > a.author_id
  GROUP BY a.author_id, b.author_id
  ORDER BY shared_topics DESC, a.author_id, b.author_id LIMIT ?`;
