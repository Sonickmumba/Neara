# Neara

A full-stack neighborhood community platform where people can share skills, exchange goods, negotiate trades, and communicate in real time.

---

## Tech Stack

**Backend**
- Node.js + Express 5
- PostgreSQL (via `pg` connection pool, raw SQL)
- Passport.js — Local, Google OAuth 2.0, Facebook OAuth
- Session-based auth with HTTP-only cookies (`express-session`)
- Socket.io — real-time messaging and presence tracking
- Web Push API (`web-push` + VAPID) — browser push notifications
- Cloudinary — image and file storage
- Nodemailer — transactional email
- Africa's Talking (default) or Twilio for SMS verification
- Helmet — security headers
- express-validator — request validation

**Frontend**
- React 19 + Vite
- React Router 7
- Redux Toolkit
- Tailwind CSS
- Axios
- Socket.io-client
- emoji-picker-react
- sonner (toasts)
- Vitest + React Testing Library

---

## Features

- **Authentication** — local sign-up/login, Google and Facebook OAuth, email verification, password reset, phone (SMS) verification
- **Listings** — create, browse, search, and filter offers and needs by category, location, and keyword
- **Real-time Chat** — conversations between users with typing indicators, presence tracking, message attachments (images and documents), and emoji picker
- **Push Notifications** — browser push notifications via Web Push API; only delivered when the recipient is not actively viewing the conversation
- **Trade System** — propose, negotiate, accept, and complete trades linked to listings
- **Reviews & Ratings** — rate trading partners after a completed trade
- **Favorites** — save listings for later
- **Activity Feed** — track recent activity across the platform
- **Avatar Upload** — profile photo upload with Cloudinary storage
- **Location-based Search** — find listings nearby using geolocation
- **Settings** — notification preferences, privacy controls

---

## Project Structure

```
Neara/
├── config/
│   ├── database.js              # PostgreSQL connection pool
│   └── passport.js              # Passport strategies (local, Google, Facebook)
├── controllers/
│   ├── authController.js
│   ├── conversationsController.js
│   ├── listingsController.js
│   ├── notificationsController.js
│   ├── pushController.js        # Web Push subscribe/unsubscribe/VAPID key
│   ├── reviewsController.js
│   ├── tradesController.js
│   ├── usersController.js
│   ├── favoritesController.js
│   └── activitiesController.js
├── db/
│   ├── schema.sql               # Full database schema
│   └── initDb.js                # DB initialisation script
├── middleware/
│   ├── auth.js                  # Session auth guard
│   ├── requireJson.js           # Content-Type CSRF guard
│   ├── securityHeaders.js       # Helmet configuration
│   └── validation.js            # express-validator rules
├── routes/
│   ├── authRoutes.js
│   ├── conversationRoutes.js
│   ├── listingRoutes.js
│   ├── notificationRoutes.js
│   ├── pushRoutes.js
│   ├── reviewRoutes.js
│   ├── tradeRoutes.js
│   ├── userRoutes.js
│   ├── favoriteRoutes.js
│   ├── activityRoutes.js
│   └── imageRoutes.js
├── utils/
│   ├── emailService.js          # Nodemailer helpers
│   ├── imageService.js          # Cloudinary upload/delete + multer
│   ├── pushService.js           # Web Push delivery (fire-and-forget)
│   ├── smsService.js            # SMS provider selection
│   ├── notificationsHelpers.js
│   └── helpers.js
├── views/                       # React frontend (Vite)
│   ├── public/
│   │   └── sw.js                # Service worker (push + notification click)
│   └── src/
│       ├── features/
│       │   ├── chat/            # ChatConversationScreen, MessageListScreen
│       │   ├── loginSignup/     # Auth flows + Redux slice
│       │   ├── homeScreen/      # Listings browse
│       │   ├── trade/           # Trade negotiation, review-rating
│       │   ├── user/            # UserSettings, UserProfile
│       │   ├── favorites/
│       │   ├── mapView/
│       │   ├── interest/
│       │   └── splash/
│       ├── hooks/
│       │   ├── usePushNotifications.js  # SW registration + subscribe/unsubscribe
│       │   └── usePullToRefresh.js
│       ├── components/          # Shared UI components
│       ├── services/            # Axios API client
│       └── store/               # Redux store setup
├── .env                         # Local environment variables (never commit)
├── server.js                    # Express + Socket.io entry point
└── package.json
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL 14+

### 1 — Clone and install

```bash
git clone https://github.com/Sonickmumba/Neara.git
cd Neara
npm install                            # backend deps
cd views && npm install && cd ..       # frontend deps
```

### 2 — Create the database

```bash
psql -U postgres -c "CREATE DATABASE Neara;"
psql -U postgres -d Neara -f db/schema.sql
```

### 3 — Configure environment

Create a `.env` file in the project root:

```env
# Server
PORT=3000
NODE_ENV=development

# Database
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_db_password
DB_NAME=Neara
DATABASE_URL=postgresql://postgres:your_db_password@localhost:5432/Neara

# Session
SESSION_SECRET=change_this_to_a_long_random_string

# JWT (used for email verification tokens)
JWT_SECRET=change_this_to_another_long_random_string
JWT_EXPIRES_IN=5m

# CORS
CORS_ORIGIN=http://localhost:3000
FRONTEND_URL=http://localhost:3000

# Set to true only when running behind HTTPS (enables HSTS + Secure cookie)
SECURE_COOKIE=false

# Google OAuth
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_CALLBACK_URL=http://localhost:3000/api/auth/google/callback

# Facebook OAuth
FACEBOOK_APP_ID=your_facebook_app_id
FACEBOOK_APP_SECRET=your_facebook_app_secret
FACEBOOK_CALLBACK_URL=http://localhost:3000/api/auth/facebook/callback

# Email (Nodemailer / Gmail)
EMAIL_SERVICE=gmail
EMAIL_USER=your_email@gmail.com
EMAIL_PASSWORD=your_gmail_app_password

# SMS: sandbox is for the simulator only. Use the live app's username and key in production.
SMS_PROVIDER=africas_talking
AFRICASTALKING_USERNAME=sandbox
AFRICASTALKING_API_KEY=your_app_key
AFRICASTALKING_SENDER_ID=
SMS_TIMEOUT_MS=8000
SMS_MAX_IN_FLIGHT=10
SMS_DEV_FALLBACK=false

# Optional alternative: SMS_PROVIDER=twilio
TWILIO_ACCOUNT_SID=your_twilio_sid
TWILIO_AUTH_TOKEN=your_twilio_auth_token
TWILIO_FROM_NUMBER=+1xxxxxxxxxx

# Cloudinary (image uploads)
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret

# Web Push (VAPID) — generate once, never rotate
# Run: node -e "const wp=require('web-push'); const k=wp.generateVAPIDKeys(); console.log(k);"
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
VAPID_EMAIL=mailto:you@example.com
```

### 4 — Run in development

Two terminals:

```bash
# Terminal 1 — backend (serves API + built frontend on :3000)
npm run dev

# Terminal 2 — frontend dev server with HMR (on :5173)
cd views && npm run dev
```

Or run the built frontend through Express:

```bash
cd views && npm run build && cd ..
npm start      # http://localhost:3000
```

---

## Phase 1 rollout

Run `npm run db:migrate:phase1` against each existing database before deploying the server and client together. The migration is additive. New databases use `db/schema.sql`.

Public listing coordinates are rounded to two decimal places. Turning off Show Location removes coordinates, distance, neighborhood and the generated Location field. Authors should keep private addresses out of free text. Public Profile controls access to profile pages and their related endpoints. Published listings remain visible.

Proposing, accepting, confirming and reviewing a trade require both email and phone verification. Both parties confirm before completion. Participants can still cancel without verification. Listing creation and ordinary messaging continue to require a signed-in account.

New chat files use Cloudinary authenticated delivery. Send the returned `attachment_id` within 24 hours. The server streams downloads to current participants. Deploy both client and server together and reload old chat tabs. Preview older public assets with `node db/migrateChatAttachments.js`. After verifying the database and Cloudinary environment match and backing up the data, run `node db/migrateChatAttachments.js --apply` to change eligible assets to authenticated delivery and invalidate their old links. Check the preview again for assets requiring manual review. Old public links may remain cached during invalidation.

Run `NEARA_TEST_DB=1 node --test test/phase1.integration.test.js` against a local development database with PostGIS and schema creation privileges. The tests create an isolated schema and use test doubles for external providers.

## Phase 3 rollout

On databases already running Phase 2, run `npm run db:migrate:phase3` before deploying the updated app. For older installations, apply `npm run db:migrate:phase2` first. Fresh installations use the full schema.

Set `MODERATOR_USER_IDS` to a comma-separated list of trusted account UUIDs in the server environment and restart the server. An empty list grants nobody access. Reports can be filed without moderators but will stay pending. Moderators cannot review reports about themselves or reports they filed.

Use Settings > Safety, blocks and reports for the review queue. A decision requires an internal note. Hiding or restoring a listing changes its visibility without changing trade history. Resolving or dismissing a report alone does not suspend accounts or delete content. Reports retain a text snapshot (for attachments, the filename only) even if the original content is deleted. Set an appropriate retention policy before production rollout.

Blocking stops new contact, trade proposals and listing alerts in both directions. Signed-in accounts no longer see each other's profiles or listings. Existing chats remain readable and accepted trades can be completed or cancelled. Public listings remain visible to signed-out visitors.

## Phase 4 rollout

After Phase 3, run `npm run db:migrate:phase4` before deploying the new server and client. Fresh databases use `db/schema.sql`. The migration adds an opt-in notification setting, a PostgreSQL English title-normalization function and a partial GIN index. Schedule index creation during a low-write period on large databases.

- Home > For You ranks direct matches first, then interest matches, then distance bands (5 and 25 km) and recency. It includes the latest 500 eligible listings plus direct matches across all active listings. All, Offers and Needs stay chronological.
- A direct match is an active listing from another account with the opposite type, same category and at least one meaningful shared title word. Title matching uses English stemming, not semantic or multilingual similarity. Open one of your active listings to see just its matches.
- Change interests from For You or Settings > Feed interests. Empty preferences are allowed. Settings > Notifications controls in-app match alerts, off by default. Creating a listing can generate one alert per recipient even if saved searches and neighborhood alerts also match.

## Phase 5 rollout

After Phase 4, run `npm run db:migrate:phase5` before deploying the server, then deploy the rebuilt client. Fresh installs use `db/schema.sql`. The migration adds a nullable message retry ID and indexes for messaging, unread notifications and active trades. Schedule a low-write window for large tables. If the three-second lock timeout expires, rerun the migration once contention clears.

- Retry the same send with its original `client_message_id` UUID and unchanged text and attachment ID. The server returns the existing message without another notification or broadcast. Changing the payload under that ID returns 409. Retry state is in memory, not a persistent offline queue.
- Message history returns a `cursor` with `before` and `beforeId`. Pass both back unchanged. The legacy `nextCursor` string is still available. The inbox can omit repeated totals with `includeCounts=false`.
- The chat requests `markRead=false`, then acknowledges reads when visible at the latest messages. On reconnect it automatically recovers up to five pages; earlier history can still be loaded manually.
- Run `npm test` and, on a local test database, `NEARA_TEST_DB=1 node --test test/phase1.integration.test.js`. Before releasing, check two signed-in devices: open the keyboard, rotate, send an attachment, background one device and reconnect after missed messages. Verify the unread badge clears on return to the latest message.

## Phase 6 rollout

After Phase 5, install server dependencies with `npm ci` and apply `npm run db:migrate:phase6` before enabling promotions. Fresh databases use `db/schema.sql`. Rebuild the client. All optional features below default to off. The existing PostgreSQL session store is unchanged.

### Scaling and monitoring

- Set `DB_POOL_MAX` per process (default 10). Budget for all replicas including rolling deployments, migrations and administrative connections. Do not increase the pool without checking database capacity.
- For multiple workers, set the same `REDIS_URL`, database, session secret and app config on every replica. Use a private dedicated Redis service per environment with TLS, pub/sub and scripting enabled. Configure load balancer affinity for Socket.IO polling, WebSocket upgrades and one trusted proxy hop. Without Redis, use a single worker: presence, broadcasts and rate limits stay local.
- Configure restart on failure. Redis loss terminates the configured worker so it cannot keep stale chat permissions. SIGTERM/SIGINT stop traffic and close sockets, Redis and Postgres; allow more than the 15-second shutdown deadline.
- Probe `/health/live` for process liveness and `/health/ready` for traffic routing (PostgreSQL, configured Redis and drain state; 503 on failure). Keep the existing `/api/status` for compatibility.
- Set a random `METRICS_TOKEN` secret to expose `/metrics` with HTTP Bearer authentication. Without it the endpoint returns 404. Scrape each instance privately under the Prometheus job name `neara` using a credentials file, load [alert rules](ops/neara.rules.yml) and configure Alertmanager routing. Tune the thresholds against real traffic. Correlate slow requests and server errors using the `X-Request-Id` response header and JSON logs.
- Verify using `npm test`, `NEARA_TEST_DB=1 node --test test/phase1.integration.test.js` (local PostGIS) and `NEARA_TEST_REDIS=1 node --test test/infrastructure.test.js` (local redis-server, temporary private socket). These check correctness, not production throughput.

### Promoted listings

Configure these server variables consistently before switching on. The price is an example only, not a default.

```dotenv
PROMOTIONS_ENABLED=false
PROMOTION_PRICE_NGWEE=2500
PROMOTION_DAYS=7
PROMOTION_REVIEWER_IDS=
PROMOTION_PAYMENT_INSTRUCTIONS=
```

Supply comma-separated reviewer user IDs and public payment instructions, including how to associate a payment with the request ID. Never include private credentials. The example price is ZMW 25.00; durations are 1-30 days. Set `PROMOTIONS_ENABLED=true` and restart only when the manual payment process is operational.

Verified owners open their active listing, select **Promote listing** and request the displayed quote. Amount and duration are stored with the request. Reviewers open **Settings > Promotion payments**, match the request ID and exact amount to an independently verified payment, and record its unique transaction reference. They cannot approve their own requests. The app neither collects money nor issues refunds. Handle unmatched payments, rejected requests and refunds manually. Confirmed requests remain in `listing_promotions` for reconciliation even after a listing is deleted.

One eligible, labeled sponsored listing rotates on first-page All feed requests; the organic cursor, search and For You ranking are unchanged. Only active, unblocked, non-hidden listings qualify. Placement time continues while paused. Disabling promotions hides the slot and stops new requests and reviews without deleting records or pausing the clock.

### SMS verification rollout

Run `npm run db:migrate:sms` on existing databases before deploying the updated server. The migration depends on the phone verification table from the baseline schema. Restart all replicas with matching secrets. Production refuses the sandbox username. Only set a sender ID if it is approved for the destination. Never enable `SMS_DEV_FALLBACK` outside local development.

- A pending reservation is committed before calling the provider. PostgreSQL enforces a 60-second cooldown and at most six requests per 15 minutes per account and per normalized number, including provider failures. The latest accepted code is usable for ten minutes, once, with at most five guesses. A failed resend leaves the previous accepted code usable until expiry.
- Africa's Talking requests have an abort deadline and a per-worker concurrency cap. Set the cap based on total replicas and provider capacity. Overload fails fast; do not retry uncertain sends automatically. Use Redis for shared IP limits across replicas. Schedule periodic deletion of expired OTP rows older than 24 hours in bounded batches using the expiry index.
- Monitor `neara_sms_submission_seconds_count` by outcome. Accepted submissions (100, 101, 102) are not delivery receipts. Check the provider delivery report and verify a received code in the app before a live rollout.
- Run `node --test test/sms.test.js` for simulated provider tests, plus the local PostGIS suite above for reservation races. These tests never contact an SMS provider.

## API Endpoints

All mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) must use `Content-Type: application/json` (or `multipart/form-data` for file uploads). Requests with other content types are rejected with `415`.

Protected routes require an active session (log in first via `/api/auth/login`).

### Authentication

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/auth/register` | — | Register with email + password |
| POST | `/api/auth/login` | — | Login (sets session cookie) |
| POST | `/api/auth/logout` | — | Destroy session |
| GET | `/api/auth/me` | ✓ | Get current user |
| GET | `/api/auth/google` | — | Start Google OAuth flow |
| GET | `/api/auth/google/callback` | — | Google OAuth callback |
| GET | `/api/auth/facebook` | — | Start Facebook OAuth flow |
| GET | `/api/auth/facebook/callback` | — | Facebook OAuth callback |
| POST | `/api/auth/verify-email` | — | Verify code in the signup session |
| POST | `/api/auth/send-verification` | — | Send verification email |
| POST | `/api/auth/forgot-password` | — | Send password reset email |
| POST | `/api/auth/reset-password` | — | Reset password with token |
| POST | `/api/auth/change-password` | ✓ | Change password |
| POST | `/api/auth/phone/send-code` | ✓ | Send SMS verification code |
| POST | `/api/auth/phone/verify-code` | ✓ | Verify SMS code |

### Users

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/users/profile` | ✓ | Get own profile |
| PATCH | `/api/users/profile` | ✓ | Update profile fields |
| POST | `/api/users/avatar` | ✓ | Upload profile photo (multipart) |
| GET | `/api/users/:userId` | ✓ | Get user by ID |
| GET | `/api/users/settings` | ✓ | Get notification + privacy settings |
| PATCH | `/api/users/settings` | ✓ | Update settings |

### Listings

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/listings` | — | Browse listings (filter by type, category, location, search) |
| GET | `/api/listings/:id` | — | Get listing by ID |
| GET | `/api/listings/user/:userId` | — | Get listings by user |
| POST | `/api/listings` | ✓ | Create listing |
| PUT | `/api/listings/:id` | ✓ | Update listing |
| DELETE | `/api/listings/:id` | ✓ | Delete listing |

### Conversations & Messages

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/conversations` | ✓ | List user's conversations |
| POST | `/api/conversations` | ✓ | Get or create conversation |
| GET | `/api/conversations/:id/messages` | ✓ | Get messages in conversation |
| POST | `/api/conversations/:id/messages` | ✓ | Send message (text and/or attachment fields) |
| POST | `/api/conversations/:id/attachments` | ✓ | Upload attachment (multipart), returns attachment ID |
| GET | `/api/conversations/:id/attachments/:messageId` | ✓ | Download a sent attachment |

### Trades

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/trades` | ✓ | List user's trades |
| GET | `/api/trades/:id` | ✓ | Get trade by ID |
| POST | `/api/trades` | ✓ | Create trade proposal |
| PATCH | `/api/trades/:id/status` | ✓ | Update trade status |

### Reviews

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/reviews/user/:userId` | — | Get reviews for a user |
| POST | `/api/reviews` | ✓ | Submit review |

### Notifications (in-app)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/notifications` | ✓ | List notifications |
| GET | `/api/notifications/unread-count` | ✓ | Unread count |
| PATCH | `/api/notifications/:id/read` | ✓ | Mark one as read |
| PATCH | `/api/notifications/read-all` | ✓ | Mark all as read |
| DELETE | `/api/notifications/:id` | ✓ | Delete notification |

### Push Notifications

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/push/vapid-public-key` | — | Get VAPID public key |
| POST | `/api/push/subscribe` | ✓ | Save push subscription |
| DELETE | `/api/push/unsubscribe` | ✓ | Remove push subscription |

### Favorites

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/favorites` | ✓ | List favourited listings |
| POST | `/api/favorites` | ✓ | Add favourite |
| DELETE | `/api/favorites/:listingId` | ✓ | Remove favourite |

### Images

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/images/upload` | ✓ | Upload listing images (up to 5, multipart) |

---

## Real-time Events (Socket.io)

The server emits/receives these events on authenticated socket connections:

| Event | Direction | Description |
|-------|-----------|-------------|
| `join_conversation` | Client → Server | Join a conversation room |
| `leave_conversation` | Client → Server | Leave a conversation room |
| `new_message` | Server → Client | Broadcast new message to room |
| `typing` | Client → Server | Typing indicator |
| `typing_update` | Server → Client | Broadcast typing state |

Presence tracking distinguishes connected devices from visible chats. A visible conversation on any connected device suppresses push for that conversation.

---

## Push Notifications

Push notifications use the [Web Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) with VAPID keys.

**Flow:**
1. Frontend registers `/sw.js` as a service worker
2. User enables push in Settings → browser permission prompt
3. Frontend subscribes via `PushManager.subscribe()` and POSTs the subscription to `/api/push/subscribe`
4. When a message is sent, the server checks for a visible conversation socket. If none is visible, `pushService.sendPushToUser()` delivers a notification
5. Expired subscriptions (HTTP 410/404 from the push service) are automatically cleaned up from the DB

To generate VAPID keys for a new deployment:

```bash
node -e "const wp = require('web-push'); const k = wp.generateVAPIDKeys(); console.log(k);"
```

Copy the output into `.env` as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.

---

## Database Schema

Core tables:

| Table | Description |
|-------|-------------|
| `users` | Accounts, profiles, verification flags |
| `listings` | Offers and needs posted by users |
| `conversations` | Chat threads between two users |
| `messages` | Messages with optional attachment fields |
| `trades` | Trade proposals and status |
| `reviews` | Post-trade ratings |
| `notifications` | In-app notification records |
| `notification_settings` | Per-user push/email/SMS preferences |
| `push_subscriptions` | Web Push endpoint + VAPID keys per device |
| `interests` | Predefined interest categories |
| `user_interests` | User↔interest relationships |
| `favorites` | Saved listings |
| `user_activities` | Activity feed records |

---

## Running Tests

```bash
cd views
npm test            # run all tests once
npm run test:watch  # watch mode
```

176 tests across 15 test files covering:
- Auth flows (login, register, OAuth)
- User settings (profile, avatar upload, push notification toggle)
- Chat (message send, attachment upload, emoji picker)
- Trade and review flows
- Push notification hook (`usePushNotifications`)
- Pull-to-refresh hook

---

## Security

- **Session cookies** — `HttpOnly`, `SameSite=Strict`; `Secure` flag only when `SECURE_COOKIE=true` (actual HTTPS)
- **HSTS** — only sent when `SECURE_COOKIE=true` (avoids Safari caching HSTS over HTTP in dev)
- **Content-Type guard** — `requireJson` middleware rejects mutating requests that are not `application/json` or `multipart/form-data`
- **Helmet** — CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy
- **Rate limiting** — auth and OTP endpoints protected
- **bcrypt** — password hashing (salt rounds 12)
- **Parameterised queries** — no raw string interpolation into SQL
- **Input validation** — express-validator on all inputs
- **trust proxy** — set to `1`; required when deployed behind a load balancer (Render, Heroku, etc.)

### Production checklist

- [ ] Set `SECURE_COOKIE=true` and serve over HTTPS
- [ ] Set `NODE_ENV=production`
- [ ] Set strong random values for `SESSION_SECRET` and `JWT_SECRET`
- [ ] Set `CORS_ORIGIN` and `FRONTEND_URL` to your production domain
- [ ] Configure Cloudinary, email, Twilio, and VAPID keys
- [ ] Run `npm run build` to bundle the frontend

---

## Future Features

### 💰 Monetization Options (for sustainability)

- [ ] **Premium Membership** — ad-free experience, unlimited listings, priority support, and advanced analytics
- [x] **Promoted Listings** — boost listing visibility for greater reach
- [ ] **Local Business Partnerships** — sponsored content from neighborhood shops and businesses
- [ ] **Freemium Model** — basic features free; charge for premium upgrades

### 💳 Payment & Value Exchange

- [ ] **Neara Credits** — in-app currency for easier bartering and transactions
- [ ] **Multiple Trade Options** — support for barter, cash, credits, or a combination
- [ ] **Escrow Service** — secure holding of value for high-stakes trades
- [ ] **Digital Receipts** — downloadable transaction records for completed trades
- [ ] **Tips / Donations** — allow users to support community members directly

### 🔔 Notifications & Communication

- [ ] **In-app Notification Bell** — real-time notification feed without needing push permissions
- [ ] **Email Digests** — weekly summaries of nearby listings and community activity
- [ ] **Video / Voice Chat** — built-in calling for complex skill-sharing negotiations

### 🤝 Social & Community Features

- [ ] **Events Calendar** — coordinate yard sales, swap meets, and skill-sharing workshops
- [ ] **Community Groups** — create or join groups based on shared interests (gardening, DIY, parenting, etc.)
- [ ] **User Following** — follow neighbors you trade with frequently
- [ ] **Community Feed** — local announcements, news, and success stories

### ✨ Convenience & UX

- [ ] **Scheduling System** — built-in calendar to arrange pickups, deliveries, and meetups
- [ ] **QR Code Profiles** — instantly share your profile or a listing via QR code
- [ ] **Multi-photo Upload** — allow more than one image per listing
- [ ] **Video Support** — short demo videos to showcase skills or items
- [ ] **Progressive Web App (PWA)** — installable, offline-capable app experience on mobile
- [x] **Report & Block** — flag listings, accounts and messages; manage blocks and report status in Settings > Safety

---

## Deployment

The backend serves the built React frontend from `views/dist/`. Build and start:

```bash
npm run build   # installs views deps + runs vite build
npm start       # node server.js  — listens on PORT (default 3000)
```

On platforms like **Render** or **Heroku**, set:
- Build command: `npm run build`
- Start command: `npm start`
- Environment variable: `SECURE_COOKIE=true` (enables HTTPS-only cookies and HSTS)

---

## Authors

👤 **Sonick Mumba**

- GitHub: [@Sonickmumba](https://github.com/Sonickmumba)
- LinkedIn: [sonickmumba](https://www.linkedin.com/in/sonickmumba)

---

## License

MIT — see [MIT.md](MIT.md).
