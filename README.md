<p align="center">
  <img src="./apps/web/src/assets/brand-logo.png" alt="SubTracker Logo" width="112" />
</p>

<h1 align="center">SubTracker</h1>

<p align="center">
  Manage subscriptions, renewal reminders, budgets, logos, and Wallos migrations in one self-hosted dashboard.
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/Smile-QWQ/SubTracker?style=flat-square" alt="GitHub release" />
  <img src="https://img.shields.io/github/stars/Smile-QWQ/SubTracker?style=flat-square" alt="GitHub stars" />
  <img src="https://img.shields.io/badge/License-GPLv3-blue.svg?style=flat-square" alt="License: GPL v3" />
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="#local-development">Local development</a> ·
  <a href="#deployment">Deployment</a> ·
  <a href="./DEPLOYMENT.md">Deployment guide</a> ·
  <a href="https://github.com/Smile-QWQ/SubTracker/releases">Releases</a>
</p>

> The current `main` branch ships with **Docker / Docker Compose** deployment. If you need **Cloudflare Worker serverless deployment**, use the [`lite`](https://github.com/Smile-QWQ/SubTracker/tree/lite) branch, where the Worker-specific workflows, deployment notes, and runtime adaptations are maintained.

## Quick Start

### Deploy with the install script

```bash
curl -fsSL https://raw.githubusercontent.com/Smile-QWQ/SubTracker/main/scripts/install.sh | bash
```

- **Full mode** is recommended for most users.
- The installer now asks you to choose **Simplified Chinese** or **English** at the start. You can still force it with `--lang zh` or `--lang en`.
- Release artifacts support both **x86** and **ARM**.
- See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the full deployment flow.

### Run locally

For a new workspace with the default development database, run these commands from the repository root. For custom settings, see the manual steps below.

```bash
npm ci
npm run setup:local
npm run dev
```

Default addresses:

- Web: `http://127.0.0.1:5173`
- API: `http://127.0.0.1:3001`

Default credentials:

- Username: `admin`
- Password: `admin`

## Screenshots

### Dashboard

![Dashboard](./screenshot/仪表盘.png)

### More views

| Subscriptions | Spending |
| --- | --- |
| ![Subscriptions](./screenshot/订阅管理.png) | ![Spending](./screenshot/费用统计.png) |

| AI recognition | Wallos import |
| --- | --- |
| ![AI recognition](./screenshot/AI识别.png) | ![Wallos import](./screenshot/导入Wallos.png) |

## Features

- **Subscription management**: create, edit, renew, pause, disable, and restore subscriptions; review renewal history; and manage larger collections with tags, multi-tag filtering, custom ordering, search, bulk status updates, and bulk deletion.
- **Reminder rules**: define reminders before renewal, on the renewal day, and after expiration with the `days&time;` format; override defaults per subscription; and preview the resulting trigger schedule before saving.
- **Statistics and budgets**: normalize multi-currency subscriptions into a base currency, track spending totals and trends, inspect tag and status breakdowns, review the next 30 days of renewals, compare auto-renew ratios, and configure monthly, yearly, or per-tag budgets.
- **AI assistance**: extract subscription details from text or images into the form, and generate an AI summary on the statistics page.
- **Calendar and overview**: view subscriptions in a calendar, track upcoming renewals from a dedicated list, and use the dashboard for a consolidated overview.
- **Notifications**: send reminders through Webhook, SMTP / Resend email, PushPlus, Telegram Bot, ServerChan, Gotify, Bark, NotifyX, and Apprise.
- **Logos and assets**: upload logos, reuse saved local logos, search online, and preserve or match logos during Wallos ZIP imports when possible.
- **Backup and migration**: import Wallos JSON, SQLite, and ZIP backups, and export, inspect, import, or restore native SubTracker ZIP backups.
- **Multi-currency tools**: maintain exchange-rate data, convert values into the base currency, and use the built-in currency converter.
- **Login and session controls** include remembered sessions, default-password change reminders, and rate limiting after repeated login failures. If the browser blocks persistent storage, a remembered login falls back to tab storage. If both are blocked, refreshing the page ends the session. A message after login indicates which fallback was used.
- **Interface**: support Simplified Chinese and English, light, dark, and system themes, with a sticky desktop sidebar and independently scrollable content.

## Renewals and payment history

Renewals follow calendar days in the application timezone. A monthly cycle starting on January 31 advances to February 28 and then March 28 in a non-leap year. Daylight saving changes do not add a billing cycle.

Advancing the due date and recording the payment share a transaction. If another tab or a background job changed the subscription first, check the updated date and payment history before retrying. A batch clears successful selections so you can retry the failed items.

Base-currency payments need no rate lookup. Foreign payments in a batch share one snapshot. A failed refresh retains the last valid snapshot and marks it stale. If a quote is missing, manual renewal explains the failure and automatic renewal leaves that due date untouched for a later scan. Other subscriptions can still renew. Details show the remaining value in its original currency. Each payment stores the quoted rate separately from the converted amount rounded to two decimals.

Custom rate providers must return a `rates` object with uppercase currency codes, positive finite values and at least one foreign currency. Any declared `base` or `base_code` must match the request. The base rate is optional and must equal 1 if supplied. The converter supports extra codes such as USDT. Subscriptions and the base currency setting use three-letter codes.

API clients can send an `expected` object containing the full `nextRenewalDate` and `updatedAt` timestamps from the displayed subscription. For batches, send an `expected` array with one entry per selected ID and include its `id`. Older clients can omit this field. In that case the server can only detect concurrent changes made after it reads the subscription. Check payment history before retrying a timed-out request.

## Importing from Wallos

Select a file and the source timezone, then generate a preview. Changing either selection clears the preview. Each preview can be committed once within 15 minutes. If the database rolls back, you can retry the same preview until it expires. Starting a fresh import of the same file can create duplicate subscriptions.

Tags, subscriptions, tag links and list order commit together. A shared ZIP logo is saved once per import. If an import fails, SubTracker tries to remove its new files. A crash or file lock can leave unused logos in the library.

Calendar dates stay as written. The preview converts offset timestamps and Unix seconds to the source timezone. Overdue automatic renewals advance to the first due date on or after today. The app saves the preview dates in its own timezone.

JSON prices can use formats such as `12,99 €`, `1.234,56 EUR` and `USD 1,234.56`. A single group such as `1,234` means 1234, while `1.234` is a decimal. A missing currency defaults to your base currency with a warning. Use explicit three-letter codes where possible. Check the warnings for rows skipped due to invalid payment dates, malformed prices or unsupported currencies.

## Budget usage

Estimates add prorated costs before rounding totals to cents. Warnings start at 80%. Spending above the limit counts as over budget. Zero disables a monthly or yearly limit. For tags, leave the limit blank to omit it. An explicit zero tag limit flags any spending and returns `ratio: null` because a percentage is undefined. Historical payments are unchanged.

The tag budget editor sends `expectedTagBudgetState` with `PATCH /api/v1/settings`. It records the original base currency, budgets, and tag IDs and names. If another window changes them or disables tag budgets, the API rejects the whole patch with HTTP 409. The dialog keeps your draft. Note your edits, reopen the dialog and check the saved values before resubmitting. Older clients that omit the snapshot still replace the full budget map. Upgrade the web and API services together.

## Calendar, reports and exchange rates

Update the web and API services together. In `GET /api/v1/calendar/events`, each event keeps its original `amount` and `currency`. The API returns `baseCurrency`, `rateIsStale`, and a nullable `convertedAmount`. A null value means no usable quote is available. Older web builds expect a number. The current calendar hides incomplete day and month totals and marks retained quotes. Refresh rates in Settings when the provider recovers.

`GET /api/v1/statistics/overview` and `GET /api/v1/statistics/budgets` include `baseCurrency`, `missingCurrencies`, `rateIsStale` and `unpricedTagBudgets`. A missing price makes affected estimates, usage counts, conversions and period totals nullable. If an active price is missing, `budgetSummary` is null and incomplete spending rankings are omitted. Subscription counts, original amounts and unaffected tag budgets remain available. Missing prices on expired items affect the relevant projections only.

AI summaries require both Enable AI and AI summaries. Disabling AI keeps your preference for later. Missing or stale rates pause summary generation. If you change models or disable AI during generation, a request already sent cannot be recalled. The app checks settings again before requesting a preview and publishing the result.

## Restoring a native ZIP backup

Keep the ZIP private. It can contain notification and AI provider credentials. Preview checks the manifest, notification plans, record references and local logo files before issuing a restore token. Older v1 archives without independent plans are supported.

Replace restores business data and settings, including unreferenced library logos. Local login credentials, session secrets and the selected interface language stay in place. Append skips existing subscription and payment IDs and reuses tags by name. If a local tag has the same ID under a different name, the imported tag gets a new ID. Its subscriptions and any restored tag budgets use that ID. When keeping your settings, the imported calendar dates use your current timezone.

The database changes commit in one transaction. New logos have separate filenames and the old logos remain until the commit succeeds. A process crash or cleanup failure can leave unused files. Review the logo library after an interrupted restore. Run a single API instance and avoid concurrent edits during recovery.

## Independent notification plans

Each subscription can have up to 20 plans with separate amounts, schedules, and templates. The web form keeps each plan's ID and checks the original versions on save. If a scan or another editor changed the plans, the API returns HTTP 409 and the form stays open. Copy any unsaved edits before refreshing.

- On `PATCH /api/v1/subscriptions/:id`, omit `notificationPlans` to leave plans alone. An empty array clears them. A populated array replaces the set. Keep the original `id` on existing plans and omit it on new ones.
- Send `expectedNotificationPlans` with the original `{ id, updatedAt }` for every plan, including removed rows. Legacy clients without snapshots retain replacement semantics without stale-edit protection. For submissions with no IDs, only exact matches with unchanged multiplicity keep their IDs.
- Each channel tracks delivery by plan ID, date, and time. If one channel fails, retries skip successful channels even after a long pause, provided the plan and period are unchanged. Catch-up preserves an upcoming reminder later today in the configured timezone.
- Manual and scheduled scans share an in-process guard for plan notifications and subscription reminders. Run one scheduler instance per database. A lost acknowledgement or a crash before saving the result can still cause a duplicate.
- Webhooks require a 2xx response within 15 seconds. Configure the final URL directly. Redirects count as failed attempts. When the template uses `{{subscription_amount}}` or `{{subscription_currency}}`, merged reminders send one request per currency. Set the JSON content type for automatic escaping of text inside JSON strings.

Use `POST /api/v1/notifications/scan-debug` with `{"dryRun":true}` to preview reminders and plans at the same instant. Preview returns empty `channelResults` arrays because it does not send messages. For each due plan, `nextDateAfterDelivery` is the projected date after successful delivery. A null value means delivery would disable the plan. Check `notificationPlans.failures` for invalid schedules.

After `npm run prisma:generate` and `npm run build -w packages/shared`, run `npm test`. Plan integration tests use disposable SQLite storage and a simulated mail transport.

## Tech Stack

- **Frontend**: Vue 3, Vite, TypeScript, Naive UI, Pinia, TanStack Query, ECharts
- **Backend**: Fastify, Prisma, SQLite, Zod, node-cron

## Local Development

### 1. Install dependencies

```bash
npm ci
npm run build -w packages/shared
```

### 2. Copy the API environment template

Copy the template only if `apps/api/.env` is absent. Check both your shell and the file for an existing `DATABASE_URL` before running database commands.

```bash
node -e "const fs=require('node:fs'); fs.copyFileSync('apps/api/.env.example','apps/api/.env',fs.constants.COPYFILE_EXCL)"
```

### 3. Initialize the database

The default `file:./dev.db` resolves to `apps/api/prisma/dev.db`. Let `npm run setup:local` create its own database. It prepares the environment file, builds the shared package and generates Prisma Client. It initializes a temporary database and publishes it with a hard link. Existing files are never replaced. Use manual setup for custom configurations, an existing empty file or a filesystem without hard link support.

Use the following manual steps for a new development database. On Windows, create an empty file first if the target is missing. For an existing database, back it up and check schema changes first. The seed skips all defaults if it finds settings, subscriptions, tags, exchange rate snapshots or delivery history. If manual setup stops after schema sync, verify the target and retry `npm run prisma:seed` separately.

```bash
npm run prisma:generate
npm run prisma:push
npm run prisma:seed
```

### 4. Start the dev environment

```bash
npm run dev
```

After the first login, changing the default admin password is strongly recommended. Login attempts are rate-limited after too many failures.

## Useful Commands

```bash
npm run dev
npm run build
npm run lint
npm test
```

## Deployment

Use the install script for the smoothest setup:

```bash
curl -fsSL https://raw.githubusercontent.com/Smile-QWQ/SubTracker/main/scripts/install.sh | bash
```

The script downloads release artifacts, prepares the deployment directory, and lets you choose between:

- **Full deployment (`full`)**: deploy web and API together with the published frontend image
- **API-only deployment (`api`)**: deploy only the API container and host the web assets yourself

**Full deployment** is the recommended default.

On first startup, the API container initializes the SQLite schema automatically.

If you want to use **Apprise**, deploy an **Apprise API** instance separately and point SubTracker to it in **Settings → Notifications → Apprise**. The default SubTracker compose files do **not** make Apprise a hard dependency.

### Updating

For routine upgrades:

```bash
docker compose pull
docker compose up -d
```

If you use API-only mode, you also need to download and replace the extracted contents of `subtracker-web-dist.zip`.

You only need to rerun the install script when:

- deploying for the first time
- rebuilding the deployment directory
- switching between `api` and `full`
- adopting a newer deployment template or updated `.env` defaults

See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the complete guide.

## Release Artifacts

Each release currently provides:

- `subtracker-web-dist.zip`: frontend static assets
- `ghcr.io/smile-qwq/subtracker-api`: API Docker image
- `ghcr.io/smile-qwq/subtracker-web`: frontend image used in full deployment

All published images support both x86 and ARM architectures.

## License

This project is released under the **GNU General Public License v3.0 (GPLv3)**.

## Acknowledgements

Thanks to the following projects and ecosystems:

- [Wallos](https://github.com/ellite/Wallos) — migration reference and compatibility direction
- [Vue 3](https://vuejs.org/) and [Vite](https://vitejs.dev/) — frontend foundation
- [Naive UI](https://www.naiveui.com/) — UI components
- [Fastify](https://fastify.dev/) and [Prisma](https://www.prisma.io/) — backend and data access
- [Pinia](https://pinia.vuejs.org/), [TanStack Query](https://tanstack.com/query/latest), and [ECharts](https://echarts.apache.org/) — state, data fetching, and charts

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Smile-QWQ/SubTracker&type=Date)](https://www.star-history.com/?repos=Smile-QWQ%2FSubTracker&type=date&legend=top-left)
