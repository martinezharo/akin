# Akin

Akin is a mobile-first streak tracker for daily goals. Check in for the day,
keep your streaks moving, earn rewards, and make your companion happy along the
way. It keeps the practical parts of habit tracking without turning them into a
wall of grey tables and joyless checkboxes: opening Akin should feel like a
treat.

Guests keep their streak data in the browser. Signed-in accounts use Cloudflare D1
for the profile, streaks, check-ins, coins, pet customisation, and friendships.

## Features

- Daily goals with icons, check-ins, review of missed days, and undo for recent
  check-ins, reviews, and deletions.
- Coins earned from eligible streaks and a pet studio with purchasable skins and
  selectable hairstyles.
- Username search, friend requests, and a weekly XP board for signed-in users.
- Account-free demo routes and an installable PWA with offline shell caching.

Routes: `/` landing page, `/streaks` tracker, `/pet` pet studio, `/friends`
friends, `/me` account, and `/demo` account-free demo.

## Stack

Next.js, React, TypeScript, CSS Modules, Better Auth, Vitest, and pnpm. The
whole app, accounts included, runs on Cloudflare Workers through OpenNext, with
its data in D1.

## Development

Requires Node.js and pnpm.

```sh
pnpm install
pnpm dev          # applies D1 migrations locally, then http://localhost:3000
```

Useful checks:

```sh
pnpm lint
pnpm test
pnpm build
```

Guest mode needs no configuration. For GitHub sign-in, copy
[`.dev.vars.example`](.dev.vars.example) to `.dev.vars` and fill it in. The
OAuth callback is `<SITE_URL>/api/auth/callback/github`.

The client calls the operations in `src/server/operations` by name through
`POST /api/rpc` (`src/server/rpc.ts`, `src/lib/rpc`). D1 has no interactive
transactions, so each write is one batch that fails and runs again if another
write by the same user got in first (`src/server/store.ts`).

## Telemetry

The site counts visits and a few actions (a streak created, a check-in)
anonymously in Workers Analytics Engine: no cookies, identifiers, IP addresses
or goal names. See `src/lib/telemetry.ts` and `src/lib/telemetry-server.ts`.

## Deployment

Pushing to `main` builds and deploys the Worker. A change to `migrations/` has
to reach D1 first:

```sh
pnpm exec wrangler d1 migrations apply akin --remote
```

`pnpm deploy` does both by hand, and `pnpm preview` runs the Workers build
locally. Production needs the secrets `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`
and `GITHUB_CLIENT_SECRET` (`pnpm exec wrangler secret put <NAME>`). Previews
use the `akin-preview` database and have no GitHub sign-in.

See the [OpenNext Cloudflare documentation](https://opennext.js.org/cloudflare)
and the [GNU GPL-3.0 license](LICENSE).
