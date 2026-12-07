import crypto from 'node:crypto';
import { createPkcePair } from './session';
import {
  PlatformCredential,
  UserProfile,
  saveOAuthState
} from './storage';

export type OAuthProvider = 'google' | 'tiktok' | 'meta' | 'x' | 'linkedin';

export interface ProviderEnvStatus {
  google: boolean;
  tiktok: boolean;
  meta: boolean;
  x: boolean;
  linkedin: boolean;
  lateBridge: boolean;
}

export function getProviderEnvStatus(): ProviderEnvStatus {
  return {
    google: Boolean(
      Netlify.env.get('GOOGLE_CLIENT_ID') && Netlify.env.get('GOOGLE_CLIENT_SECRET')
    ),
    tiktok: Boolean(
      Netlify.env.get('TIKTOK_CLIENT_KEY') && Netlify.env.get('TIKTOK_CLIENT_SECRET')
    ),
    meta: Boolean(
      Netlify.env.get('META_APP_ID') && Netlify.env.get('META_APP_SECRET')
    ),
    x: Boolean(
      Netlify.env.get('X_CLIENT_ID') && Netlify.env.get('X_CLIENT_SECRET')
    ),
    linkedin: Boolean(
      Netlify.env.get('LINKEDIN_CLIENT_ID') && Netlify.env.get('LINKEDIN_CLIENT_SECRET')
    ),
    lateBridge: Boolean(
      Netlify.env.get('ZERNIO_API_KEY') || Netlify.env.get('LATE_API_KEY')
    )
  };
}

export function getCallbackUrl(origin: string, provider: OAuthProvider): string {
  return `${origin}/api/auth/${provider}/callback`;
}

export async function buildOAuthAuthorizeUrl(
  provider: OAuthProvider,
  origin: string,
  userId: string
): Promise<string> {
  const state = crypto.randomBytes(24).toString('base64url');
  const redirectUri = getCallbackUrl(origin, provider);

  if (provider === 'google') {
    const clientId = Netlify.env.get('GOOGLE_CLIENT_ID');
    if (!clientId) throw new Error('GOOGLE_CLIENT_ID is not configured on Netlify.');
    await saveOAuthState(state, { provider, userId, createdAt: Date.now() });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: [
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly'
      ].join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  if (provider === 'tiktok') {
    const clientKey = Netlify.env.get('TIKTOK_CLIENT_KEY');
    if (!clientKey) throw new Error('TIKTOK_CLIENT_KEY is not configured on Netlify.');
    const pkce = createPkcePair();
    await saveOAuthState(state, {
      provider,
      userId,
      codeVerifier: pkce.verifier,
      createdAt: Date.now()
    });
    const params = new URLSearchParams({
      client_key: clientKey,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'user.info.basic,video.publish,video.upload',
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256'
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
  }

  if (provider === 'meta') {
    const appId = Netlify.env.get('META_APP_ID');
    if (!appId) throw new Error('META_APP_ID is not configured on Netlify.');
    await saveOAuthState(state, { provider, userId, createdAt: Date.now() });
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: [
        'instagram_basic',
        'instagram_content_publish',
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts'
      ].join(','),
      state
    });
    return `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`;
  }

  if (provider === 'x') {
    const clientId = Netlify.env.get('X_CLIENT_ID');
    if (!clientId) throw new Error('X_CLIENT_ID is not configured on Netlify.');
    const pkce = createPkcePair();
    await saveOAuthState(state, {
      provider,
      userId,
      codeVerifier: pkce.verifier,
      createdAt: Date.now()
    });
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'tweet.read tweet.write users.read media.write offline.access',
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256'
    });
    return `https://x.com/i/oauth2/authorize?${params.toString()}`;
  }

  if (provider === 'linkedin') {
    const clientId = Netlify.env.get('LINKEDIN_CLIENT_ID');
    if (!clientId) throw new Error('LINKEDIN_CLIENT_ID is not configured on Netlify.');
    await saveOAuthState(state, { provider, userId, createdAt: Date.now() });
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'openid profile w_member_social',
      state
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
  }

  throw new Error(`Unsupported OAuth provider: ${provider}`);
}

export interface OAuthExchangeResult {
  canonicalUserId?: string;
  profile?: UserProfile;
  credentials: PlatformCredential[];
}

export async function exchangeOAuthCode(
  provider: OAuthProvider,
  code: string,
  origin: string,
  codeVerifier?: string
): Promise<OAuthExchangeResult> {
  const redirectUri = getCallbackUrl(origin, provider);
  const nowIso = new Date().toISOString();

  // -------------------------------------------------------------------------
  // 1. Google Sign-In + YouTube Shorts (1 click does BOTH!)
  // -------------------------------------------------------------------------
  if (provider === 'google') {
    const clientId = Netlify.env.get('GOOGLE_CLIENT_ID') || '';
    const clientSecret = Netlify.env.get('GOOGLE_CLIENT_SECRET') || '';

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
    });
    const tokenData = (await tokenRes.json()) as any;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google token exchange failed');
    }

    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const userInfo = (await userRes.json()) as any;

    let channelTitle = userInfo?.name || userInfo?.email || 'YouTube Channel';
    let channelId: string | undefined;
    let channelThumb = userInfo?.picture;

    try {
      const ytRes = await fetch(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
      );
      if (ytRes.ok) {
        const ytData = (await ytRes.json()) as any;
        const ch = ytData?.items?.[0];
        if (ch) {
          channelId = ch.id;
          channelTitle = ch.snippet?.title || channelTitle;
          channelThumb = ch.snippet?.thumbnails?.default?.url || channelThumb;
        }
      }
    } catch {
      // User may not have created a YouTube channel yet; still connect Google auth
    }

    const cred: PlatformCredential = {
      platform: 'youtube',
      connected: true,
      accountName: channelTitle,
      handle: userInfo?.email,
      avatarUrl: channelThumb,
      accountId: channelId,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + Number(tokenData.expires_in || 3600) * 1000,
      connectedAt: nowIso
    };

    return {
      canonicalUserId: userInfo?.id ? `google_${userInfo.id}` : undefined,
      profile: {
        email: userInfo?.email,
        name: userInfo?.name,
        picture: userInfo?.picture,
        provider: 'google'
      },
      credentials: [cred]
    };
  }

  // -------------------------------------------------------------------------
  // 2. TikTok OAuth 2.0 + PKCE
  // -------------------------------------------------------------------------
  if (provider === 'tiktok') {
    const clientKey = Netlify.env.get('TIKTOK_CLIENT_KEY') || '';
    const clientSecret = Netlify.env.get('TIKTOK_CLIENT_SECRET') || '';

    const body = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);

    const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const tokenData = (await tokenRes.json()) as any;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.message || 'TikTok token exchange failed');
    }

    let displayName = 'TikTok Creator';
    let avatarUrl: string | undefined;
    try {
      const uRes = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url',
        { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
      );
      if (uRes.ok) {
        const uData = (await uRes.json()) as any;
        displayName = uData?.data?.user?.display_name || displayName;
        avatarUrl = uData?.data?.user?.avatar_url;
      }
    } catch {
      // ignore profile lookup failure
    }

    return {
      credentials: [
        {
          platform: 'tiktok',
          connected: true,
          accountName: displayName,
          avatarUrl,
          accountId: tokenData.open_id,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: Date.now() + Number(tokenData.expires_in || 86400) * 1000,
          connectedAt: nowIso
        }
      ]
    };
  }

  // -------------------------------------------------------------------------
  // 3. Meta (Connects Instagram Reels AND Facebook Reels in 1 click!)
  // -------------------------------------------------------------------------
  if (provider === 'meta') {
    const appId = Netlify.env.get('META_APP_ID') || '';
    const appSecret = Netlify.env.get('META_APP_SECRET') || '';

    const tokenUrl = new URL('https://graph.facebook.com/v21.0/oauth/access_token');
    tokenUrl.searchParams.set('client_id', appId);
    tokenUrl.searchParams.set('client_secret', appSecret);
    tokenUrl.searchParams.set('redirect_uri', redirectUri);
    tokenUrl.searchParams.set('code', code);

    const shortRes = await fetch(tokenUrl.toString());
    const shortData = (await shortRes.json()) as any;
    if (!shortRes.ok || !shortData.access_token) {
      throw new Error(shortData?.error?.message || 'Meta token exchange failed');
    }

    // Upgrade to 60-day long-lived user token
    let userToken = shortData.access_token as string;
    let expiresIn = Number(shortData.expires_in || 5184000);
    try {
      const longUrl = new URL('https://graph.facebook.com/v21.0/oauth/access_token');
      longUrl.searchParams.set('grant_type', 'fb_exchange_token');
      longUrl.searchParams.set('client_id', appId);
      longUrl.searchParams.set('client_secret', appSecret);
      longUrl.searchParams.set('fb_exchange_token', userToken);
      const longRes = await fetch(longUrl.toString());
      const longData = (await longRes.json()) as any;
      if (longRes.ok && longData.access_token) {
        userToken = longData.access_token;
        expiresIn = Number(longData.expires_in || expiresIn);
      }
    } catch {
      // keep short-lived token if upgrade fails
    }

    // Discover Facebook Pages & linked Instagram Business/Creator accounts
    const pagesUrl = new URL('https://graph.facebook.com/v21.0/me/accounts');
    pagesUrl.searchParams.set(
      'fields',
      'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}'
    );
    pagesUrl.searchParams.set('access_token', userToken);

    const pagesRes = await fetch(pagesUrl.toString());
    const pagesData = (await pagesRes.json()) as any;
    const pages = Array.isArray(pagesData?.data) ? pagesData.data : [];

    const creds: PlatformCredential[] = [];
    const primaryPage =
      pages.find((p: any) => p.instagram_business_account?.id) || pages[0];

    if (primaryPage) {
      creds.push({
        platform: 'facebook',
        connected: true,
        accountName: primaryPage.name || 'Facebook Page',
        avatarUrl: primaryPage.picture?.data?.url,
        accountId: primaryPage.id,
        pageId: primaryPage.id,
        pageAccessToken: primaryPage.access_token,
        accessToken: userToken,
        expiresAt: Date.now() + expiresIn * 1000,
        connectedAt: nowIso
      });

      const ig = primaryPage.instagram_business_account;
      if (ig?.id) {
        creds.push({
          platform: 'instagram',
          connected: true,
          accountName: ig.username ? `@${ig.username}` : ig.name || 'Instagram Creator',
          handle: ig.username ? `@${ig.username}` : undefined,
          avatarUrl: ig.profile_picture_url,
          accountId: ig.id,
          igUserId: ig.id,
          pageId: primaryPage.id,
          pageAccessToken: primaryPage.access_token,
          accessToken: userToken,
          expiresAt: Date.now() + expiresIn * 1000,
          connectedAt: nowIso
        });
      }
    }

    if (creds.length === 0) {
      throw new Error(
        'No Facebook Page or linked Instagram Business/Creator account was found on this Meta login.'
      );
    }

    return { credentials: creds };
  }

  // -------------------------------------------------------------------------
  // 4. X (Twitter) OAuth 2.0 + PKCE
  // -------------------------------------------------------------------------
  if (provider === 'x') {
    const clientId = Netlify.env.get('X_CLIENT_ID') || '';
    const clientSecret = Netlify.env.get('X_CLIENT_SECRET') || '';
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    const body = new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);

    const tokenRes = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${basic}`
      },
      body
    });
    const tokenData = (await tokenRes.json()) as any;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'X token exchange failed');
    }

    let handle = 'X Account';
    let avatarUrl: string | undefined;
    let accountId: string | undefined;
    try {
      const meRes = await fetch(
        'https://api.x.com/2/users/me?user.fields=profile_image_url,username,name',
        { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
      );
      if (meRes.ok) {
        const me = (await meRes.json()) as any;
        accountId = me?.data?.id;
        handle = me?.data?.username ? `@${me.data.username}` : me?.data?.name || handle;
        avatarUrl = me?.data?.profile_image_url;
      }
    } catch {
      // ignore
    }

    return {
      credentials: [
        {
          platform: 'x',
          connected: true,
          accountName: handle,
          handle,
          avatarUrl,
          accountId,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: Date.now() + Number(tokenData.expires_in || 7200) * 1000,
          connectedAt: nowIso
        }
      ]
    };
  }

  // -------------------------------------------------------------------------
  // 5. LinkedIn OAuth 2.0
  // -------------------------------------------------------------------------
  if (provider === 'linkedin') {
    const clientId = Netlify.env.get('LINKEDIN_CLIENT_ID') || '';
    const clientSecret = Netlify.env.get('LINKEDIN_CLIENT_SECRET') || '';

    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret
      })
    });
    const tokenData = (await tokenRes.json()) as any;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'LinkedIn token exchange failed');
    }

    const meRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const me = (await meRes.json()) as any;
    if (!me?.sub) {
      throw new Error('Could not fetch LinkedIn member profile.');
    }

    return {
      credentials: [
        {
          platform: 'linkedin',
          connected: true,
          accountName: me.name || me.email || 'LinkedIn Member',
          handle: me.email,
          avatarUrl: me.picture,
          accountId: me.sub,
          personUrn: `urn:li:person:${me.sub}`,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: Date.now() + Number(tokenData.expires_in || 5184000) * 1000,
          connectedAt: nowIso
        }
      ]
    };
  }

  throw new Error(`Unsupported OAuth provider: ${provider}`);
}

/**
 * Refreshes an expired access token for Google, TikTok, or X when a refresh
 * token is stored.
 */
export async function refreshPlatformTokenIfNeeded(
  cred: PlatformCredential
): Promise<PlatformCredential> {
  if (!cred.expiresAt || !cred.refreshToken) return cred;
  // Refresh if expiring within 2 minutes
  if (Date.now() < cred.expiresAt - 120_000) return cred;

  if (cred.platform === 'youtube') {
    const clientId = Netlify.env.get('GOOGLE_CLIENT_ID') || '';
    const clientSecret = Netlify.env.get('GOOGLE_CLIENT_SECRET') || '';
    if (!clientId || !clientSecret) return cred;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: cred.refreshToken,
        grant_type: 'refresh_token'
      })
    });
    const data = (await res.json()) as any;
    if (res.ok && data.access_token) {
      return {
        ...cred,
        accessToken: data.access_token,
        expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
      };
    }
  }

  if (cred.platform === 'tiktok') {
    const clientKey = Netlify.env.get('TIKTOK_CLIENT_KEY') || '';
    const clientSecret = Netlify.env.get('TIKTOK_CLIENT_SECRET') || '';
    if (!clientKey || !clientSecret) return cred;

    const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: cred.refreshToken
      })
    });
    const data = (await res.json()) as any;
    if (res.ok && data.access_token) {
      return {
        ...cred,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || cred.refreshToken,
        expiresAt: Date.now() + Number(data.expires_in || 86400) * 1000
      };
    }
  }

  if (cred.platform === 'x') {
    const clientId = Netlify.env.get('X_CLIENT_ID') || '';
    const clientSecret = Netlify.env.get('X_CLIENT_SECRET') || '';
    if (!clientId || !clientSecret) return cred;
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    const res = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${basic}`
      },
      body: new URLSearchParams({
        refresh_token: cred.refreshToken,
        grant_type: 'refresh_token',
        client_id: clientId
      })
    });
    const data = (await res.json()) as any;
    if (res.ok && data.access_token) {
      return {
        ...cred,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || cred.refreshToken,
        expiresAt: Date.now() + Number(data.expires_in || 7200) * 1000
      };
    }
  }

  return cred;
}
