# Courses Task Manager

A full-stack web app where **students** track assignments, projects, exams and quizzes, **instructors** manage lectures, online sessions, attendance and grading, and **admins** supervise users, approve new admins and read audit logs. Every user starts with **no courses** and adds only the ones they want to manage.

## Live deployment

| Part | URL |
|---|---|
| Front end (HTTPS) | `https://<FILL-IN>.onrender.com` |
| Backend API (HTTPS) | `https://<FILL-IN>.onrender.com` |
| Health check | `https://<FILL-IN>.onrender.com/api/health` |
| Source code | `https://github.com/<FILL-IN>/<repo>` |

> Fill these in after the first deploy (see [Deployment](#deployment-render--github-actions)). The free Render tier sleeps after ~15 min idle, so the first request can take ~30-60 s: open the health URL a few minutes before a demo.

## Test credentials (built-in accounts, created by `npm run seed`)

| Role | Email | Password | What you see |
|---|---|---|---|
| **Admin** | `admin@campusflow.edu` | `Admin#2026` | Admin console: users & titles, online status, admin-request approvals, audit logs, uploads |
| **Instructor** | `instructor@campusflow.edu` | `Instructor#2026` | Teal workspace: lectures, online sessions, attendance, grading, assignments… |
| **Student** | `student@campusflow.edu` | `Student#2026` | Purple workspace: assignments, projects, exams, quizzes |

Creating a new **Admin** account on the sign-up page sends a request; log in as the built-in admin → *Admin requests* → **Approve/Deny**. Until approved, that account cannot log in.
These demo passwords are for grading only — change them (or delete the accounts) before any real use.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Static front end<br/>HTML + CSS + vanilla JS<br/>(strict CSP)"]
  end
  subgraph Render["Render (all HTTPS)"]
    WEB["Static site<br/>courses-web"]
    API["Node.js / Express API<br/>courses-api<br/>/api/health, /api/v1/*, /ws"]
    DB[("Managed PostgreSQL<br/>courses-db<br/>users, courses, tasks,<br/>attachments, audit_logs")]
  end
  GH["GitHub<br/>PRs + Actions CI/CD"]
  UI -- "HTML/JS/CSS" --> WEB
  UI -- "REST + JWT (CORS allow-list)" --> API
  UI -. "WebSocket (wss) notifications" .-> API
  API -- "parameterised SQL (TLS)" --> DB
  GH -- "tests pass on main → deploy hooks" --> WEB
  GH -- "deploy hook + /api/health smoke test" --> API
```

### CI/CD flow

```mermaid
flowchart LR
  A[Feature branch] --> B[Pull request]
  B --> C{CI checks}
  C -->|backend unit + integration<br/>front-end Playwright<br/>secret scan| D[Review + approve]
  D --> E[Merge to main]
  E --> F[CI runs again on main]
  F -->|all green| G[Deploy hooks → Render]
  G --> H[Smoke test /api/health + front end]
```

### Data model (simplified)

```mermaid
erDiagram
  roles ||--o{ users : has
  users ||--o{ courses : owns
  users ||--o{ tasks : owns
  courses ||--o{ tasks : contains
  tasks ||--o{ task_attachments : has
  users ||--o{ audit_logs : performs
  users ||--o| admin_requests : requests
  users ||--o{ refresh_tokens : sessions
```

Uploaded files are stored **inside PostgreSQL** (`task_attachments.content`), linked to the task by `task_id`, so they survive redeploys on hosts with ephemeral disks.

## Tech stack
Node 22 · Express 4 · PostgreSQL (`pg`, parameterised queries) · Argon2id password hashing · JWT access tokens (15 min, HS256 pinned) + rotating refresh tokens · Zod validation · Helmet · express-rate-limit · Multer · `ws` · vanilla JS front end · `node:test`, Supertest and Playwright for tests · GitHub Actions · Render.

## Run locally

Requirements: Node 22+, PostgreSQL 14+.

```bash
# 1. database (once)
psql -U postgres -c "CREATE DATABASE student_task_manager;"

# 2. backend
cd server
cp .env.example .env        # then edit DATABASE_URL if your Postgres login differs
npm install
npm run seed                # schema + the 3 built-in accounts (no demo courses)
npm start                   # http://localhost:4000  → /api/health

# 3. front end (second terminal, project root)
npm start                   # http://localhost:3000
```

Already have a database seeded by an old version with demo courses? Run `npm run clean-demo` in `server/`.

### Environment variables (`server/.env`, never committed)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Token signing keys. In production: ≥ 32 random chars, different from each other (the server refuses to start otherwise) |
| `CORS_ORIGINS` | Comma-separated front-end origins allowed to call the API (no `*`) |
| `API_RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_MAX` | Requests per 15 min per IP (default 300 / 20 for login+register) |
| `TRUST_PROXY` | Reverse-proxy hops (1 in production) |

Front end: `API_BASE` is supplied at **build time** (`API_BASE=https://… npm run build`) and written to `dist/config.js` + the CSP; nothing is hard-coded.

## Features by role

- **All users** – register/log in, courses start empty, add/delete courses, tasks with due date (**dd/mm/yyyy**), priority, notes, file attachments (PDF/PNG/JPG/TXT/ZIP ≤ 10 MB), search/filter, deadline reminders, live notifications.
- **Student** – Assignment, Project, Exam, Quiz, Other.
- **Instructor** – additionally Lecture, Online Session, Attendance, Grading; different layout, labels and colour theme.
- **Admin** – separate console: all users with their title (Student/Instructor/Admin), online status and activity counts; approve/deny admin sign-ups; (de)activate users; searchable audit log of everything users do; every uploaded file.

## API overview

| Method & path | Who | Description |
|---|---|---|
| `GET /api/health` | public | Liveness + database check |
| `POST /api/v1/auth/register` · `login` · `refresh` · `logout` | public | Sign-up (role: STUDENT / INSTRUCTOR / ADMIN→pending) and sessions |
| `GET/POST /api/v1/courses`, `DELETE /api/v1/courses/:id` | student, instructor | Own courses only |
| `GET/POST /api/v1/tasks`, `PATCH/DELETE /api/v1/tasks/:id`, `GET /api/v1/tasks/analytics` | student, instructor | Own tasks only |
| `POST/GET /api/v1/workflows/tasks/:id/attachments`, `GET/DELETE /api/v1/workflows/attachments/:id[/file]` | owner (admin read-only) | Files attached to a task |
| `GET /api/v1/workflows/notifications`, `POST /api/v1/workflows/reminders/run` | any | Notifications |
| `GET /api/v1/admin/overview · users · audit-logs · uploads · admin-requests`, `POST …/admin-requests/:id/approve\|deny`, `PATCH …/users/:id` | admin only | Admin console |

## Security (OWASP Top 10 mapping)

| OWASP 2021 | Mitigation in this project |
|---|---|
| **A01 Broken access control** | JWT auth + `authorize(role)` on every route; every task/attachment/course query is scoped to the owner (IDOR tests S4, S6, S7); admin-only routes; admin accounts need approval; admins can't review their own request. |
| **A02 Cryptographic failures** | Argon2id password hashes; refresh tokens stored only as SHA-256 hashes; HTTPS-only in production (HTTP→HTTPS redirect, HSTS); DB connection over TLS. |
| **A03 Injection** | **Every** SQL statement uses bound parameters (`$1…`), no string-built SQL with user data (test S2); Zod validates and strips unknown fields (no mass assignment). |
| **A03 XSS** | Server strips HTML tags/control chars from all free-text fields; the front end HTML-escapes every rendered value; **Content-Security-Policy** forbids inline/remote scripts; files served with `nosniff`, only non-executable types (tests U1-U3, S1, F14, F15). |
| **A04 Insecure design** | Rate limiting, least privilege roles, audit trail, per-role task types. |
| **A05 Misconfiguration** | Helmet security headers, `x-powered-by` removed, strict CORS allow-list (also on WebSockets), production start-up refuses weak/default secrets or wildcard CORS, error handler never leaks stack traces (U14). |
| **A06 Vulnerable components** | `npm audit` in CI, Dependabot weekly updates, lock files. |
| **A07 Auth failures** | Strict login/register limiter (20 / 15 min / IP), short-lived access tokens, refresh-token rotation + revocation on logout/deactivation, JWT algorithm pinned (rejects `alg:none`, test U11), generic "invalid credentials" message. |
| **A08 Integrity failures** | Locked dependencies; deploys only from `main` after CI passes; file uploads validated by extension **and** magic bytes (U6-U9, S5). |
| **A09 Logging & monitoring** | `audit_logs` records logins, logouts, course/task changes, uploads, admin decisions; viewable by admins. |
| **A10 SSRF** | The server makes no outbound requests based on user input. |

Secrets: `.env` is git-ignored, `server/.env.example` has placeholders only, CI runs **gitleaks**, production secrets live in Render / GitHub Secrets.

Known trade-off: tokens are kept in `localStorage` (simple SPA); the strict CSP and escaping are the compensating controls. Moving the refresh token to an `HttpOnly` cookie would be the next hardening step.

## Testing

```bash
npm test                 # everything (server + front end)
cd server && npm run test:unit          # 16 unit tests, no database needed
cd server && npm run test:integration   # 25+ API tests, needs PostgreSQL + `npm run seed`
npm run test:frontend    # 16 Playwright UI tests (mock API; no database needed)
```

- **Backend unit** (`server/tests/unit`): sanitising, rate limiter 429s, upload signature/extension checks, JWT/role middleware (`alg:none`, expired, wrong secret), CORS, error handler.
- **Backend integration** (`server/tests/api.test.js`): login/refresh rotation, role access, tasks CRUD + pagination, courses (empty start, add, delete), per-role task types, admin approval flow, file attach/download, IDOR, SQL-injection strings, stored-XSS stripping, CORS, headers.
- **Front end** (`tests/frontend`, Playwright): sign-up roles + admin pending notice, empty-state start, add/delete course (sidebar + overview, confirmation), dd/mm/yyyy dates, file chips + download, instructor vs student vs admin interfaces, XSS rendering, CSP violations, logout.

First time running front-end tests: `npm install && npx playwright install chromium`.

## Deployment (Render + GitHub Actions)

1. **Push the repo to GitHub** (see [CONTRIBUTING.md](CONTRIBUTING.md)).
2. In Render: **New → Blueprint** → select the repo. `render.yaml` creates the managed PostgreSQL database, the API (`courses-api`) and the static site (`courses-web`). When prompted, set:
   - `CORS_ORIGINS` = the front-end URL (e.g. `https://courses-web.onrender.com`)
   - `API_BASE` = the API URL (e.g. `https://courses-api.onrender.com`)
   `JWT_*` secrets are generated automatically. On start the API creates the schema and the three built-in accounts.
3. In each Render service → **Settings → Deploy Hook**: copy the URLs.
4. In GitHub → **Settings → Secrets and variables → Actions**: add secrets `RENDER_API_DEPLOY_HOOK`, `RENDER_WEB_DEPLOY_HOOK` and variables `API_URL`, `WEB_URL`. Create an environment named `production`.
5. In GitHub → **Settings → Branches**: protect `main` (require PR + review + the *Backend*, *Frontend* and *Secret scan* checks).
6. Merge to `main` → CI runs → on success the deploy hooks fire and a smoke test checks `/api/health`.
7. Put the live URLs in the table at the top of this README.

Other hosts work too (Railway/Fly.io + Neon/Supabase + Netlify/Vercel): run `npm run start:prod` in `server/`, set the same env vars, and build the front end with `API_BASE=… npm run build`.

## Team & Git history
Feature branches → pull requests with review → squash/rebase merge. Contribution table (fill in):

| Member | Main areas | PRs |
|---|---|---|
| … | … | … |

## Troubleshooting
- **"Unable to reach backend server"** – API not running / wrong `API_BASE`.
- **CORS error** – add the exact front-end origin to `CORS_ORIGINS` and restart the API.
- **API refuses to start in production** – read the error: weak JWT secret or missing/wildcard `CORS_ORIGINS`.
- **`argon2` fails to install** – needs build tools (Python + C++ compiler on Windows).
- **429 Too many requests** – the rate limiter did its job; wait 15 minutes or raise the limits.
