ALTER TABLE `bookmarks` ADD `text_imported` integer;--> statement-breakpoint
ALTER TABLE `bookmarks` ADD `entities_imported` integer;--> statement-breakpoint
UPDATE `bookmarks` SET `text_imported` = 1, `entities_imported` = 1 WHERE `source` IN ('archive', 'capture');
