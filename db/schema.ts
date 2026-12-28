import { index, integer, primaryKey, sqliteTable, text, uniqueIndex, check } from 'drizzle-orm/sqlite-core';
import { desc, sql } from 'drizzle-orm';

export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(),
  username: text('username').notNull(),
  name: text('name').notNull(),
  profileImageUrl: text('profile_image_url'),
  connectedAt: integer('connected_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const bookmarks = sqliteTable(
  'bookmarks',
  {
    ownerId: text('owner_id').notNull(),
    postId: text('post_id').notNull(),
    authorId: text('author_id').notNull(),
    authorUsername: text('author_username').notNull(),
    authorName: text('author_name').notNull(),
    authorProfileImageUrl: text('author_profile_image_url'),
    text: text('text').notNull(),
    createdAt: text('created_at'),
    language: text('language'),
    entitiesJson: text('entities_json').notNull().default('{}'),
    metricsJson: text('metrics_json').notNull().default('{}'),
    syncedAt: integer('synced_at').notNull(),
    source: text('source').notNull().default('x_api'),
    firstSeenAt: integer('first_seen_at'),
    bookmarkedAt: integer('bookmarked_at'),
    textImported: integer('text_imported'),
    entitiesImported: integer('entities_imported'),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.postId] }),
    index('idx_bookmarks_owner_recent').on(table.ownerId, desc(table.createdAt), desc(table.syncedAt)),
    index('idx_bookmarks_owner_author_profile').on(
      table.ownerId,
      table.authorId,
      table.authorUsername,
      table.authorName,
      table.authorProfileImageUrl,
    ),
  ],
);

export const topics = sqliteTable(
  'topics',
  {
    ownerId: text('owner_id').notNull(),
    id: text('id').notNull(),
    label: text('label').notNull(),
    source: text('source').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.id] }),
    index('idx_topics_owner_label').on(table.ownerId, table.label),
  ],
);

export const bookmarkTopics = sqliteTable(
  'bookmark_topics',
  {
    ownerId: text('owner_id').notNull(),
    postId: text('post_id').notNull(),
    topicId: text('topic_id').notNull(),
    confidence: integer('confidence').notNull().default(100),
    evidence: text('evidence').notNull(),
    source: text('source').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.postId, table.topicId] }),
    index('idx_bookmark_topics_owner_topic').on(table.ownerId, table.topicId),
  ],
);

export const follows = sqliteTable(
  'follows',
  {
    ownerId: text('owner_id').notNull(),
    userId: text('user_id').notNull(),
    username: text('username').notNull(),
    name: text('name').notNull(),
    profileImageUrl: text('profile_image_url'),
    description: text('description'),
    syncedAt: integer('synced_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.userId] }),
    index('idx_follows_owner_username').on(table.ownerId, table.username),
  ],
);

export const scouts = sqliteTable(
  'scouts',
  {
    ownerId: text('owner_id').notNull(),
    postId: text('post_id').notNull(),
    authorUsername: text('author_username').notNull(),
    authorName: text('author_name').notNull(),
    text: text('text').notNull(),
    url: text('url'),
    topicId: text('topic_id'),
    topicLabel: text('topic_label').notNull(),
    reason: text('reason').notNull(),
    confidence: integer('confidence').notNull().default(70),
    scoutedAt: integer('scouted_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.postId] }),
    index('idx_scouts_owner_scouted').on(table.ownerId, table.scoutedAt),
  ],
);

export const feeds = sqliteTable(
  'feeds',
  {
    ownerId: text('owner_id').notNull(),
    host: text('host').notNull(),
    pageUrl: text('page_url').notNull(),
    feedsJson: text('feeds_json').notNull().default('[]'),
    status: text('status').notNull(),
    error: text('error'),
    probedAt: integer('probed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.host] }),
    index('idx_feeds_owner_status').on(table.ownerId, table.status),
  ],
);

export const shares = sqliteTable(
  'shares',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    name: text('name').notNull(),
    capsuleJson: text('capsule_json').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_shares_owner_created').on(table.ownerId, table.createdAt),
  ],
);

export const oauthPending = sqliteTable('oauth_pending', {
  state: text('state').primaryKey(),
  verifier: text('verifier').notNull(),
  returnPath: text('return_path'),
  createdAt: integer('created_at').notNull(),
});

export const bridgeRequests = sqliteTable('bridge_requests', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [index('idx_bridge_requests_owner_created').on(table.ownerId, table.createdAt)]);

export const trajectories = sqliteTable('trajectories', {
  ownerId: text('owner_id').notNull(),
  id: text('id').notNull(),
  name: text('name').notNull(),
  question: text('question').notNull(),
  stepsJson: text('steps_json').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.ownerId, table.id] }),
  index('idx_trajectories_owner_created').on(table.ownerId, table.createdAt),
]);

export const researchCards = sqliteTable('research_cards', {
  ownerId: text('owner_id').notNull(),
  id: text('id').notNull(),
  cardJson: text('card_json').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [primaryKey({ columns: [table.ownerId, table.id] }), index('idx_research_cards_owner_created').on(table.ownerId, table.createdAt)]);

export const researchRequests = sqliteTable('research_requests', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  kind: text('kind').notNull(),
  createdAt: integer('created_at').notNull(),
}, (table) => [index('idx_research_requests_owner_kind_created').on(table.ownerId, table.kind, table.createdAt)]);

export const xSessions = sqliteTable(
  'x_sessions',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    payload: text('payload').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_x_sessions_owner').on(table.ownerId)],
);

export const bookmarkObservations = sqliteTable('bookmark_observations', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  ownerId: text('owner_id').notNull(),
  postId: text('post_id').notNull(),
  observedAt: integer('observed_at').notNull(),
}, (table) => [
  uniqueIndex('idx_observations_owner_post').on(table.ownerId, table.postId),
  index('idx_observations_owner_sequence').on(table.ownerId, table.sequence),
]);

export const bookmarkSyncState = sqliteTable('bookmark_sync_state', {
  ownerId: text('owner_id').primaryKey(),
  nextPollAt: integer('next_poll_at').notNull().default(0),
  leaseUntil: integer('lease_until').notNull().default(0),
  failures: integer('failures').notNull().default(0),
  lastStartedAt: integer('last_started_at'),
  lastSucceededAt: integer('last_succeeded_at'),
  status: text('status').notNull().default('waiting'),
  fetched: integer('fetched').notNull().default(0),
  continuation: text('continuation'),
  backfillCompletedAt: integer('backfill_completed_at'),
});

export const importRuns = sqliteTable('import_runs', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  format: text('format').notNull(),
  label: text('label'),
  fingerprint: text('fingerprint'),
  status: text('status').notNull().default('running'),
  total: integer('total').notNull().default(0),
  processed: integer('processed').notNull().default(0),
  inserted: integer('inserted').notNull().default(0),
  upgraded: integer('upgraded').notNull().default(0),
  unchanged: integer('unchanged').notNull().default(0),
  skipped: integer('skipped').notNull().default(0),
  pending: integer('pending').notNull().default(0),
  hydrated: integer('hydrated').notNull().default(0),
  error: text('error'),
  startedAt: integer('started_at').notNull(),
  finishedAt: integer('finished_at'),
}, (table) => [index('idx_import_runs_owner_started').on(table.ownerId, table.startedAt)]);

export const importHydrationCooldowns = sqliteTable('import_hydration_cooldowns', {
  ownerId: text('owner_id').primaryKey().notNull(),
  retryAt: integer('retry_at').notNull(),
});

export const importPending = sqliteTable('import_pending', {
  ownerId: text('owner_id').notNull(),
  postId: text('post_id').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  ambiguousAttempts: integer('ambiguous_attempts').notNull().default(0),
  lastError: text('last_error'),
  bookmarkedAt: integer('bookmarked_at'),
  runId: text('run_id').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.ownerId, table.postId] }),
  index('idx_import_pending_owner_status').on(table.ownerId, table.status),
]);

export const backgroundHealth = sqliteTable('background_health', {
  id: integer('id').primaryKey(),
  heartbeatAt: integer('heartbeat_at').notNull(),
}, (table) => [check('background_health_singleton', sql`${table.id} = 1`)]);

export const deletedOwners = sqliteTable('deleted_owners', {
  ownerId: text('owner_id').primaryKey(),
  deletedAt: integer('deleted_at').notNull(),
});

export const EXPIRE_SESSIONS_HTTPS_COOKIE_CUTOVER = 'expire_sessions_https_cookie_cutover';

export const SCHEMA_EVENTS_CREATE_SQL = `CREATE TABLE IF NOT EXISTS schema_events (
  id TEXT PRIMARY KEY NOT NULL,
  applied_at INTEGER NOT NULL
)`;

export const EXPIRE_UNPREFIXED_CUTOVER_UPDATE_SQL =
  `UPDATE x_sessions SET expires_at = 0 WHERE NOT EXISTS (
    SELECT 1 FROM schema_events WHERE id = '${EXPIRE_SESSIONS_HTTPS_COOKIE_CUTOVER}'
  )`;

export const EXPIRE_UNPREFIXED_CUTOVER_INSERT_SQL =
  `INSERT OR IGNORE INTO schema_events (id, applied_at) VALUES ('${EXPIRE_SESSIONS_HTTPS_COOKIE_CUTOVER}', ?)`;

export const schemaEvents = sqliteTable('schema_events', {
  id: text('id').primaryKey(),
  appliedAt: integer('applied_at').notNull(),
});

export const pendingGrants = sqliteTable('pending_grants', {
  id: text('id').primaryKey(),
  payload: text('payload').notNull(),
  ownerId: text('owner_id'),
  createdAt: integer('created_at').notNull(),
});
