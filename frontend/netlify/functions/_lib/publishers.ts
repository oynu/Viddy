import { refreshPlatformTokenIfNeeded } from './oauth';
import {
  PlatformCredential,
  PlatformId,
  UserAccountState,
  VideoRecord,
  assembleVideoBuffer,
  saveUserAccountState
} from './storage';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function toBody(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

export interface PublishOutcome {
  platform: PlatformId;
  success: boolean;
  url?: string;
  message: string;
}

function sanitizeHashtagsList(raw: string, maxTags = 8): string[] {
  const tokens = (raw || '').split(/[\s,;|]+/).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of tokens) {
    const cleaned = tok.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
    if (cleaned.length < 2 || /^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${cleaned}`);
    if (out.length >= maxTags) break;
  }
  return out;
}

function buildCaption(video: VideoRecord, maxLen: number): string {
  const cleanTitle = (video.title || '').trim();
  const tags = sanitizeHashtagsList(video.tiktok_hashtags || '', 10);
  if (tags.length === 0) {
    return cleanTitle.length <= maxLen ? cleanTitle : `${cleanTitle.slice(0, maxLen - 1)}…`;
  }

  // Never cut mid-hashtag when fitting character budgets (X/Bluesky/etc.)
  const kept: string[] = [];
  for (const tag of tags) {
    const candidate = [cleanTitle, [...kept, tag].join(' ')].filter(Boolean).join('\n\n').trim();
    if (candidate.length <= maxLen) {
      kept.push(tag);
    } else {
      break;
    }
  }

  const full = [cleanTitle, kept.join(' ')].filter(Boolean).join('\n\n').trim();
  if (full.length <= maxLen) return full;
  return `${cleanTitle.slice(0, maxLen - 1)}…`;
}

/**
 * Bluesky AT Protocol requires explicit UTF-8 byte-offset facets for #hashtags
 * to become real clickable tags instead of plain text.
 */
function extractBlueskyTagFacets(text: string) {
  const encoder = new TextEncoder();
  const facets: Array<{
    index: { byteStart: number; byteEnd: number };
    features: Array<{ $type: string; tag: string }>;
  }> = [];

  const regex = /(?:^|[\s\n])(#([\p{L}\p{N}_]{2,64}))/gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const hashStr = match[1];
    const tagVal = match[2];
    const hashCharStart = match.index + match[0].indexOf('#');
    const byteStart = encoder.encode(text.slice(0, hashCharStart)).byteLength;
    const byteEnd = byteStart + encoder.encode(hashStr).byteLength;
    facets.push({
      index: { byteStart, byteEnd },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag: tagVal }]
    });
  }
  return facets;
}

// ---------------------------------------------------------------------------
// 1. YouTube Shorts (Google Data API v3 Resumable Upload)
// ---------------------------------------------------------------------------
async function publishYouTube(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  if (!cred.accessToken) throw new Error('YouTube access token missing. Sign in with Google again.');

  // YouTube only classifies a video as a Short when it is vertical or square
  // AND at most 3 minutes long. The API has no "force Short" flag, so refuse to
  // upload anything that would end up as a regular video.
  const w = Number(video.width || 0);
  const h = Number(video.height || 0);
  if (w > 0 && h > 0 && w > h) {
    throw new Error(
      `This video is horizontal (${w}x${h}), so YouTube would post it as a normal video, not a Short. Use "Fix for Shorts (9:16)" on the video card, then post again.`
    );
  }
  if (Number(video.duration || 0) > 180) {
    throw new Error(
      `This video is ${Math.round(video.duration)}s long. YouTube Shorts must be 3 minutes (180s) or shorter.`
    );
  }

  // Keep #Shorts + up to 2 clean hashtags inside YouTube's 100-char title limit
  // so clickable #tags appear directly on the Shorts player, and keep description
  // hashtags clean & capped (<= 6) so YouTube renders real clickable #tags.
  const ytTagList = sanitizeHashtagsList(`#Shorts ${video.tiktok_hashtags || ''}`, 6);
  const cleanTitle = video.title.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim() || 'Short Video';
  const titleTags: string[] = ['#Shorts'];
  const titleBase = cleanTitle.slice(0, 78).trim();
  for (const tag of ytTagList.slice(1, 3)) {
    const candidate = `${titleBase} ${[...titleTags, tag].join(' ')}`;
    if (candidate.length <= 100) {
      titleTags.push(tag);
    }
  }
  const title = `${titleBase} ${titleTags.join(' ')}`.slice(0, 100).trim();
  const tags = Array.from(
    new Set([
      'Shorts',
      'YouTubeShorts',
      ...ytTagList.map(t => t.replace(/^#+/, '')),
      ...(video.youtube_tags || 'viral,trending').split(',')
    ])
  )
    .map(t => t.replace(/^#+/, '').trim())
    .filter(Boolean)
    .slice(0, 15);

  const ytHashtags = ytTagList.join(' ');
  const description = [
    ytHashtags,
    cleanTitle,
    video.script && video.script !== video.title ? video.script : ''
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 4900);

  const contentType = video.content_type || 'video/mp4';

  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cred.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(bytes.byteLength),
        'X-Upload-Content-Type': contentType
      },
      body: JSON.stringify({
        snippet: {
          title,
          description,
          tags,
          categoryId: '22'
        },
        status: {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: false
        }
      })
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`YouTube upload init failed (${initRes.status}): ${errText.slice(0, 240)}`);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('YouTube did not return a resumable upload location.');
  }

  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${cred.accessToken}`,
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength)
    },
    body: toBody(bytes)
  });

  const data = (await uploadRes.json()) as any;
  if (!uploadRes.ok || !data?.id) {
    throw new Error(data?.error?.message || `YouTube video upload failed (${uploadRes.status})`);
  }

  return {
    url: `https://youtube.com/shorts/${data.id}`,
    message: 'Published to YouTube Shorts'
  };
}

// ---------------------------------------------------------------------------
// 2. TikTok (Content Posting API v2 — Direct Post with Auto-Fallback to Inbox)
// ---------------------------------------------------------------------------
async function publishTikTok(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  if (!cred.accessToken) throw new Error('TikTok token missing. Reconnect TikTok.');

  const totalSize = bytes.byteLength;
  const maxSingleChunk = 64 * 1024 * 1024;
  const chunkSize = totalSize <= maxSingleChunk ? totalSize : 10 * 1024 * 1024;
  const totalChunkCount = Math.max(1, Math.floor(totalSize / chunkSize));

  const rawMime = (video.content_type || 'video/mp4').split(';')[0].trim().toLowerCase();
  const tiktokMime =
    rawMime === 'video/quicktime' || rawMime === 'video/webm' ? rawMime : 'video/mp4';

  const caption = buildCaption(video, 2200);
  const authHeaders = {
    Authorization: `Bearer ${cred.accessToken}`,
    'Content-Type': 'application/json; charset=UTF-8'
  };
  const sourceInfo = {
    source: 'FILE_UPLOAD',
    video_size: totalSize,
    chunk_size: chunkSize,
    total_chunk_count: totalChunkCount
  };

  // 1) Ask TikTok which privacy levels this creator account may use.
  let privacyOptions: string[] = [];
  try {
    const ciRes = await fetch(
      'https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
      { method: 'POST', headers: authHeaders }
    );
    const ci = (await ciRes.json()) as any;
    privacyOptions = ci?.data?.privacy_level_options || [];
    console.log(
      `[tiktok] creator_info ok=${ciRes.ok} code=${ci?.error?.code || 'none'} privacy=${JSON.stringify(privacyOptions)} mime=${tiktokMime} bytes=${totalSize}`
    );
    const maxSecs = Number(ci?.data?.max_video_post_duration_sec || 0);
    if (maxSecs && Number(video.duration || 0) > maxSecs) {
      throw new Error(
        `This video is ${Math.round(video.duration)}s but your TikTok account allows at most ${maxSecs}s per post.`
      );
    }
  } catch (e: any) {
    if (String(e?.message || '').startsWith('This video is')) throw e;
  }

  // 2) Direct Post: try PUBLIC first, then fall back to SELF_ONLY.
  //    Unaudited / Sandbox apps can only Direct Post when BOTH privacy_level=SELF_ONLY
  //    AND the TikTok account itself is set to Private.
  const wanted = ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'];
  const tryLevels = (
    privacyOptions.length ? wanted.filter(l => privacyOptions.includes(l)) : wanted
  );
  if (!tryLevels.includes('SELF_ONLY')) tryLevels.push('SELF_ONLY');

  let mode: 'direct' | 'inbox' = 'direct';
  let usedPrivacy = '';
  let initData: any = null;
  let initOk = false;
  let directRejectCode = '';
  let directRejectMsg = '';

  for (const level of tryLevels) {
    const res = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        post_info: {
          title: caption,
          privacy_level: level,
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false
        },
        source_info: sourceInfo
      })
    });
    initData = (await res.json()) as any;
    const code = initData?.error?.code || '';
    console.log(
      `[tiktok] direct init level=${level} http=${res.status} code=${code} hasUrl=${Boolean(initData?.data?.upload_url)}`
    );
    if (res.ok && code === 'ok' && initData?.data?.upload_url) {
      initOk = true;
      usedPrivacy = level;
      break;
    }
    directRejectCode = code;
    directRejectMsg = initData?.error?.message || '';
    // Keep trying stricter privacy levels for privacy-related rejections
    if (
      code !== 'unaudited_client_can_only_post_to_private_accounts' &&
      code !== 'privacy_level_option_mismatch'
    ) {
      break;
    }
  }

  // 3) Fallback: upload to the creator's TikTok mobile app Inbox/Drafts
  //    (works even on Public accounts while the app is in Sandbox/unaudited mode).
  if (!initOk) {
    mode = 'inbox';
    const res = await fetch(
      'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ source_info: sourceInfo })
      }
    );
    initData = (await res.json()) as any;
    console.log(
      `[tiktok] inbox init http=${res.status} code=${initData?.error?.code || 'none'} hasUrl=${Boolean(initData?.data?.upload_url)}`
    );
  }

  const uploadUrl = initData?.data?.upload_url;
  const publishId = initData?.data?.publish_id;
  if (!uploadUrl) {
    const code = initData?.error?.code ? ` [${initData.error.code}]` : '';
    const directNote = directRejectCode ? ` (Direct Post: ${directRejectCode})` : '';
    if (initData?.error?.code === 'spam_risk_too_many_pending_share') {
      throw new Error(
        `TikTok Inbox is full (max 5 pending drafts). Open the TikTok mobile app, clear or post your pending Inbox notifications, then retry.${directNote}`
      );
    }
    throw new Error(
      `TikTok rejected the upload${code}: ${initData?.error?.message || directRejectMsg || 'unknown error'}${directNote}`
    );
  }

  // 4) Upload video chunks sequentially
  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const endExclusive =
      i === totalChunkCount - 1 ? totalSize : Math.min(totalSize, start + chunkSize);
    const slice = bytes.subarray(start, endExclusive);

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': tiktokMime,
        'Content-Length': String(slice.byteLength),
        'Content-Range': `bytes ${start}-${endExclusive - 1}/${totalSize}`
      },
      body: toBody(slice)
    });
    console.log(
      `[tiktok] chunk ${i + 1}/${totalChunkCount} http=${putRes.status} range=${start}-${endExclusive - 1}/${totalSize}`
    );
    if (!putRes.ok && putRes.status !== 206) {
      const errBody = await putRes.text().catch(() => '');
      console.error(`[tiktok] chunk ${i + 1}/${totalChunkCount} http=${putRes.status} body=${errBody.slice(0, 200)}`);
      throw new Error(`TikTok chunk ${i + 1}/${totalChunkCount} failed (${putRes.status})`);
    }
    if (i === totalChunkCount - 1 && putRes.status !== 201 && putRes.status !== 200) {
      throw new Error(`TikTok final chunk returned HTTP ${putRes.status} instead of 201 Created.`);
    }
  }

  // 5) Poll TikTok processing status (faster initial checks, up to ~75s total)
  let finalStatus = '';
  let statusError = '';
  if (publishId) {
    const delays = [2000, 3000, 3000, 4000, 4000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000];
    for (let attempt = 0; attempt < delays.length; attempt++) {
      await sleep(delays[attempt]);
      const stRes = await fetch(
        'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ publish_id: publishId })
        }
      );
      const st = (await stRes.json().catch(() => ({}))) as any;
      if (!stRes.ok || (st?.error?.code && st.error.code !== 'ok')) {
        statusError = `${st?.error?.code || stRes.status}: ${st?.error?.message || 'status fetch failed'}`;
        console.warn(`[tiktok] status/fetch attempt=${attempt + 1} err=${statusError}`);
        if (stRes.status === 401 || stRes.status === 403 || st?.error?.code === 'scope_not_authorized') {
          break;
        }
        continue;
      }
      finalStatus = st?.data?.status || '';
      if (
        attempt === 0 ||
        attempt === delays.length - 1 ||
        finalStatus === 'FAILED' ||
        finalStatus === 'PUBLISH_COMPLETE' ||
        finalStatus === 'SEND_TO_USER_INBOX'
      ) {
        console.log(
          `[tiktok] status/fetch attempt=${attempt + 1} mode=${mode} status=${finalStatus} uploaded=${st?.data?.uploaded_bytes ?? 'na'} fail=${st?.data?.fail_reason || 'none'}`
        );
      }
      if (finalStatus === 'FAILED') {
        const reason = st?.data?.fail_reason || 'unknown reason';
        throw new Error(
          `TikTok failed to process the video (${reason}).${
            tiktokMime === 'video/webm' ? ' Try uploading an H.264 MP4 file if TikTok rejected WebM.' : ''
          }`
        );
      }
      if (finalStatus === 'PUBLISH_COMPLETE' || finalStatus === 'SEND_TO_USER_INBOX') break;
    }
  }

  if (mode === 'inbox') {
    if (finalStatus !== 'SEND_TO_USER_INBOX') {
      if (directRejectCode === 'unaudited_client_can_only_post_to_private_accounts') {
        throw new Error(
          `TikTok Sandbox blocked Direct Post because your TikTok account is Public (unaudited_client_can_only_post_to_private_accounts), and the Inbox draft stayed stuck in ${finalStatus || statusError || 'PROCESSING_UPLOAD'}. Switch your TikTok account to Private in TikTok Settings → Privacy for instant Sandbox posting (or submit Viddy Publisher for TikTok Production review).`
        );
      }
      throw new Error(
        `TikTok Inbox upload did not finish processing (status: ${finalStatus || statusError || 'PROCESSING_UPLOAD'}). Try a standard H.264 MP4 or check your TikTok mobile app Inbox.`
      );
    }
    return {
      url: 'https://www.tiktok.com/messages',
      message: `Sent to your TikTok mobile app Inbox! Open TikTok on your phone → Inbox → System Notifications to tap Post.${
        directRejectCode === 'unaudited_client_can_only_post_to_private_accounts'
          ? ' (Switch your TikTok account to Private for instant Direct Post while in Sandbox.)'
          : ''
      }`
    };
  }

  if (finalStatus !== 'PUBLISH_COMPLETE') {
    throw new Error(
      `TikTok Direct Post did not finish processing (status: ${finalStatus || statusError || 'PROCESSING_UPLOAD'}).`
    );
  }

  return {
    url: 'https://www.tiktok.com/tiktokstudio/content',
    message:
      usedPrivacy === 'SELF_ONLY'
        ? 'Published to TikTok as Private (Only me) — TikTok restricts Sandbox apps to private posts until Production audit.'
        : 'Published to TikTok'
  };
}

// ---------------------------------------------------------------------------
// 3. Instagram Reels (Meta Graph API v21.0)
// ---------------------------------------------------------------------------
async function publishInstagram(
  cred: PlatformCredential,
  video: VideoRecord,
  signedVideoUrl: string
): Promise<{ url: string; message: string }> {
  const token = cred.pageAccessToken || cred.accessToken;
  if (!cred.igUserId || !token) {
    throw new Error('Instagram Business/Creator account not linked. Reconnect via Meta.');
  }

  const caption = buildCaption(video, 2200);
  const createRes = await fetch(
    `https://graph.facebook.com/v21.0/${cred.igUserId}/media`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        media_type: 'REELS',
        video_url: signedVideoUrl,
        caption,
        share_to_feed: 'true',
        access_token: token
      })
    }
  );
  const createData = (await createRes.json()) as any;
  if (!createRes.ok || !createData?.id) {
    throw new Error(createData?.error?.message || 'Instagram Reel container creation failed');
  }

  const containerId = createData.id as string;

  // Poll container processing status (up to 2 minutes)
  let ready = false;
  for (let attempt = 0; attempt < 24; attempt++) {
    await sleep(5000);
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
    );
    const statusData = (await statusRes.json()) as any;
    if (statusData?.status_code === 'FINISHED') {
      ready = true;
      break;
    }
    if (statusData?.status_code === 'ERROR' || statusData?.status_code === 'EXPIRED') {
      throw new Error(`Instagram processing failed: ${statusData?.status || statusData?.status_code}`);
    }
  }
  if (!ready) {
    throw new Error('Timed out waiting for Instagram to process the video.');
  }

  const pubRes = await fetch(
    `https://graph.facebook.com/v21.0/${cred.igUserId}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        creation_id: containerId,
        access_token: token
      })
    }
  );
  const pubData = (await pubRes.json()) as any;
  if (!pubRes.ok || !pubData?.id) {
    throw new Error(pubData?.error?.message || 'Instagram Reel publish failed');
  }

  let permalink = 'https://www.instagram.com/';
  try {
    const pRes = await fetch(
      `https://graph.facebook.com/v21.0/${pubData.id}?fields=permalink&access_token=${encodeURIComponent(token)}`
    );
    const pData = (await pRes.json()) as any;
    if (pData?.permalink) permalink = pData.permalink;
  } catch {
    // fallback to instagram.com
  }

  return {
    url: permalink,
    message: 'Published to Instagram Reels'
  };
}

// ---------------------------------------------------------------------------
// 4. Facebook Reels (Meta Graph API v21.0)
// ---------------------------------------------------------------------------
async function publishFacebook(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  const token = cred.pageAccessToken || cred.accessToken;
  if (!cred.pageId || !token) {
    throw new Error('Facebook Page token missing. Reconnect via Meta.');
  }

  const startRes = await fetch(
    `https://graph.facebook.com/v21.0/${cred.pageId}/video_reels`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        upload_phase: 'start',
        access_token: token
      })
    }
  );
  const startData = (await startRes.json()) as any;
  if (!startRes.ok || !startData?.video_id || !startData?.upload_url) {
    throw new Error(startData?.error?.message || 'Facebook Reel upload start failed');
  }

  const uploadRes = await fetch(startData.upload_url, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${token}`,
      offset: '0',
      file_size: String(bytes.byteLength)
    },
    body: toBody(bytes)
  });
  if (!uploadRes.ok) {
    const txt = await uploadRes.text();
    throw new Error(`Facebook Reel binary upload failed: ${txt.slice(0, 200)}`);
  }

  const finishRes = await fetch(
    `https://graph.facebook.com/v21.0/${cred.pageId}/video_reels`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        upload_phase: 'finish',
        video_id: startData.video_id,
        video_state: 'PUBLISHED',
        description: buildCaption(video, 2200),
        access_token: token
      })
    }
  );
  const finishData = (await finishRes.json()) as any;
  if (!finishRes.ok || !finishData?.success) {
    throw new Error(finishData?.error?.message || 'Facebook Reel publish failed');
  }

  return {
    url: `https://www.facebook.com/reel/${startData.video_id}`,
    message: 'Published to Facebook Reels'
  };
}

// ---------------------------------------------------------------------------
// 5. X / Twitter (API v2 Chunked Media Upload + Tweet)
// ---------------------------------------------------------------------------
async function publishX(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  if (!cred.accessToken) throw new Error('X access token missing. Reconnect X.');

  const authHeader = { Authorization: `Bearer ${cred.accessToken}` };

  const initRes = await fetch('https://api.x.com/2/media/upload/initialize', {
    method: 'POST',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      media_type: video.content_type || 'video/mp4',
      total_bytes: bytes.byteLength,
      media_category: 'tweet_video'
    })
  });
  const initData = (await initRes.json()) as any;
  const mediaId = initData?.data?.id || initData?.media_id_string;
  if (!initRes.ok || !mediaId) {
    throw new Error(initData?.detail || initData?.title || 'X media upload init failed');
  }

  // Append in 4 MB chunks
  const chunkSize = 4 * 1024 * 1024;
  let segmentIndex = 0;
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
    const form = new FormData();
    form.append('segment_index', String(segmentIndex));
    form.append('media', new Blob([toBody(slice)], { type: video.content_type || 'video/mp4' }), 'chunk.mp4');

    const appendRes = await fetch(
      `https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/append`,
      {
        method: 'POST',
        headers: authHeader,
        body: form
      }
    );
    if (!appendRes.ok) {
      const txt = await appendRes.text();
      throw new Error(`X media chunk ${segmentIndex} failed: ${txt.slice(0, 200)}`);
    }
    segmentIndex++;
  }

  const finRes = await fetch(
    `https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/finalize`,
    {
      method: 'POST',
      headers: authHeader
    }
  );
  let finData = (await finRes.json()) as any;
  if (!finRes.ok) {
    throw new Error(finData?.detail || 'X media finalize failed');
  }

  // Poll processing status if pending
  let state = finData?.data?.processing_info?.state || finData?.processing_info?.state;
  for (let i = 0; i < 20 && (state === 'pending' || state === 'in_progress'); i++) {
    const waitSecs =
      finData?.data?.processing_info?.check_after_secs ||
      finData?.processing_info?.check_after_secs ||
      4;
    await sleep(Math.min(10, waitSecs) * 1000);
    const stRes = await fetch(
      `https://api.x.com/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
      { headers: authHeader }
    );
    finData = (await stRes.json()) as any;
    state = finData?.data?.processing_info?.state || finData?.processing_info?.state;
    if (state === 'failed') {
      throw new Error('X rejected the video during processing.');
    }
  }

  const tweetRes = await fetch('https://api.x.com/2/tweets', {
    method: 'POST',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: buildCaption(video, 275),
      media: { media_ids: [String(mediaId)] }
    })
  });
  const tweetData = (await tweetRes.json()) as any;
  const tweetId = tweetData?.data?.id;
  if (!tweetRes.ok || !tweetId) {
    throw new Error(tweetData?.detail || tweetData?.title || 'X post creation failed');
  }

  const handleSlug = cred.handle ? cred.handle.replace(/^@/, '') : 'i';
  return {
    url: `https://x.com/${handleSlug}/status/${tweetId}`,
    message: 'Published to X'
  };
}

// ---------------------------------------------------------------------------
// 6. LinkedIn (REST Videos API + Posts API)
// ---------------------------------------------------------------------------
async function publishLinkedIn(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  if (!cred.accessToken || !cred.personUrn) {
    throw new Error('LinkedIn token missing. Reconnect LinkedIn.');
  }

  const commonHeaders = {
    Authorization: `Bearer ${cred.accessToken}`,
    'Linkedin-Version': '202501',
    'X-Restli-Protocol-Version': '2.0.0'
  };

  const initRes = await fetch(
    'https://api.linkedin.com/rest/videos?action=initializeUpload',
    {
      method: 'POST',
      headers: { ...commonHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initializeUploadRequest: {
          owner: cred.personUrn,
          fileSizeBytes: bytes.byteLength,
          uploadCaptions: false,
          uploadThumbnail: false
        }
      })
    }
  );
  const initData = (await initRes.json()) as any;
  const videoUrn = initData?.value?.video;
  const uploadToken = initData?.value?.uploadToken || '';
  const instructions = initData?.value?.uploadInstructions || [];

  if (!initRes.ok || !videoUrn || instructions.length === 0) {
    throw new Error(initData?.message || 'LinkedIn video init failed');
  }

  const etags: string[] = [];
  for (const inst of instructions) {
    const slice = bytes.subarray(inst.firstByte, inst.lastByte + 1);
    const putRes = await fetch(inst.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: toBody(slice)
    });
    if (!putRes.ok) {
      throw new Error(`LinkedIn video part upload failed (${putRes.status})`);
    }
    const etag = putRes.headers.get('etag');
    if (etag) etags.push(etag);
  }

  const finRes = await fetch(
    'https://api.linkedin.com/rest/videos?action=finalizeUpload',
    {
      method: 'POST',
      headers: { ...commonHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        finalizeUploadRequest: {
          video: videoUrn,
          uploadToken,
          uploadedPartIds: etags
        }
      })
    }
  );
  if (!finRes.ok) {
    const txt = await finRes.text();
    throw new Error(`LinkedIn video finalize failed: ${txt.slice(0, 200)}`);
  }

  // Wait briefly for LinkedIn video asset readiness
  await sleep(3500);

  const postRes = await fetch('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: { ...commonHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      author: cred.personUrn,
      commentary: buildCaption(video, 2900),
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: []
      },
      content: {
        media: {
          title: video.title.slice(0, 120),
          id: videoUrn
        }
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false
    })
  });

  if (!postRes.ok) {
    const txt = await postRes.text();
    throw new Error(`LinkedIn post publish failed (${postRes.status}): ${txt.slice(0, 240)}`);
  }

  const postUrn = postRes.headers.get('x-restli-id');
  return {
    url: postUrn
      ? `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}/`
      : 'https://www.linkedin.com/feed/',
    message: 'Published to LinkedIn'
  };
}

// ---------------------------------------------------------------------------
// 7. Bluesky (AT Protocol — Works Immediately With Zero Dev App Setup!)
// ---------------------------------------------------------------------------
async function publishBluesky(
  cred: PlatformCredential,
  video: VideoRecord,
  bytes: Uint8Array
): Promise<{ url: string; message: string }> {
  if (!cred.bskyIdentifier || !cred.bskyAppPassword) {
    throw new Error('Bluesky credentials missing. Reconnect Bluesky.');
  }

  const pdsUrl = (cred.bskyPdsUrl || 'https://bsky.social').replace(/\/$/, '');
  const sessionRes = await fetch(`${pdsUrl}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: cred.bskyIdentifier,
      password: cred.bskyAppPassword
    })
  });
  const session = (await sessionRes.json()) as any;
  if (!sessionRes.ok || !session?.accessJwt || !session?.did) {
    throw new Error(session?.message || 'Bluesky sign-in failed. Check your handle & App Password.');
  }

  const actualPds = (
    session?.didDoc?.service?.find((s: any) => s.id === '#atproto_pds')?.serviceEndpoint ||
    pdsUrl
  ).replace(/\/$/, '');
  const pdsHost = new URL(actualPds).host;

  // Request service auth token for Bluesky Video Service
  const exp = Math.floor(Date.now() / 1000) + 1800;
  const authRes = await fetch(
    `${actualPds}/xrpc/com.atproto.server.getServiceAuth?aud=${encodeURIComponent(
      `did:web:${pdsHost}`
    )}&lxm=com.atproto.repo.uploadBlob&exp=${exp}`,
    {
      headers: { Authorization: `Bearer ${session.accessJwt}` }
    }
  );
  const authData = (await authRes.json()) as any;
  if (!authRes.ok || !authData?.token) {
    throw new Error(authData?.message || 'Bluesky video auth token request failed');
  }

  const safeName = (video.filename || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
  const uploadRes = await fetch(
    `https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did=${encodeURIComponent(
      session.did
    )}&name=${encodeURIComponent(safeName)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authData.token}`,
        'Content-Type': video.content_type || 'video/mp4',
        'Content-Length': String(bytes.byteLength)
      },
      body: toBody(bytes)
    }
  );
  const uploadData = (await uploadRes.json()) as any;
  const jobId = uploadData?.jobId || uploadData?.jobStatus?.jobId;
  let blob = uploadData?.blob || uploadData?.jobStatus?.blob;

  if (!uploadRes.ok && !jobId && !blob) {
    throw new Error(uploadData?.message || uploadData?.error || 'Bluesky video upload failed');
  }

  // Poll Bluesky video transcoding job
  if (!blob && jobId) {
    for (let i = 0; i < 30; i++) {
      await sleep(3000);
      const jobRes = await fetch(
        `https://video.bsky.app/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`,
        { headers: { Authorization: `Bearer ${authData.token}` } }
      );
      const jobData = (await jobRes.json()) as any;
      const st = jobData?.jobStatus;
      if (st?.blob) {
        blob = st.blob;
        break;
      }
      if (st?.state === 'JOB_STATE_FAILED') {
        throw new Error(st?.error || st?.message || 'Bluesky video processing failed');
      }
    }
  }

  if (!blob) {
    throw new Error('Timed out waiting for Bluesky video processing.');
  }

  const postText = buildCaption(video, 295);
  const facets = extractBlueskyTagFacets(postText);
  const recordPayload: Record<string, any> = {
    $type: 'app.bsky.feed.post',
    text: postText,
    createdAt: new Date().toISOString(),
    embed: {
      $type: 'app.bsky.embed.video',
      video: blob,
      alt: video.title.slice(0, 200)
    }
  };
  if (facets.length > 0) {
    recordPayload.facets = facets;
  }

  const recRes = await fetch(`${actualPds}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.accessJwt}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      repo: session.did,
      collection: 'app.bsky.feed.post',
      record: recordPayload
    })
  });
  const recData = (await recRes.json()) as any;
  if (!recRes.ok || !recData?.uri) {
    throw new Error(recData?.message || 'Bluesky post creation failed');
  }

  const rkey = String(recData.uri).split('/').pop() || '';
  const handle = session.handle || cred.bskyIdentifier;
  return {
    url: `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`,
    message: 'Published to Bluesky'
  };
}

// ---------------------------------------------------------------------------
// Unified Publisher Dispatcher
// ---------------------------------------------------------------------------
export async function publishVideoToPlatforms(
  userId: string,
  accountState: UserAccountState,
  video: VideoRecord,
  targets: PlatformId[],
  signedVideoUrl: string,
  onOutcome?: (outcome: PublishOutcome) => Promise<void>
): Promise<PublishOutcome[]> {
  // Only assemble full binary buffer if at least one direct binary uploader needs it
  const needsBinary = targets.some(p => {
    const cred = accountState.platforms[p];
    if (!cred?.connected) return false;
    return p !== 'instagram';
  });

  const videoBytes = needsBinary ? await assembleVideoBuffer(userId, video) : null;
  let accountMutated = false;

  const outcomes = await Promise.all(
    targets.map(async (platform): Promise<PublishOutcome> => {
      const startedAt = Date.now();
      let outcome: PublishOutcome;
      let cred = accountState.platforms[platform];
      if (!cred || !cred.connected) {
        outcome = {
          platform,
          success: false,
          message: `${platform} is not connected yet. Connect it in Your Accounts.`
        };
      } else {
        try {
          // Refresh OAuth token automatically if expiring
          const refreshed = await refreshPlatformTokenIfNeeded(cred);
          if (refreshed.accessToken !== cred.accessToken) {
            accountState.platforms[platform] = refreshed;
            cred = refreshed;
            accountMutated = true;
          }

          if (platform === 'youtube') {
            const res = await publishYouTube(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'tiktok') {
            const res = await publishTikTok(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'instagram') {
            const res = await publishInstagram(cred, video, signedVideoUrl);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'facebook') {
            const res = await publishFacebook(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'x') {
            const res = await publishX(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'linkedin') {
            const res = await publishLinkedIn(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else if (platform === 'bluesky') {
            const res = await publishBluesky(cred, video, videoBytes!);
            outcome = { platform, success: true, ...res };
          } else {
            outcome = {
              platform,
              success: false,
              message: `Unsupported platform: ${platform}`
            };
          }
        } catch (err: any) {
          outcome = {
            platform,
            success: false,
            message: err?.message || `Failed to publish to ${platform}`
          };
        }
      }

      console.log(
        `[publish] video=${video.id} platform=${platform} ok=${outcome.success} ms=${Date.now() - startedAt} msg=${outcome.message.slice(0, 180)}`
      );
      if (onOutcome) {
        await onOutcome(outcome).catch(() => {});
      }
      return outcome;
    })
  );

  if (accountMutated) {
    await saveUserAccountState(userId, accountState);
  }

  return outcomes;
}
