import type { Config, Context } from '@netlify/functions';
import { getProviderEnvStatus } from './_lib/oauth';
import {
  clearSessionCookie,
  getOrCreateSession
} from './_lib/session';
import {
  ALL_PLATFORMS,
  PlatformId,
  getUserAccountState,
  saveUserAccountState
} from './_lib/storage';

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname;

  // Logout clears signed session cookie
  if (path === '/api/auth/logout' && req.method === 'POST') {
    clearSessionCookie(context);
    return Response.json({ success: true });
  }

  const { userId } = getOrCreateSession(req, context);
  const state = await getUserAccountState(userId);
  const envStatus = getProviderEnvStatus();

  // -------------------------------------------------------------------------
  // GET /api/channels — Per-user isolated account status
  // -------------------------------------------------------------------------
  if (path === '/api/channels' && req.method === 'GET') {
    const platforms: Record<string, any> = {};
    for (const p of ALL_PLATFORMS) {
      const cred = state.platforms[p];
      platforms[p] = {
        connected: Boolean(cred?.connected),
        account_name: cred?.accountName || null,
        handle: cred?.handle || null,
        avatar_url: cred?.avatarUrl || null,
        connected_at: cred?.connectedAt || null
      };
    }

    return Response.json(
      {
        mode: 'netlify',
        user: state.profile || null,
        platforms,
        youtube: platforms.youtube,
        tiktok: platforms.tiktok,
        oauth_configured: {
          google: envStatus.google,
          tiktok: envStatus.tiktok,
          meta: envStatus.meta,
          x: envStatus.x,
          linkedin: envStatus.linkedin,
          bluesky: true
        },
        ai_gateway_active: Boolean(
          Netlify.env.get('OPENAI_BASE_URL') || Netlify.env.get('OPENAI_API_KEY')
        )
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/bluesky — Free, Direct, Per-User Bluesky Sign-In
  // -------------------------------------------------------------------------
  if (path === '/api/channels/bluesky' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as {
      identifier?: string;
      app_password?: string;
      pds_url?: string;
    };
    const identifier = (body.identifier || '').trim().replace(/^@/, '');
    const appPassword = (body.app_password || '').trim();
    const pdsUrl = (body.pds_url || 'https://bsky.social').trim().replace(/\/$/, '');

    if (!identifier || !appPassword) {
      return Response.json(
        { success: false, error: 'Enter your Bluesky handle and App Password.' },
        { status: 400 }
      );
    }

    try {
      const res = await fetch(`${pdsUrl}/xrpc/com.atproto.server.createSession`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: appPassword })
      });
      const data = (await res.json()) as any;
      if (!res.ok || !data?.did) {
        return Response.json(
          {
            success: false,
            error: data?.message || 'Invalid Bluesky handle or App Password.'
          },
          { status: 401 }
        );
      }

      const resolvedPds =
        data?.didDoc?.service?.find((s: any) => s.id === '#atproto_pds')?.serviceEndpoint ||
        pdsUrl;

      state.platforms.bluesky = {
        platform: 'bluesky',
        connected: true,
        accountName: `@${data.handle || identifier}`,
        handle: `@${data.handle || identifier}`,
        accountId: data.did,
        bskyIdentifier: data.handle || identifier,
        bskyAppPassword: appPassword,
        bskyDid: data.did,
        bskyPdsUrl: resolvedPds,
        connectedAt: new Date().toISOString()
      };
      await saveUserAccountState(userId, state);

      return Response.json({
        success: true,
        account_name: state.platforms.bluesky.accountName
      });
    } catch (err: any) {
      return Response.json(
        { success: false, error: err?.message || 'Could not reach Bluesky.' },
        { status: 500 }
      );
    }
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/disconnect
  // -------------------------------------------------------------------------
  if (path === '/api/channels/disconnect' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { platform?: string };
    const platform = body.platform || url.searchParams.get('platform');

    if (platform && ALL_PLATFORMS.includes(platform as PlatformId)) {
      delete state.platforms[platform as PlatformId];
      await saveUserAccountState(userId, state);
      return Response.json({ success: true, platform });
    }

    return Response.json({ success: false, error: 'Unknown platform' }, { status: 400 });
  }

  return new Response('Method not allowed', { status: 405 });
};

export const config: Config = {
  path: [
    '/api/channels',
    '/api/channels/bluesky',
    '/api/channels/disconnect',
    '/api/auth/logout'
  ]
};
