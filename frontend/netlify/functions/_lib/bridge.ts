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

export async function ensureLateProfile(apiKey: string): Promise<string> {
  const res = await fetch(`${ZERNIO_BASE}/profiles`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    throw new Error(data?.error || data?.message || 'Invalid Universal Bridge API key');
  }
  const list = Array.isArray(data) ? data : data?.profiles || data?.data || [];
  if (list.length > 0) {
    return list[0]._id || list[0].id;
  }

  // Create default Viddy profile automatically
  const createRes = await fetch(`${ZERNIO_BASE}/profiles`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: 'Viddy Studio' })
  });
  const created = (await createRes.json()) as any;
  const id = created?.profile?._id || created?._id || created?.id;
  if (!createRes.ok || !id) {
    throw new Error(created?.error || 'Could not initialize bridge profile');
  }
  return id;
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
    throw new Error(data?.error || data?.message || `Failed to start ${platform} connect flow`);
  }
  return authUrl;
}

export async function syncLateAccounts(
  apiKey: string
): Promise<PlatformCredential[]> {
  const res = await fetch(`${ZERNIO_BASE}/accounts`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    throw new Error(data?.error || data?.message || 'Failed to list bridge accounts');
  }
  const accounts = Array.isArray(data) ? data : data?.accounts || data?.data || [];
  const out: PlatformCredential[] = [];
  const nowIso = new Date().toISOString();

  for (const acc of accounts) {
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
    throw new Error(data?.error || data?.message || `Bridge publish to ${cred.platform} failed`);
  }
  const postUrl =
    data?.post?.platforms?.[0]?.platformPostUrl ||
    data?.platforms?.[0]?.platformPostUrl ||
    data?.url;
  return {
    url: postUrl,
    message: `Published to ${cred.platform} via Universal Bridge`
  };
}
