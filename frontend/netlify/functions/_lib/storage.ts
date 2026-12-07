import { getStore } from '@netlify/blobs';
import { decryptJson, encryptJson } from './session';

export type PlatformId =
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'x'
  | 'linkedin'
  | 'bluesky';

export const ALL_PLATFORMS: PlatformId[] = [
  'youtube',
  'tiktok',
  'instagram',
  'facebook',
  'x',
  'linkedin',
  'bluesky'
];

export interface UserProfile {
  email?: string;
  name?: string;
  picture?: string;
  provider?: 'google';
}

export interface PlatformCredential {
  platform: PlatformId;
  connected: boolean;
  accountName: string;
  handle?: string;
  avatarUrl?: string;
  accountId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number; // unix ms
  // Extra platform-specific fields
  pageId?: string; // Facebook Page ID
  pageAccessToken?: string; // Facebook Page token
  igUserId?: string; // Instagram Business/Creator IG User ID
  personUrn?: string; // LinkedIn urn:li:person:...
  bskyIdentifier?: string; // Bluesky handle/email
  bskyAppPassword?: string; // Bluesky app password
  bskyDid?: string; // Bluesky DID
  bskyPdsUrl?: string; // Bluesky PDS URL
  viaBridge?: boolean; // True if synced from Universal Bridge (Zernio/Late)
  bridgeAccountId?: string;
  connectedAt: string;
}

export interface BridgeConfig {
  provider: 'late';
  apiKey?: string;
  profileId?: string;
  connectedAt: string;
}

export interface UserAccountState {
  profile?: UserProfile;
  platforms: Partial<Record<PlatformId, PlatformCredential>>;
  bridge?: BridgeConfig;
}

export interface PlatformPublishResult {
  platform: PlatformId;
  status: 'pending' | 'publishing' | 'published' | 'failed';
  url?: string;
  message?: string;
  publishedAt?: string;
}

export interface VideoRecord {
  id: string;
  title: string;
  clean_title?: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  chunk_count: number;
  duration: number;
  script: string;
  tiktok_hashtags: string;
  tiktok_commentary: string;
  youtube_tags: string;
  status: 'ready' | 'queued' | 'publishing' | 'published' | 'failed';
  targets: PlatformId[];
  results: Partial<Record<PlatformId, PlatformPublishResult>>;
  youtube_url?: string;
  tiktok_url?: string;
  error_message?: string;
  created_at: string;
}

export interface OAuthStateRecord {
  provider: 'google' | 'tiktok' | 'meta' | 'x' | 'linkedin';
  userId: string;
  codeVerifier?: string;
  createdAt: number;
}

function getContextSuffix(): string {
  const ctx = Netlify.env.get('CONTEXT') || 'dev';
  return ctx === 'production' ? 'prod' : 'preview';
}

export function getAuthStore() {
  return getStore({
    name: `viddy-auth-${getContextSuffix()}`,
    consistency: 'strong'
  });
}

export function getDataStore() {
  return getStore({
    name: `viddy-data-${getContextSuffix()}`,
    consistency: 'strong'
  });
}

export function getMediaStore() {
  return getStore({
    name: `viddy-media-${getContextSuffix()}`,
    consistency: 'strong'
  });
}

// ---------------------------------------------------------------------------
// Account & Credentials State (Encrypted at Rest in Netlify Blobs)
// ---------------------------------------------------------------------------
export async function getUserAccountState(userId: string): Promise<UserAccountState> {
  const store = getAuthStore();
  const raw = await store.get(`user/${userId}`, { type: 'text' });
  if (!raw) {
    return { platforms: {} };
  }
  const parsed = decryptJson<UserAccountState>(raw);
  return parsed || { platforms: {} };
}

export async function saveUserAccountState(
  userId: string,
  state: UserAccountState
): Promise<void> {
  const store = getAuthStore();
  await store.set(`user/${userId}`, encryptJson(state));
}

export async function mergeAnonymousWorkspace(
  fromUserId: string,
  toUserId: string
): Promise<void> {
  if (!fromUserId || !toUserId || fromUserId === toUserId) return;
  if (!fromUserId.startsWith('anon_')) return;

  // Merge any connected platforms/bridge from anon session into signed-in Google user
  const [fromAcc, toAcc] = await Promise.all([
    getUserAccountState(fromUserId),
    getUserAccountState(toUserId)
  ]);

  let accountChanged = false;
  for (const [k, cred] of Object.entries(fromAcc.platforms)) {
    const pid = k as PlatformId;
    if (cred && !toAcc.platforms[pid]) {
      toAcc.platforms[pid] = cred;
      accountChanged = true;
    }
  }
  if (fromAcc.bridge && !toAcc.bridge) {
    toAcc.bridge = fromAcc.bridge;
    accountChanged = true;
  }
  if (accountChanged) {
    await saveUserAccountState(toUserId, toAcc);
  }

  // Copy video metadata records into signed-in user's list (chunks remain referenced by video id)
  const [fromVideos, toVideos] = await Promise.all([
    listUserVideos(fromUserId),
    listUserVideos(toUserId)
  ]);

  if (fromVideos.length > 0) {
    const existingIds = new Set(toVideos.map(v => v.id));
    const media = getMediaStore();
    const data = getDataStore();
    for (const v of fromVideos) {
      if (!existingIds.has(v.id)) {
        // Re-key media chunks under target userId
        for (let i = 0; i < v.chunk_count; i++) {
          const buf = await media.get(`v/${fromUserId}/${v.id}/c/${i}`, {
            type: 'arrayBuffer'
          });
          if (buf) {
            await media.set(`v/${toUserId}/${v.id}/c/${i}`, buf);
            await media.delete(`v/${fromUserId}/${v.id}/c/${i}`);
          }
        }
        await data.setJSON(`videos/${toUserId}/${v.id}`, v);
        await data.delete(`videos/${fromUserId}/${v.id}`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// OAuth CSRF State Storage
// ---------------------------------------------------------------------------
export async function saveOAuthState(
  stateToken: string,
  record: OAuthStateRecord
): Promise<void> {
  const store = getAuthStore();
  await store.set(`oauth-state/${stateToken}`, encryptJson(record));
}

export async function consumeOAuthState(
  stateToken: string
): Promise<OAuthStateRecord | null> {
  const store = getAuthStore();
  const key = `oauth-state/${stateToken}`;
  const raw = await store.get(key, { type: 'text' });
  if (!raw) return null;
  await store.delete(key);
  const record = decryptJson<OAuthStateRecord>(raw);
  if (!record) return null;
  // Expire after 15 minutes
  if (Date.now() - record.createdAt > 15 * 60 * 1000) return null;
  return record;
}

// ---------------------------------------------------------------------------
// Video Library & Chunked Media Storage
// ---------------------------------------------------------------------------
export async function listUserVideos(userId: string): Promise<VideoRecord[]> {
  const store = getDataStore();
  const prefix = `videos/${userId}/`;
  const { blobs } = await store.list({ prefix });
  const records = await Promise.all(
    blobs.map(b => store.get(b.key, { type: 'json' }) as Promise<VideoRecord | null>)
  );
  return records
    .filter((r): r is VideoRecord => r !== null)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

export async function getUserVideo(
  userId: string,
  videoId: string
): Promise<VideoRecord | null> {
  const store = getDataStore();
  return (await store.get(`videos/${userId}/${videoId}`, {
    type: 'json'
  })) as VideoRecord | null;
}

export async function saveUserVideo(
  userId: string,
  video: VideoRecord
): Promise<void> {
  const store = getDataStore();
  await store.setJSON(`videos/${userId}/${video.id}`, video);
}

export async function deleteUserVideo(
  userId: string,
  videoId: string
): Promise<void> {
  const video = await getUserVideo(userId, videoId);
  const data = getDataStore();
  const media = getMediaStore();

  await data.delete(`videos/${userId}/${videoId}`);

  if (video) {
    const deletes: Promise<void>[] = [];
    for (let i = 0; i < video.chunk_count; i++) {
      deletes.push(media.delete(`v/${userId}/${videoId}/c/${i}`));
    }
    await Promise.all(deletes);
  }
}

export async function clearUserVideos(userId: string): Promise<number> {
  const videos = await listUserVideos(userId);
  await Promise.all(videos.map(v => deleteUserVideo(userId, v.id)));
  return videos.length;
}

export async function saveVideoChunk(
  userId: string,
  videoId: string,
  index: number,
  data: ArrayBuffer
): Promise<void> {
  const media = getMediaStore();
  await media.set(`v/${userId}/${videoId}/c/${index}`, data);
}

export async function getVideoChunk(
  userId: string,
  videoId: string,
  index: number
): Promise<Uint8Array | null> {
  const media = getMediaStore();
  const buf = await media.get(`v/${userId}/${videoId}/c/${index}`, {
    type: 'arrayBuffer'
  });
  return buf ? new Uint8Array(buf) : null;
}

export async function assembleVideoBuffer(
  userId: string,
  video: VideoRecord
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < video.chunk_count; i++) {
    const chunk = await getVideoChunk(userId, video.id, i);
    if (!chunk) {
      throw new Error(`Missing media chunk ${i} for video ${video.id}`);
    }
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return combined;
}
