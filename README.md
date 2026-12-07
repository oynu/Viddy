# Viddy — Multi-Platform Liquid Glass Video Auto-Publisher

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/oynu/Viddy)

**Viddy** is a 100% free, per-user isolated **Netlify** web app for uploading and auto-publishing short-form videos to **7 social platforms** — wrapped in an interactive **Black, White & Purple Liquid Glass** 3D studio.

---

## Supported Platforms (100% Free Direct Login — Zero Middleman)

| Platform | How Each User Connects | Cost |
|---|---|---|
| **YouTube Shorts** | **1-Click Sign in with Google** (signs in + links their YouTube channel) | $0 forever |
| **Bluesky** | **Direct Sign-In** (handle + App Password — works immediately with 0 setup) | $0 forever |
| **TikTok** | **1-Click TikTok OAuth 2.0 + PKCE** (direct post or auto-fallback to Drafts) | $0 forever |
| **Instagram Reels** | **1-Click Continue with Meta** (Business/Creator accounts) | $0 forever |
| **Facebook Reels** | Connected automatically by the same **1-Click Continue with Meta** | $0 forever |
| **X (Twitter)** | **1-Click X OAuth 2.0 + PKCE** | Free tier |
| **LinkedIn** | **1-Click LinkedIn OAuth 2.0** | $0 forever |

Every platform also supports **Quick Share** (1-click copy AI viral caption & hashtags + open platform / native share sheet) with zero login required.

---

## Highlights

- **Strict Per-User Isolation**: Every visitor gets their own HMAC-signed `HttpOnly` session cookie and AES-256-GCM encrypted credentials in Netlify Blobs. Nobody can ever access another user's accounts or videos.
- **Chunked Large-Video Uploads**: Splits videos into 3 MB chunks in **Netlify Blobs** and streams back with HTTP `Range` (`206 Partial Content`) playback.
- **15-Minute Background Publishing**: Netlify Background Functions (`publish-background.mts`) upload to all selected platforms in parallel.
- **AI Viral Metadata**: Uses **Netlify AI Gateway** automatically (with zero-latency heuristic fallback).

---

## Enable 1-Click Sign in with Google (YouTube Shorts — Free, 2 Minutes)

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), enable **YouTube Data API v3**, and create an **OAuth 2.0 Client ID (Web application)**.
2. Add this **Authorized redirect URI**:
   ```text
   https://<your-site>.netlify.app/api/auth/google/callback
   ```
3. In Netlify → **Project configuration → Environment variables** (Scope: **Functions**), add:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `SESSION_SECRET` *(any random 32+ character string)*
4. Trigger a redeploy. Every visitor can now click **Sign in with Google** and publish to their own YouTube Shorts channel for $0 forever.

See [`.env.example`](.env.example) to enable TikTok, Instagram/Facebook, X, or LinkedIn the same way.

---

## Local Development

```bash
cd frontend
npm install
npx netlify-cli dev
```

Or run the optional legacy local Python mode (`backend/`):
```bash
python run_viddy.py
```

---

## Contributors

- **[@oynu](https://github.com/oynu)** — Creator & Project Lead
- **[Antigravity](https://github.com/google-deepmind)** (Google DeepMind) — Netlify Serverless Architecture, Direct OAuth & Security Hardening

---

## License

MIT License.
