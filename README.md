# Usafilink API

Node.js + Express + TypeScript backend. Talks to the same Supabase project as the web app.

## Setup
1. `npm install`
2. Run `supabase/migrations/0002_audit_log.sql` in the Supabase SQL editor (after the frontend's `0001_foundation.sql`).
3. `cp .env.example .env` and fill in the three Supabase values (Project Settings -> API).
4. `npm run dev` (http://localhost:4000/api/v1/health)
5. `npm test`

## How security works
- The web app signs users in with Supabase Auth and sends the access token: `Authorization: Bearer <token>`.
- `requireAuth` validates the token with Supabase, loads the profile, and blocks suspended accounts on every request.
- `requireRole('admin')` guards admin routes. Roles are read from the database, never from the request.
- Most queries run **as the user** (`req.auth.db`), so Row Level Security still applies. The service-role client (`adminClient`) bypasses RLS and is used only after a role check.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` outside the server.

## Endpoints (all under /api/v1)
| Method | Path | Who |
|---|---|---|
| GET | /health, /health/ready | public |
| GET | /categories, /zones?market=KE | public |
| GET, PATCH | /me | signed in |
| GET | /admin/users?role=&page=&pageSize= | admin |
| PATCH | /admin/users/:id/role, /admin/users/:id/suspension | admin (reason required, audited) |
| GET, POST | /admin/commission-rules | admin (append-only) |
| GET | /admin/commission-rules/resolve?marketId=&categoryId= | admin |
| GET | /admin/audit-log | admin |

Errors always look like `{ "error": { "code", "message", "details?" } }`.

## Booking state machine
`src/domain/bookingStateMachine.ts` is a table of who may move a booking between statuses (PRD section 7). It is pure code with unit tests and is not yet wired to routes; that happens in Sprint 4 with the bookings table. It is still PROPOSED, so change the table if your rules differ.

## Deploying
Set `NODE_ENV=production`, `TRUST_PROXY=1` behind a proxy, and `CORS_ORIGINS` to your real web app URL. `npm run build && npm start`.# usafilink-api
