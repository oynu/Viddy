import type { Config, Context } from '@netlify/functions';
import {
  createIsolatedZernioProfile,
  getEffectiveBridgeKey,
  getLateConnectUrl,
  syncLateAccounts
} from './_lib/bridge';
import { getCallbackUrl, getProviderEnvStatus } from './_lib/oauth';
import {
  clearSessionCookie,
  getOrigin,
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
  const origin = getOrigin(req);

  // Logout clears session cookie
  if (path === '/api/auth/logout' && req.method === 'POST') {
    clearSessionCookie(context);
    return Response.json({ success: true });
  }

  const { userId } = getOrCreateSession(req, context);
  const state = await getUserAccountState(userId);
  const envStatus = getProviderEnvStatus();
  const effectiveBridgeKey = getEffectiveBridgeKey(state.bridge?.apiKey);

  // -------------------------------------------------------------------------
  // GET /api/channels
  // -------------------------------------------------------------------------
  if (path === '/api/channels' && req.method === 'GET') {
    // Auto-sync ONLY this user's isolated profile accounts when ?sync=1
    if (url.searchParams.get('sync') === '1' && effectiveBridgeKey && state.bridge?.profileId) {
      try {
        const synced = await syncLateAccounts(effectiveBridgeKey, state.bridge.profileId);
        for (const cred of synced) {
          if (!state.platforms[cred.platform]?.connected || state.platforms[cred.platform]?.viaBridge) {
            state.platforms[cred.platform] = cred;
          }
        }
        await saveUserAccountState(userId, state);
      } catch {
        // Keep existing state if sync fails transiently
      }
    }

    const platforms: Record<string, any> = {};
    for (const p of ALL_PLATFORMS) {
      const cred = state.platforms[p];
      platforms[p] = {
        connected: Boolean(cred?.connected),
        account_name: cred?.accountName || null,
        handle: cred?.handle || null,
        avatar_url: cred?.avatarUrl || null,
        via_bridge: Boolean(cred?.viaBridge),
        connected_at: cred?.connectedAt || null
      };
    }

    return Response.json(
      {
        mode: 'netlify',
        user: state.profile || null,
        platforms,
        // Backward-compatible top-level keys
        youtube: platforms.youtube,
        tiktok: platforms.tiktok,
        oauth_configured: {
          google: envStatus.google,
          tiktok: envStatus.tiktok,
          meta: envStatus.meta,
          x: envStatus.x,
          linkedin: envStatus.linkedin,
          bluesky: true // Always works with zero env vars!
        },
        bridge: {
          configured: Boolean(effectiveBridgeKey),
          from_env: envStatus.lateBridge,
          profile_id: state.bridge?.profileId || null
        },
        callbacks: {
          google: getCallbackUrl(origin, 'google'),
          tiktok: getCallbackUrl(origin, 'tiktok'),
          meta: getCallbackUrl(origin, 'meta'),
          x: getCallbackUrl(origin, 'x'),
          linkedin: getCallbackUrl(origin, 'linkedin')
        },
        ai_gateway_active: Boolean(
          Netlify.env.get('OPENAI_BASE_URL') || Netlify.env.get('OPENAI_API_KEY')
        )
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/bluesky — Instant Connect (Zero Developer App Needed!)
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
  // POST /api/channels/bridge — Save & Sync 1-Key Universal Bridge (Zernio/Late)
  // -------------------------------------------------------------------------
  if (path === '/api/channels/bridge' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { api_key?: string };
    const apiKey = body.api_key?.trim() || effectiveBridgeKey;
    if (!apiKey) {
      return Response.json(
        { success: false, error: 'Provide your Zernio / Late API key.' },
        { status: 400 }
      );
    }

    try {
      const profileId =
        state.bridge?.profileId || (await createIsolatedZernioProfile(apiKey, userId));
      const synced = await syncLateAccounts(apiKey, profileId);

      state.bridge = {
        provider: 'late',
        apiKey: body.api_key?.trim() ? body.api_key.trim() : state.bridge?.apiKey,
        profileId,
        connectedAt: new Date().toISOString()
      };

      for (const cred of synced) {
        if (!state.platforms[cred.platform]?.connected || state.platforms[cred.platform]?.viaBridge) {
          state.platforms[cred.platform] = cred;
        }
      }
      await saveUserAccountState(userId, state);

      return Response.json({
        success: true,
        profile_id: profileId,
        synced_count: synced.length,
        synced_platforms: synced.map(s => s.platform)
      });
    } catch (err: any) {
      return Response.json(
        { success: false, error: err?.message || 'Failed to connect Universal Bridge.' },
        { status: 400 }
      );
    }
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/bridge/connect — Generate 1-Click OAuth URL via Bridge
  // -------------------------------------------------------------------------
  if (path === '/api/channels/bridge/connect' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { platform?: PlatformId };
    const platform = body.platform;
    if (!platform || !ALL_PLATFORMS.includes(platform)) {
      return Response.json({ success: false, error: 'Invalid platform.' }, { status: 400 });
    }
    if (!effectiveBridgeKey) {
      return Response.json(
        { success: false, error: 'Universal Bridge API key is not configured.' },
        { status: 400 }
      );
    }

    try {
      let profileId = state.bridge?.profileId;
      if (!profileId) {
        profileId = await createIsolatedZernioProfile(effectiveBridgeKey, userId);
        state.bridge = {
          provider: 'late',
          apiKey: state.bridge?.apiKey,
          profileId,
          connectedAt: new Date().toISOString()
        };
        await saveUserAccountState(userId, state);
      }

      const returnUrl = `${origin}/?bridge_connected=${encodeURIComponent(platform)}`;
      const authUrl = await getLateConnectUrl(
        effectiveBridgeKey,
        profileId,
        platform,
        returnUrl
      );
      return Response.json({ success: true, auth_url: authUrl });
    } catch (err: any) {
      return Response.json(
        { success: false, error: err?.message || 'Could not start bridge OAuth.' },
        { status: 400 }
      );
    }
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/bridge/sync — Refresh Accounts From Universal Bridge
  // -------------------------------------------------------------------------
  if (path === '/api/channels/bridge/sync' && req.method === 'POST') {
    if (!effectiveBridgeKey || !state.bridge?.profileId) {
      return Response.json({
        success: true,
        synced_count: 0,
        synced_platforms: []
      });
    }
    try {
      const synced = await syncLateAccounts(effectiveBridgeKey, state.bridge.profileId);
      for (const cred of synced) {
        if (!state.platforms[cred.platform]?.connected || state.platforms[cred.platform]?.viaBridge) {
          state.platforms[cred.platform] = cred;
        }
      }
      await saveUserAccountState(userId, state);
      return Response.json({
        success: true,
        synced_count: synced.length,
        synced_platforms: synced.map(s => s.platform)
      });
    } catch (err: any) {
      return Response.json(
        { success: false, error: err?.message || 'Bridge sync failed.' },
        { status: 400 }
      );
    }
  }

  // -------------------------------------------------------------------------
  // POST /api/channels/disconnect
  // -------------------------------------------------------------------------
  if (path === '/api/channels/disconnect' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { platform?: string };
    const platform = body.platform || url.searchParams.get('platform');

    if (platform === 'bridge') {
      delete state.bridge;
      for (const p of ALL_PLATFORMS) {
        if (state.platforms[p]?.viaBridge) {
          delete state.platforms[p];
        }
      }
      await saveUserAccountState(userId, state);
      return Response.json({ success: true });
    }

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
    '/api/channels/bridge',
    '/api/channels/bridge/connect',
    '/api/channels/bridge/sync',
    '/api/channels/disconnect',
    '/api/auth/logout'
  ]
};
