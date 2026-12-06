# Education Revolution Institute — Production Deployment & Operations Guide

## 1. Environment Variables (Server-Side Only)
Configure secrets in your hosting / AI Studio Secrets panel (never prefix secrets with `VITE_`):

### Authentication, Sessions & Persistence
- `SESSION_SECRET`: Strong random HMAC-SHA256 secret (minimum 32 characters) for signing `eri_session` HttpOnly cookies and Bearer session tokens.
- `SESSION_TTL_HOURS`: Session expiration window (default `24`).
- `ERI_DB_PATH`: Optional custom filesystem path for the SQLite auth/notifications/admissions database (`data/eri_auth_erp.sqlite` by default).

### Email OTP (Activation & Password Recovery) & Admin Alerts (Resend)
- `RESEND_API_KEY`: Enables Resend transactional emails for 6-digit Gmail/Email OTP (First-Time Account Activation & Forgot Password recovery), password-change security alerts, and automated admin admission/enquiry notifications.
- `NOTIFY_FROM_EMAIL`: Verified sender address for Resend (e.g., `ERI Admissions <no-reply@your-verified-domain.com>`).
- `ADMIN_ALERT_EMAIL`: Destination administrator inbox for enquiry/registration alerts.
- Normal daily login uses Registered Mobile Number + Personal Password without requiring an OTP.

### AI, Live Studio & Messaging
- `GEMINI_API_KEY`: Enables teacher PDF/topic AI question generation (`/api/ai/generate-questions`) and student adaptive learning recommendations (`/api/ai/adaptive-recommendations`).
- `WHATSAPP_ACCESS_TOKEN` & `WHATSAPP_PHONE_NUMBER_ID`: Enables official Meta WhatsApp Business Cloud API fee reminders and broadcast notifications (`POST /api/whatsapp/dispatch`).
- `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`: Configures LiveKit WebRTC SFU room streaming alongside the real-time Firestore classroom whiteboard & Q&A chat.

### Online Payments (Intentionally Disabled in Phase 2)
- `RAZORPAY_ENABLED="false"`: Razorpay checkout, signature verification, and webhooks return HTTP `503` in Phase 2. Offline/counter fee receipts remain active in **Fee Management**.

## 2. Super Admin (+91 7319785754) & Firebase Console Setup
1. Open **Portal Login → Admin tab**.
2. On first deployment (`initialized: false`), enter **`+91 7319785754`** and create your strong Super Admin password (hashed via bcrypt cost 12; never stored in plaintext or hardcoded in source).
3. Public admin registration for any other mobile number is blocked (`403`).
4. Open **Firebase Console → Authentication → Sign-in method**:
   - Ensure **Email/Password**, **Google**, and optionally **Phone** providers are enabled.
   - Add your production custom domain to **Authentication → Settings → Authorized domains**.
5. Bootstrap Google Admin (`educationrevolution90@gmail.com`) continues to receive `admin` role upon verified Google sign-in.

## 3. Firestore Rules & Verification Commands
Before any deployment, validate and run the full test/lint/build suite:
```bash
npx eslint firestore.rules
bun test firestore.rules.test.ts tests/eri.integration.test.ts
npm run lint
npm run build
```

## 4. Production Server Start
Build the Vite frontend and start the Express server on port `3000`:
```bash
npm run build
npm start
```
The server validates both `eri_session` cookies/Bearer tokens and Firebase ID tokens via `firebase-admin/auth`, enforces role & self-only access controls, and serves `dist/index.html` for all SPA routes.

## 5. Custom Classroom Assets Note
On the Portal Login branding panel (`src/pages/LoginPage.tsx`), the authentic classroom photograph (`IMAGES.smartBoardHeart`) is served directly from `/public/assets/classroom-pic.png` (or configured asset path).
