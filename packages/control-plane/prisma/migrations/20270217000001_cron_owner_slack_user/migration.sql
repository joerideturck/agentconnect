-- Qai fork only (not upstream): the Slack person an agent saved a cron for, whose own model sign-in its runs use.
-- On an upgrade that drops this patch: ALTER TABLE "cron_def" DROP COLUMN "ownerSlackUserId"; and delete this row from _prisma_migrations.
ALTER TABLE "cron_def" ADD COLUMN "ownerSlackUserId" TEXT;
