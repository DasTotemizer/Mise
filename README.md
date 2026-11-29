# Mise

A self-hosted kitchen app for one household. It runs on your own server (built for Unraid) and installs on Android phones as an app that keeps working offline.

- **Stock**: what's in the fridge, freezer and cupboards, with use-by dates, freezing rules, open packs and barcode scanning (Open Food Facts).
- **Shopping**: a shared list that updates live between phones, a trip mode, receipts read by Paperless-ngx, price history and a monthly food budget.
- **Recipes**: paste or import from a web page, cooking mode with timers that keeps the screen on, and "what can I make with what I have".
- **Meal planning**: a weekly plan, routines, batch cooking, and Holiday Mode.
- **Home Assistant**: sensors, the shopping list as a to-do list, voice answers and "near the shop" reminders.

## Install

1. [Install on Unraid](docs/install-unraid.md), or anywhere with Docker using `docker-compose.yml`.
2. Open Mise in Chrome on your phone, create the household, then choose **Add to Home screen**.
3. Optional: [Paperless-ngx for receipts](docs/paperless.md) and [Home Assistant](docs/home-assistant.md).
4. Read [Backups and updates](docs/backups.md).

## Development

Needs Node 22, pnpm 10 and PostgreSQL 16.

```sh
pnpm install
pnpm dev                 # server on :3000, phone app on :5173
pnpm typecheck
pnpm test                # server tests use the mise_test database
pnpm build && pnpm e2e   # end-to-end tests on an emulated Pixel 7
pytest                   # Home Assistant integration tests
```

Layout: `apps/server` (Fastify, Drizzle, Postgres), `apps/web` (React PWA with an offline outbox in IndexedDB), `packages/shared` (domain rules shared by both), `custom_components/mise` (Home Assistant integration).
