# gratis-scrapper

Checks Marktplaats for new **free** listings in every category within 12 km of 1335GE and posts them to a Telegram channel.

- `src/main.js` runs one check: all top-level categories (jobs, services, messages and holidays are skipped), €0 search, only `FREE` listings (not "Bieden vanaf €0").
- `db.json` remembers listings already seen. The first run only fills it and sends nothing.
- GitHub Actions runs it (`.github/workflows/run-task.yml`), started every 10 min by cron-job.org calling the `workflow_dispatch` API. The hourly GitHub cron is only a backup.

Secrets: `BOT_API` (Telegram bot token) and `CHAT_ID` (channel id, e.g. `-100…` or `@channelname`). The bot must be an admin of the channel.

Run locally: put `BOT_API=…` and `CHAT_ID=…` in `.env`, then `node src/main.js`.
