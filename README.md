# JAI PAUL SALON — Digital Loyalty Club

A complete, dependency-light loyalty platform for **Jai Paul Salon**: a responsive customer website, a printable QR poster, and a staff counter console — all backed by one Node.js server.

Customers scan a QR code, get a digital loyalty card in their browser (no app), collect stamps on every visit, spin a prize wheel, buy value packages, refer friends and receive automatic win-back offers. Staff issue rotating counter QR codes, find members, add stamps, redeem rewards, use package credits and send “We miss you” offers.

---

## Quick start

```powershell
# from the project folder
npm install
npm start
```

Or run the server directly (useful if PowerShell blocks `npm.ps1`):

```powershell
node server.js
```

Or double-click **`Start-Salon.bat`** — it installs dependencies if needed, starts the server in a minimized window and opens the staff console in your browser.

| Page | URL |
| --- | --- |
| Customer site (loyalty card, wheel, packages, referrals) | `http://localhost:3000/` |
| Staff console (PIN: `2580`) | `http://localhost:3000/staff` |
| Print-ready A4 QR poster | `http://localhost:3000/poster` |
| Health check | `http://localhost:3000/api/health` |
| Printable join QR (PNG) | `QR_SALON.png` (also `public/assets/qr-salon.png`) |

The server binds `0.0.0.0:3000` so phones on the same Wi-Fi can open it from `http://<your-PC-LAN-IP>:3000`.

---

## Demo mode

Demo mode is on by default (`DEMO_MODE=true`):

- **Staff PIN:** `2580` (change with `STAFF_PIN`). In demo mode the PIN hint is shown on the staff login screen.
- **OTP sign-in:** the 6-digit code is returned by the API and shown on screen instead of being sent by SMS.
- **Payments:** the “Pay & activate” checkout is simulated and packages activate instantly.

Seeded demo members on first run:

| Member | Phone | Birthday | Notes |
| --- | --- | --- | --- |
| Rahul Verma | `9876543210` | 28 December | 3/5 stamps, active 10% spin reward, 5-Haircut package with 3/5 credits left. Opens his card in December → birthday gift. |
| Sneha Kapoor | `9876501234` | 14 June | Dormant for 52 days → eligible for the “We miss you” win-back offer. |
| Arjun Mehta | `9811122233` | 9 March | 4/5 stamps, 1 Spin & Win ready. |

Try the full loop in 60 seconds:

1. Open `http://localhost:3000/` and join with any 10-digit Indian mobile number. You get a welcome spin and a personal referral code.
2. Tap **Spin now** / the wheel, then buy a package from **Value packages**.
3. Open `/staff`, unlock with `2580`, and show the counter QR. On the customer’s phone, either open the QR link or tap **Scan counter QR** on the website (My Card section) and point it at the counter screen — the stamp lands automatically. Staff can also look up the member by code / phone / name and press **+ Add stamp**.
4. Press **Run win-back check** to generate Sneha’s 20% off + free head massage offer.

> Demo data is stored in `data/db.json` and is created automatically when the server first starts. Stop the server and delete `data/db.json` to reseed.

---

## Features

- **QR scan → loyalty card:** each customer gets a card code (`JPS-XXXXXX`), a counter-pass QR and a downloadable QR PNG.
- **Scan counter QR on the website (customer side):** the **My Card** section has an “At the salon now?” card with **Scan counter QR** and **Use a photo instead**. A signed-in member scans the rotating counter QR shown on the staff screen and the stamp lands automatically (with the Spin & Win). Guests can scan first — the token is stored, then applied automatically the moment they join or sign in. Live camera preview runs on HTTPS / localhost; on a plain `http://192.168.x.x` Wi-Fi address it opens the phone camera for a photo instead, decoded on-device. Member-pass, join and unrelated QRs are rejected with a clear reason; expired tokens and the 8-hour cooldown show the server’s explanation.
- **5 stamps → free haircut:** every visit stamp advances the card; the 5th stamp unlocks a **Free Haircut** reward automatically and resets the card. Cooldown of 8 hours per customer prevents accidental double stamps.
- **Spin & Win every visit:** each visit stamp earns one spin (plus one welcome spin on joining). 8 weighted prizes: 5/10/15% off, extra stamp, free head massage, free beard trim, hair serum, surprise gift. Rewards land in the rewards wallet with codes and expiry dates.
- **Birthday gift:** adding a birthday in the birthday month automatically issues a birthday-month reward (free hair spa + 20% off styling).
- **Value packages:** 5-Haircut Package (₹1,499), Glow Facial Package (₹2,499), Monthly Membership (₹999). Buying a package adds credited sessions (`Haircut`, `Facial`, `Cleanup`) to the card; staff redeem one credit at a time with **Use 1**.
- **Refer & Earn:** every member gets a referral code and link. When a friend joins with the code, **both** sides receive a bonus stamp.
- **“We miss you” win-back:** members with no visit for 45+ days automatically qualify for 20% off + free head massage. Staff can run the check in one click, or the offer is granted when a dormant member opens their card. Each member gets a fresh offer at most once every 30 days.
- **Live updates:** the customer card is refreshed over Server-Sent Events (`/api/members/stream`) plus a low-frequency fallback poll, so stamps and redemptions appear without a reload.
- **Staff console:** rotating counter check-in QR (120s HMAC tokens, auto-refreshed before expiry), member search by code / phone / name, stamping, reward redemption, package credit use, activity timeline, stats, win-back runner, WhatsApp share links.
- **QR scanning in staff console:** live camera scan where the browser allows it (HTTPS or localhost), automatic phone-camera photo capture on plain HTTP Wi-Fi (`<input capture>`), and **Upload QR** screenshot/photo decode — all decoded locally with bundled `jsQR`. Black previews, frozen frames and denied permissions are detected and explained; multiple cameras can be switched. The same reader powers the customer **Scan counter QR** card with its own labels.
- **Print-ready poster:** `/poster` renders an A4 portrait poster whose QR points to the join page; the QR base follows `PUBLIC_URL`, the LAN address, or the current origin.
- **Cross-browser / responsive:** modern Chrome, Edge, Safari and Firefox on phone, tablet and desktop; no frontend framework or build step.

---

## Configuration

Set environment variables before `npm start` (PowerShell example: `$env:PORT='8080'; $env:STAFF_PIN='4821'; node server.js`).

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address (LAN access for phones). |
| `PUBLIC_URL` | empty | Canonical public origin, e.g. `https://salon.example.com`. Used in generated QR codes and allowed link bases. |
| `STAFF_PIN` | `2580` | Staff console PIN. Change this before real use. |
| `DEMO_MODE` | `true` | `true` returns OTP codes in the API / UI. Set `false` only after wiring a real SMS sender. |
| `SEED_DEMO` | `true` | Seeds the three demo members when the database is empty. |
| `JPS_DB` | `data/db.json` | Path to the JSON database file. |
| `CHECKIN_SECRET` | random per start | HMAC secret for counter check-in tokens. Set a fixed value to keep tokens valid across restarts or multiple processes. |
| `LOG_REQUESTS` | off | `1` logs each request with status and duration. |

---

## QR codes

### Printable join QR

`QR_SALON.png` (repo root) and `public/assets/qr-salon.png` are generated at 1200×1200 with the encoded URL:

```
http://192.168.29.111:3000/?join=1&src=qr
```

This is the first Wi-Fi/LAN IPv4 address of the build machine and port 3000. Regenerate whenever your IP, port, domain or deployment changes:

```powershell
npm run qr                              # LAN IP → port, else localhost
npm run qr -- http://192.168.1.20:3000  # explicit base
$env:PUBLIC_URL='https://salon.example.com'; npm run qr
```

Phones must be on the same Wi-Fi as the PC and able to reach port 3000 (allow Node.js through Windows Firewall). A QR pointing at `localhost` will open only on the PC itself.

`/poster` is laid out for A4 portrait and prints on a single page. In the browser print dialog, turn on **Background graphics** (or use Save as PDF) so the cream background and dark perks band print correctly.

### Counter check-in QR

Open `/staff` on the counter tablet or phone. The console shows a rotating QR that opens `/?checkin=<signed-token>` on the customer’s phone. Tokens are valid for 120 seconds; the console auto-refreshes shortly before expiry and has a manual **New QR now** button. Choose the Wi-Fi/LAN base in the dropdown so customer phones can reach it.

Each customer can claim a stamp once per 8 hours. The customer must be signed in on their phone (card token in the browser).

Three ways a visit stamp lands automatically:

1. **Customer scans with the phone’s native camera app** — the QR opens `/?checkin=<token>`; the site stores the token, auto-claims it if signed in, or applies it right after joining / OTP sign-in.
2. **Customer taps Scan counter QR on the website** (My Card section) — live preview points at the counter screen, or on plain HTTP Wi-Fi a phone photo of the counter QR is decoded on-device; the stamp is added automatically (token valid 120 seconds, refreshed automatically by the staff console).
3. **Staff presses + Add stamp** after finding the member (code / phone / name / scanning their pass QR).

If a scanned token expires or the customer already collected a stamp within 8 hours, the site shows the exact reason instead of failing silently.

### Camera access note (and black-preview fix)

Live camera preview (`getUserMedia`) only works in a **secure context**: `http://localhost` / `http://127.0.0.1`, or an `https://` origin. Chrome and Edge hide `navigator.mediaDevices` on a plain `http://192.168.x.x` LAN address, which is why a "Scan QR" button there would otherwise show a black box or a browser error.

The staff console handles this automatically:

- **On `http://192.168.x.x` (phone or PC over Wi-Fi)** — tapping **Scan QR** opens the phone's own camera app through `<input type="file" capture="environment">`. Take a photo of the member's QR; the image is decoded locally in the browser with `jsQR` and the member opens. No HTTPS, no app, no upload to the server.
- **On `https://` or `http://localhost`** — **Scan QR** shows the live preview. The preview stays hidden until real frames arrive (never a black waiting box). If the camera produces black frames for more than 5.5 seconds, freezes, or stops, the console closes the preview and explains the cause instead of leaving a black screen. If more than one camera exists, **Switch camera** appears in the scan bar (for example to skip a black Windows Hello / IR camera).
- **Upload QR** works everywhere: choose a screenshot or photo of the QR (gallery or camera on phones), decoded on-device with `jsQR`. Busy camera photos are retried on full frame and center crops.
- **Permission blocked in Chrome** — tap the lock/camera icon in the address bar → **Camera → Allow**, reload, then **Scan QR**. The console shows this instruction if permission is denied.
- **Customer site** — the My Card **Scan counter QR** card uses the same reader and watchdogs, with customer-facing labels: on HTTP Wi-Fi it opens the phone camera (`capture="environment"`) for a photo of the counter QR; **Use a photo instead** picks a screenshot from the gallery on any connection.
- For live preview on phones, serve the app over HTTPS (reverse proxy such as Caddy or nginx, or a tunnel) and set `PUBLIC_URL` to that HTTPS origin.

---

## Going live: what is simulated

This build is production-shaped but demo-mode by default. Before using it with real customers:

1. **Payments** — package checkout is simulated in `POST /api/members/me/packages/:id/buy` (`method: 'demo'`). Wire Razorpay / PhonePe / UPI collect there, verify the payment signature server-side, and only then activate package credits. Do not mark packages paid from client-side confirmation alone.
2. **OTP / SMS** — `POST /api/auth/request-otp` returns `demoCode` in demo mode and displays it in the UI. Integrate an SMS provider (MSG91, Twilio, Gupshup, etc.), stop returning the code, and set `DEMO_MODE=false`.
3. **Staff security** — the staff PIN is a single shared secret with a session token kept in `sessionStorage`. For a real salon put the app behind HTTPS, set a strong `STAFF_PIN` (or replace with per-staff accounts), and restrict `/staff` / `/api/staff/*` at the proxy if needed.
4. **Storage** — the JSON file database is fine for a single salon and low volume. For multiple locations or concurrent traffic, move to SQLite/Postgres; the loyalty logic lives in `src/loyalty.js`.
5. **Notifications** — WhatsApp share buttons use `wa.me` links staff/customers tap manually; automated WhatsApp/SMS templates need a provider integration.

---

## Testing

```powershell
npm test        # end-to-end API smoke test, isolated port + temp DB
npm run qr      # regenerate printable QR files
```

The smoke test (`scripts/smoke-test.js`) boots its own server on a free port with a temporary database and checks 14 groups: health/config, static pages/assets, QR PNG/SVG generation, join + referral bonus on both sides, OTP sign-in (demo code, wrong code rejection, unknown phone), staff login/overview/lookup, counter token issue + stamp + cooldown + tamper rejection, Spin & Win, package buy + staff credit use, 5-stamp free haircut + redemption + duplicate guard, win-back offer + cooldown, notifications/profile validation/auth guard, SSE push, and staff logout invalidation. Current result: **14 passed, 0 failed**.

---

## Project structure

```
jai-paul-salon/
├── server.js                 HTTP server, API routes, SSE, QR endpoint, static files
├── src/
│   ├── config.js             Salon settings, 8 spin prizes, 3 packages, env config
│   ├── db.js                 JSON database load/atomic save
│   └── loyalty.js            Stamps, rewards, spins, packages, referrals, win-back, seed data
├── public/
│   ├── index.html            Customer landing page + loyalty dashboard
│   ├── styles.css            Brand system, header, hero, loyalty card
│   ├── dashboard.css         Dashboard, QR pass, wheel, modals, toasts
│   ├── sections.css          How-it-works, packages, referrals, footer
│   ├── responsive.css        Tablet / phone breakpoints
│   ├── wheel.js              Canvas Spin & Win wheel
│   ├── app.js                Customer app: join, OTP, dashboard, spin, packages, counter QR scan, SSE
│   ├── staff.html            Staff console
│   ├── staff.css             Staff console styles
│   ├── staff.js              Staff logic: auth, counter QR, lookup, actions, win-back
│   ├── staff-scan.js         Shared camera + photo/upload QR decoding, black-preview watchdog (jsQR wrapper; also exposed as window.QrCamera)
│   ├── poster.html           Print-ready A4 QR poster
│   ├── favicon.svg           Salon monogram favicon
│   ├── assets/qr-salon.png   Generated printable join QR
│   └── vendor/jsQR.js        Browser QR decoder (copied from node_modules/jsqr)
├── scripts/
│   ├── generate-qr.js        Printable QR generator
│   └── smoke-test.js         End-to-end API smoke test
├── QR_SALON.png              Generated printable join QR (root copy)
├── Start-Salon.bat           One-click Windows launcher (starts server + opens staff console)
├── package.json
└── README.md
```

### Loyalty rules at a glance

| Rule | Value | Where |
| --- | --- | --- |
| Stamps per free haircut | 5 | `SETTINGS.stampsRequired` |
| Welcome spin | 1 on joining | `SETTINGS.welcomeSpin` |
| Spin per visit stamp | 1 | `claimCheckin` |
| Referral bonus | +1 stamp for referrer and friend | `SETTINGS.referralBonusStamps` |
| Check-in cooldown | 8 hours per member | `SETTINGS.checkinCooldownHours` |
| Counter QR validity | 120 seconds, HMAC-signed | `SETTINGS.checkinTokenTtlSeconds` |
| Win-back dormancy | 45+ days since last visit | `SETTINGS.winbackDays` |
| Win-back repeat cooldown | 30 days | `SETTINGS.winbackCooldownDays` |
| Reward expiry | 45 days (free haircut 60, birthday 30) | `SETTINGS.rewardExpiryDays` etc. |

### API summary

- `GET /api/health`, `GET /api/config`, `GET /api/qr?text=...&size=...&format=png|svg&download=1&filename=...`
- `POST /api/members/join` → `{ token, member }`
- `POST /api/auth/request-otp` → `{ ok, demoCode? }`; `POST /api/auth/verify-otp` → `{ token, member }`
- Member routes (`Authorization: Bearer <memberToken>`):
  - `GET/PATCH /api/members/me`
  - `POST /api/members/me/spin`
  - `POST /api/members/me/packages/:packageId/buy`
  - `POST /api/members/me/notifications/read`
  - `GET /api/members/stream?token=...` (SSE)
  - `POST /api/checkin` with `{ token }` (counter check-in token)
- Staff routes:
  - `POST /api/staff/login` `{ pin }` → `{ staffToken, expiresAt }`; `POST /api/staff/logout`
  - Staff-authenticated (`Authorization: Bearer <staffToken>`): `GET /api/staff/overview?q=`, `GET /api/staff/lookup?code=`, `GET /api/staff/members/:id`, `POST /api/staff/members/:id/stamp`, `POST /api/staff/members/:id/redeem-reward` `{ rewardId }`, `POST /api/staff/members/:id/use-package` `{ purchaseId, creditIndex }`, `POST /api/staff/winback/run`, `POST /api/staff/checkin-token` `{ base? }`

---

## Troubleshooting

- **Phone cannot open the QR link** — the server must be running (`Start-Salon.bat` or `npm start`) while the customer scans. Then confirm the PC and phone are on the same Wi-Fi, Windows Firewall allows Node.js on the port, and the QR uses the LAN IP (not `localhost`). Regenerate the QR or pick the Wi-Fi base in the staff console.
- **QR scan shows a black screen** — on a `http://192.168.x.x` address, live camera preview is blocked by Chrome; the updated **Scan QR** opens the phone camera for a photo instead. On `localhost`/`https`, the console now detects a black or frozen preview within ~6 seconds, closes it and shows the reason. Check the lens is not covered and no other app (Camera, Zoom, Teams) holds the camera; use **Upload QR** to snap or pick a photo at any time.
- **Customer scanned the counter QR but no stamp landed** — ask them to scan the fresh rotating QR on the counter screen (tokens live 120 seconds; tap **New QR now**), confirm they are signed in (guests are prompted to join/sign in and the scanned stamp is applied automatically), and check the 8-hour cooldown. A member-pass QR or join QR is rejected on purpose — only the counter screen QR carries a stamp token.
- **Chrome camera permission blocked** — address-bar lock/camera icon → Camera → Allow → reload. Or use **Upload QR** / **Use a photo instead** with a screenshot.
- **Fresh demo data** — stop the server, delete `data/db.json`, start again.
- **Demo mode turned off before SMS integration** — OTP sign-in will not show a code; set `DEMO_MODE=true` for testing.
