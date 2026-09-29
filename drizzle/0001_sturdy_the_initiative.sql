ALTER TABLE `telegram_updates` ADD `payload` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `reply` text;--> statement-breakpoint
ALTER TABLE `telegram_updates` ADD `attempts` integer DEFAULT 0 NOT NULL;