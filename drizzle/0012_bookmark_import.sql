ALTER TABLE `bookmarks` ADD `source` text DEFAULT 'x_api' NOT NULL;--> statement-breakpoint
ALTER TABLE `bookmarks` ADD `first_seen_at` integer;--> statement-breakpoint
ALTER TABLE `bookmarks` ADD `bookmarked_at` integer;--> statement-breakpoint
UPDATE `bookmarks` SET `first_seen_at` = COALESCE(
	(SELECT `observed_at` FROM `bookmark_observations` o WHERE o.`owner_id` = `bookmarks`.`owner_id` AND o.`post_id` = `bookmarks`.`post_id`),
	`synced_at`)
WHERE `first_seen_at` IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `import_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`format` text NOT NULL,
	`label` text,
	`fingerprint` text,
	`status` text DEFAULT 'running' NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`processed` integer DEFAULT 0 NOT NULL,
	`inserted` integer DEFAULT 0 NOT NULL,
	`upgraded` integer DEFAULT 0 NOT NULL,
	`unchanged` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`pending` integer DEFAULT 0 NOT NULL,
	`hydrated` integer DEFAULT 0 NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_import_runs_owner_started` ON `import_runs` (`owner_id`,`started_at`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `import_pending` (
	`owner_id` text NOT NULL,
	`post_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`bookmarked_at` integer,
	`run_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `post_id`)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_import_pending_owner_status` ON `import_pending` (`owner_id`,`status`);
