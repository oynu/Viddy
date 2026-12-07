import crypto from 'node:crypto';
import { PlatformCredential, PlatformId } from './storage';

const ZERNIO_BASE = 'https://zernio.com/api/v1';

const VIDDY_TO_LATE: Record<PlatformId, string> = {
  youtube: 'youtube',
  tiktok: 'tiktok',
  instagram: 'instagram',
  facebook: 'facebook',
  x: 'twitter',
  linkedin: 'linkedin',
  bluesky: 'bluesky'
};

const LATE_TO_VIDDY: Record<string, PlatformId> = {
  youtube: 'youtube',
  tiktok: 'tiktok',
  instagram: 'instagram',
  facebook: 'facebook',
  twitter: 'x',
  x: 'x',
  linkedin: 'linkedin',
  bluesky: 'bluesky'
};

export function getEffectiveBridgeKey(userKey?: string): string | null {
  return (
    userKey?.trim() ||
    Netlify.env.get('ZERNIO_API_KEY')?.trim() ||
    Netlify.env.get('LATE_API_KEY')?.trim() ||
    null
  );
}

/**
 * Creates a brand-new, strictly isolated Zernio Profile for this specific
 * Viddy user (never reuses another user's or the owner's dashboard profile!).
 */
export async function createIsolatedZernioProfile(
  apiKey: string,
  userId: string
): Promise<string> {
  const shortHash = crypto
    .createHash('sha256')
    .update(userId)
    .digest('hex')
    .slice(0, 10);

  const createRes = await fetch(`${ZERNIO_BASE}/profiles`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name: `viddy-user-${shortHash}`,
      description: 'Isolated Viddy user session profile'
    })
  });
  const created = (await createRes.json()) as any;
  const id = created?.profile?._id || created?._id || created?.id;
  if (!createRes.ok || !id) {
    throw new Error(
      created?.error || created?.message || 'Invalid Zernio API key or could not create user profile'
    );
  }
  return String(id);
}

export async function getLateConnectUrl(
  apiKey: string,
  profileId: string,
  platform: PlatformId,
  redirectUrl: string
): Promise<string> {
  const latePlat = VIDDY_TO_LATE[platform];
  const url = new URL(`${ZERNIO_BASE}/connect/${latePlat}`);
  url.searchParams.set('profileId', profileId);
  url.searchParams.set('redirect_url', redirectUrl);

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = (await res.json()) as any;
  const authUrl = data?.authUrl || data?.url || data?.connectUrl;
  if (!res.ok || !authUrl) {
    throw new Error(
      data?.error || data?.message || `Failed to start ${platform} connect flow`
    );
  }
  return authUrl;
}

/**
 * Fetches ONLY social accounts belonging to THIS user's isolated profileId.
 * Never returns accounts from the owner's Zernio dashboard or any other user.
 */
export async function syncLateAccounts(
  apiKey: string,
  profileId: string
): Promise<PlatformCredential[]> {
  if (!profileId) return [];

  const url = new URL(`${ZERNIO_BASE}/accounts`);
  url.searchParams.set('profileId', profileId);

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    throw new Error(data?.error || data?.message || 'Failed to list connected accounts');
  }
  const accounts = Array.isArray(data) ? data : data?.accounts || data?.data || [];
  const out: PlatformCredential[] = [];
  const nowIso = new Date().toISOString();

  for (const acc of accounts) {
    // Strict client-side profileId guard so cross-user accounts can NEVER leak
    const accProfileId =
      typeof acc.profileId === 'string'
        ? acc.profileId
        : acc.profileId?._id || acc.profile?._id || acc.profile;
    if (accProfileId && String(accProfileId) !== String(profileId)) {
      continue;
    }

    const platKey = String(acc.platform || '').toLowerCase();
    const mapped = LATE_TO_VIDDY[platKey];
    if (!mapped) continue;

    out.push({
      platform: mapped,
      connected: true,
      accountName: acc.displayName || acc.username || acc.name || mapped.toUpperCase(),
      handle: acc.username ? `@${String(acc.username).replace(/^@/, '')}` : undefined,
      avatarUrl: acc.profilePicture || acc.avatarUrl,
      accountId: acc._id || acc.id,
      viaBridge: true,
      bridgeAccountId: acc._id || acc.id,
      connectedAt: nowIso
    });
  }

  return out;
}

export async function publishViaLateBridge(
  apiKey: string,
  cred: PlatformCredential,
  caption: string,
  signedVideoUrl: string
): Promise<{ url?: string; message: string }> {
  const latePlat = VIDDY_TO_LATE[cred.platform];
  const res = await fetch(`${ZERNIO_BASE}/posts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      content: caption,
      publishNow: true,
      mediaItems: [{ type: 'video', url: signedVideoUrl }],
      platforms: [
        {
          platform: latePlat,
          accountId: cred.bridgeAccountId || cred.accountId
        }
      ]
    })
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Publish to ${cred.platform} failed`);
  }
  const postUrl =
    data?.post?.platforms?.[0]?.platformPostUrl ||
    data?.platforms?.[0]?.platformPostUrl ||
    data?.url;
  return {
    url: postUrl,
    message: `Published to ${cred.platform}`
  };
}
