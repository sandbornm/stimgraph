const bookmarkOrder = 'created_at DESC, synced_at DESC, post_id ASC';

export const visibleBookmarksSql = `
  SELECT post_id, author_username, author_name, text, created_at
  FROM bookmarks WHERE owner_id = ?
  ORDER BY ${bookmarkOrder} LIMIT ?
`;

export const visibleBookmarkTopicsSql = `
  SELECT bt.post_id, bt.topic_id, t.label
  FROM bookmark_topics bt
  JOIN topics t ON t.owner_id = bt.owner_id AND t.id = bt.topic_id
  WHERE bt.owner_id = ? AND bt.post_id IN (
    SELECT post_id FROM bookmarks WHERE owner_id = ?
    ORDER BY ${bookmarkOrder} LIMIT ?
  )
  ORDER BY bt.confidence DESC, bt.post_id ASC, bt.topic_id ASC
`;
