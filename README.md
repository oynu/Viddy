# Viddy — Multi-Platform Liquid Glass Video Auto-Publisher

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/oynu/Viddy)

**Viddy** is a cloud-ready **Netlify** web app (with full local mode support) for uploading and auto-publishing short-form videos to **7 social platforms** at once — wrapped in an interactive **Black, White & Purple Liquid Glass** 3D studio.

---

## Supported Platforms & Zero-Friction Connections

| Platform | How You Connect | Developer App Required? |
|---|---|---|
| **YouTube Shorts** | **1-Click Sign in with Google** (logs you in + links YouTube automatically) | 1-time Google OAuth Client ID/Secret |
| **Bluesky** | **Instant Handle + App Password** (works immediately on deploy) | **None (0 setup)** |
| **TikTok** | 1-Click TikTok OAuth 2.0 + PKCE (Direct Post or auto-fallback to Creator Drafts) | TikTok Developer App *or* 1-Key Bridge |
| **Instagram Reels** | 1-Click **Continue with Meta** (auto-links Business/Creator IG) | Meta App *or* 1-Key Bridge |
| **Facebook Reels** | Connected automatically by the same 1-Click **Continue with Meta** | Meta App *or* 1-Key Bridge |
| **X (Twitter)** | 1-Click X OAuth 2.0 + PKCE native video tweet publishing | X Developer App *or* 1-Key Bridge |
| **LinkedIn** | 1-Click LinkedIn OAuth 2.0 native video post publishing | LinkedIn App *or* 1-Key Bridge |
| **All-in-One Shortcut** | **Universal 1-Key Bridge** ([getlate.dev](https://getlate.dev)): paste 1 API key → 1-click OAuth for every platform | **None (0 developer apps)** |

---

## Highlights

- **Netlify-Native Serverless Architecture**:
  - **Vite + React** frontend with interactive 3D physics `<LiquidGlassCanvas />`
  - **Chunked Large-Video Uploads** (3 MB chunks into **Netlify Blobs**) — bypasses serverless payload limits and streams videos back with full HTTP `Range` (`206 Partial Content`) playback
  - **15-Minute Background Publishing** via Netlify Background Functions (`publish-background.mts`)
  - **Encrypted Per-User Credentials** — OAuth tokens are AES-256-GCM encrypted in Netlify Blobs behind HMAC-signed `HttpOnly` session cookies
  - **AI Viral Metadata** — automatically uses **Netlify AI Gateway** (with instant zero-latency heuristic fallback) to craft hook titles, reach hashtags, and pinned comments

---

## Deploy to Netlify (2 Minutes)

### Option 1: Git Continuous Deployment (Recommended)
1. Push this repo to GitHub (`oynu/Viddy`).
2. Go to [app.netlify.com](https://app.netlify.com) → **Add new project → Import an existing project → GitHub → `oynu/Viddy`**.
3. Netlify reads [`netlify.toml`](netlify.toml) automatically (`base = "frontend"`, `command = "npm run build"`, `publish = "dist"`, functions in `frontend/netlify/functions`).
4. Click **Deploy** — your live app is ready! **Bluesky** works immediately with zero env vars.

### Option 2: Enable 1-Click "Sign in with Google" (YouTube Shorts)
1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), enable **YouTube Data API v3**, and create an **OAuth 2.0 Client ID (Web application)**.
2. Add this **Authorized redirect URI** (also copyable inside Viddy's Accounts modal):
   ```text
   https://<your-site>.netlify.app/api/auth/google/callback
   ```
3. In Netlify → **Project configuration → Environment variables** (Scope: **Functions**), add:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `SESSION_SECRET` *(any random 32+ character string)*
4. Trigger a redeploy. Clicking **Sign in with Google** now logs you into Viddy and connects YouTube Shorts in one click.

### Option 3: Connect TikTok, Instagram, Facebook, X & LinkedIn with Minimal Work
- **Easiest (Zero Developer Apps):** Inside Viddy, open **Accounts → 1-Key All Platforms**, paste a free API key from [getlate.dev](https://getlate.dev) (or set `LATE_API_KEY` in Netlify env vars), and click **Connect** on any platform.
- **Direct Free OAuth (Zero Middleman):** Add the provider's keys from [`.env.example`](.env.example) to Netlify Environment Variables (Scope: **Functions**) and redeploy. Viddy's Accounts modal provides one-click copyable Redirect URIs and console links for every platform.

---

## Local Development

### Netlify Full-Stack Local Dev
```bash
cd frontend
npm install
npx netlify-cli dev
```

### Legacy Local Python Mode (Optional)
The original local Python FastAPI + browser-automation backend remains intact under `backend/`:
```bash
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
python run_viddy.py
```

---

## Security & Privacy

- OAuth access & refresh tokens are encrypted at rest with **AES-256-GCM** and never sent to the browser.
- Session cookies use `HttpOnly`, `Secure`, `SameSite=Lax`, and HMAC-SHA256 signatures.
- Video blobs are private by default and gated behind authenticated sessions or short-lived HMAC-signed URLs for platform pulls.
- Deploy Previews use isolated Netlify Blob stores (`*-preview`) so preview deploys never touch production user data.

---

## Contributors

- **[@oynu](https://github.com/oynu)** — Creator & Project Lead
- **[Antigravity](https://github.com/google-deepmind)** (Google DeepMind) — Netlify Serverless Architecture, Multi-Platform OAuth & Security Hardening

---

## License

MIT License.
