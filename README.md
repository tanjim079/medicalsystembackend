# RUET Health Complex — Backend API

The REST API for the **RUET Health Complex** healthcare management system at Rajshahi University of Engineering & Technology. It provides authentication, role-based access control and the clinical and operational data services (patients, appointments, prescriptions, laboratory, certificates, billing, medicines and the staff directory) used by the [frontend](https://github.com/tanjim079/medicalsystem).

**Live app:** https://ruethealthcenter.netlify.app/
**Frontend repository:** [tanjim079/medicalsystem](https://github.com/tanjim079/medicalsystem)

---

## Table of Contents

- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Security](#security)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Database](#database)
- [API Reference](#api-reference)
- [Testing and Benchmarks](#testing-and-benchmarks)
- [Deployment](#deployment)
- [Continuous Integration](#continuous-integration)

---

## Tech Stack

| Category | Technology |
|---|---|
| Runtime | Node.js 20 (ES modules) |
| Framework | Express 5 |
| Database and auth | Supabase (PostgreSQL + Supabase Auth) via `@supabase/supabase-js` |
| Validation | Zod 4 (request bodies and environment) |
| Security | Helmet, CORS, express-rate-limit |
| Logging | Winston + Morgan |
| API docs | Swagger (`swagger-jsdoc`, `swagger-ui-express`) |
| Testing | Node.js built-in test runner (`node --test`) |
| Hosting | Render |

---

## Architecture

```
Client (React SPA)
      │  Authorization: Bearer <Supabase JWT>
      ▼
Express app (src/app.js)
  ├─ CORS → Helmet → Morgan logging
  ├─ Rate limiter on /api (100 requests / 15 min / IP)
  ├─ JSON body parser, no-store cache headers
  ├─ /api-docs  (Swagger UI)
  └─ /api  (src/routes/index.js)
        ├─ Public:     /health, /auth, /directory (GET), /medicines (GET), /tests (GET)
        ├─ requireAuth (JWT verification + authoritative role lookup)
        ├─ Fresh session required: /users, /admin
        └─ Protected:  /patients, /appointments, /prescriptions,
                       /laboratory, /certificates, /billing
              │
              ▼
        Controllers → services (authService, recordAuthorization) → Supabase
```

Requests follow the path **route → middleware (`requireAuth`, `requireRole`, `validateRequest`) → controller → Supabase**. A global `errorHandler` returns consistent JSON errors.

---

## Security

- **JWT verification:** access tokens are verified cryptographically with Supabase `getClaims`, using cached JWKS keys.
- **Authoritative roles:** the user's role is resolved from the `profiles` table on the server and kept in a bounded in-memory cache (60 s TTL). Roles a client claims in its token are not trusted on their own.
- **Fresh-session checks:** admin and user-management routes, and destructive deletes, re-validate the session with Supabase so that revoked sessions are rejected immediately.
- **Record-level authorization** (`src/services/recordAuthorization.js`): patients can read only their own records, doctors only records of patients linked to them, and admins all records. Any other role is denied by default (fail closed).
- **RBAC:** `requireRole([...])` guards every write endpoint.
- **Separate Supabase clients:** a service-role client runs database queries, and an isolated publishable-key client runs sign-in, sign-up and refresh, so user tokens never overwrite service credentials.
- **Hardening:** Helmet headers, rate limiting (see below), Zod input validation, `Cache-Control: no-store` on API responses, and test hooks that throw if called in production.

### Rate limiting and client IPs

Configured in `src/config/rateLimits.js` and `src/middleware/rateLimiters.js`. The store is in-memory, so counters reset on restart and are per instance (fine for one Render instance; use a shared store such as Redis before scaling out).

- **Client IP:** Render's proxy appends to `X-Forwarded-For`, so the app trusts exactly one proxy hop (`TRUST_PROXY=1` by default in production). The client-supplied part of the header is ignored, so it cannot be spoofed. `GET /api/admin/client-ip` (admin only) shows how the server sees you, for checking after a deploy.
- **Login:** only *failed* sign-ins count, from three angles: 5 per account per IP (stops one person guessing one password), 30 per account across IPs (distributed guessing), and 100 per IP across accounts (credential stuffing; high enough for a shared campus network). All windows are 15 minutes. Successful logins, our own 429s, and upstream errors never use up attempts.
- **General API:** 1000 requests per 15 min per signed-in session (keyed by the access token, so students behind one campus NAT don't share a bucket), 300 per anonymous IP, and a 6000-per-IP ceiling for everything. `/auth/*` routes have their own limiters and are not double-counted.
- **Responses:** every 429 has a `Retry-After` header (exposed via CORS) and a JSON body `{ error, code, retryAfter }`.
- **Supabase's own limit:** Supabase Auth limits sign-ins per IP (30 per 5 min by default). Because the backend signs users in, Supabase sees Render's IP for everyone. Set `SUPABASE_FORWARD_CLIENT_IP=true` to send each user's IP via the `Sb-Forwarded-For` header (requires an `sb_secret_...` key and IP forwarding enabled in the Supabase project). If Supabase throttles anyway, users get a 429 with a 60-second retry instead of an opaque error.

### Roles

`admin` · `doctor` · `pathologist` · `pharmacist` · `receptionist` · `staff` · `student` · `teacher` · `officer` · `patient`

---

## Project Structure

```
medicalsystembackend/
├── src/
│   ├── app.js                  # Express app and middleware pipeline
│   ├── index.js                # Server entry point
│   ├── config/
│   │   ├── env.js              # Zod-validated environment
│   │   ├── supabase.js         # Service-role and auth clients
│   │   ├── logger.js           # Winston logger
│   │   └── swagger.js          # OpenAPI spec
│   ├── middleware/
│   │   ├── authMiddleware.js   # requireAuth / requireRole
│   │   ├── validateRequest.js  # Zod body validation
│   │   └── errorHandler.js     # Global error handler
│   ├── services/
│   │   ├── authService.js      # JWT claims, role cache, session checks
│   │   └── recordAuthorization.js
│   ├── validators/             # Zod schemas (auth)
│   ├── controllers/            # Business logic per domain
│   └── routes/                 # Express routers per domain
├── supabase/migrations/        # SQL schema and index migrations
├── test/, tests/               # Automated test suites
├── scripts/                    # Auth and DB performance benchmarks
├── seed*.js                    # Seed scripts (doctors, staff, students, teachers)
├── render.yaml                 # Render blueprint
└── .env.example
```

---

## Getting Started

### Prerequisites
- Node.js **20.x** or newer
- A [Supabase](https://supabase.com) project

### Installation

```bash
git clone https://github.com/tanjim079/medicalsystembackend.git
```

```bash
cd medicalsystembackend
```

```bash
npm install
```

Create a `.env` file (see below), then start the server:

```bash
npm run dev
```

The API runs at `http://localhost:5000`, and the Swagger docs are at `http://localhost:5000/api-docs`.

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_SECRET_KEY` | Yes | Supabase service-role / secret key (server only, never expose it) |
| `SUPABASE_PUBLISHABLE_KEY` | Recommended | Publishable key used for sign-in, sign-up and refresh |
| `SUPABASE_ANON_KEY` | Optional | Legacy fallback for the publishable key |
| `SUPABASE_JWKS_URL` | Optional | Custom JWKS endpoint for JWT verification |
| `PORT` | Optional | Server port (default `5000`) |
| `NODE_ENV` | Optional | `development` \| `production` \| `test` |
| `TRUST_PROXY` | Optional | Proxy hops to trust for client IPs. Default `1` in production (Render), off otherwise. Never use `true`. |
| `SUPABASE_FORWARD_CLIENT_IP` | Optional | `true` to forward user IPs to Supabase Auth (needs an `sb_secret_` key + project setting). Default `false`. |
| `RATE_LIMIT_*` | Optional | Tune any limit without a code change, e.g. `RATE_LIMIT_LOGIN_FAILS_PER_ACCOUNT_IP=5`. Full list in `src/config/rateLimits.js`. |

```env
PORT=5000
NODE_ENV=development
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=your-supabase-secret-key
SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key
```

The server validates these variables at startup and exits with a clear error if a required one is missing.

---

## Database

The backend uses Supabase PostgreSQL. The main tables are:

| Table | Purpose |
|---|---|
| `profiles` | Users' roles, names and account status (linked to `auth.users`) |
| `patients`, `teachers` | Patient demographics and teacher records |
| `appointments` | Doctor appointments and their status |
| `prescriptions` | Diagnoses, medicines (JSONB) and advice |
| `lab_requests`, `lab_reports` | Lab orders and validated results (JSONB) |
| `certificates` | Medical certificates with rest periods |
| `bills` | Test bills: subtotal, discount, tax, payment |
| `medicines` | Pharmacy inventory |
| `medical_tests` | Lab test catalogue and prices |
| `staff_directory` | Public staff directory |

Migrations are in `supabase/migrations/`:
- `20261009000000_initial_schema.sql` creates the core clinical tables.
- `20261112000000_step3_database_query_optimization_indexes.sql` adds performance indexes (run with `CREATE INDEX CONCURRENTLY`).

Apply them with the Supabase CLI (`supabase db push`) or the SQL editor. The service-role client bypasses Row Level Security, so all access control is enforced in the API.

### Seeding

```bash
node seed.js
```

`seed_staff.js`, `seed_students.js` and `seed_teachers.js` seed the staff, student and teacher accounts in the same way.

> The seed scripts create accounts with **default demo passwords**. Change them before any real deployment.

---

## API Reference

Base URL: `/api`. Protected endpoints need `Authorization: Bearer <access_token>`. Swagger has the full interactive docs at `/api-docs`.

### Health and auth
| Method | Endpoint | Access |
|---|---|---|
| GET | `/health` (also `/api/health`) | Public |
| POST | `/auth/signup` | Public |
| POST | `/auth/login` | Public |
| POST | `/auth/refresh` | Public (refresh token) |

### Patients
| Method | Endpoint | Access |
|---|---|---|
| GET | `/patients` | Authenticated |
| POST | `/patients` | Authenticated |
| GET | `/patients/search` | Authenticated |
| GET | `/patients/:id` | Owner / linked doctor / admin |
| PUT | `/patients/:id` | Authenticated |

### Appointments
| Method | Endpoint | Access |
|---|---|---|
| GET | `/appointments` | Authenticated |
| POST | `/appointments` | Authenticated |
| GET | `/appointments/patient/:patientId` | Authenticated |
| GET | `/appointments/doctor/:doctorId` | Authenticated |
| PUT | `/appointments/:id/status` | Authenticated |
| DELETE | `/appointments/:id` | Authenticated |

### Prescriptions and certificates
| Method | Endpoint | Access |
|---|---|---|
| GET | `/prescriptions` | Authenticated |
| POST | `/prescriptions` | admin, doctor |
| PUT | `/prescriptions/:id/status` | admin, pharmacist, doctor |
| GET | `/certificates` | Authenticated |
| POST | `/certificates` | admin, doctor |

### Laboratory
| Method | Endpoint | Access |
|---|---|---|
| GET / POST | `/laboratory/requests` | Authenticated |
| PUT | `/laboratory/requests/:id/status` | Authenticated |
| GET | `/laboratory/reports` | Authenticated |
| POST | `/laboratory/reports` | admin, pathologist |
| PUT | `/laboratory/reports/:id` | admin, pathologist |

### Billing
| Method | Endpoint | Access |
|---|---|---|
| GET / POST | `/billing` | admin, receptionist |
| PUT | `/billing/:id/status` | admin, receptionist |

### Medicines and test catalogue
| Method | Endpoint | Access |
|---|---|---|
| GET | `/medicines` | Public |
| POST | `/medicines` | admin, pharmacist |
| PUT | `/medicines/:id` | admin, pharmacist, doctor |
| PATCH | `/medicines/:id/adjust` | admin, pharmacist |
| DELETE | `/medicines/:id` | admin (fresh session) |
| GET | `/tests` | Public |
| POST / PUT | `/tests`, `/tests/:id` | admin, staff |
| DELETE | `/tests/:id` | admin (fresh session) |

### Directory
| Method | Endpoint | Access |
|---|---|---|
| GET | `/directory` | Public |
| POST / PUT | `/directory`, `/directory/:id` | admin |
| DELETE | `/directory/:id` | admin (fresh session) |

### Administration (admin only, fresh session)
| Method | Endpoint |
|---|---|
| GET / POST | `/users` |
| GET / PUT / DELETE | `/users/:id` |
| PATCH | `/users/:id/status` |
| PUT | `/users/:id/password` |
| GET | `/admin/stats` |
| GET | `/admin/activity` |

### Example

```bash
curl -X POST http://localhost:5000/api/auth/login -H "Content-Type: application/json" -d '{"email":"user@ruet.ac.bd","password":"********"}'
```

---

## Testing and Benchmarks

The tests run fully offline against mocked Supabase handlers, so they need no credentials:

```bash
npm test
```

They cover health checks, auth flows, the security-hardening increments (1–5), the database optimisation step, and the admin features. All **156 tests** pass.

Benchmarks:

```bash
npm run bench
```

```bash
npm run bench:db
```

---

## Deployment

The service is deployed on **Render** using `render.yaml`:
- Build: `npm install`
- Start: `npm start`
- Health check: `/health`
- Node 20.x, `NODE_ENV=production`
- Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (and ideally `SUPABASE_PUBLISHABLE_KEY`) in the Render dashboard.
- After deploying, sign in as an admin and open `GET /api/admin/client-ip`: `ip` should be your own public IP. If it shows a private or Render address instead, raise `TRUST_PROXY` by one and check again.

Then set the frontend's `VITE_API_URL` to `https://<your-service>.onrender.com/api`.

> On Render's free plan the service sleeps when idle, so the first request after a quiet period can take 30–60 seconds.

---

## Continuous Integration

GitHub Actions (`.github/workflows/main.yml`) runs on pushes and pull requests to `main`. It sets up Node.js 20 and installs the dependencies. The test step is currently commented out; it can now be enabled with `npm test`, since the suite runs offline.

---

## Related Repository

- **Frontend:** https://github.com/tanjim079/medicalsystem

## Acknowledgements

Built for the **RUET Health Complex**, Rajshahi University of Engineering & Technology, Bangladesh.
