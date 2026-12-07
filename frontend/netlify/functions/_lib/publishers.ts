import { getEffectiveBridgeKey, publishViaLateBridge } from './bridge';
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

function buildCaption(video: VideoRecord, maxLen: number): string {
  const full = [video.title, video.tiktok_hashtags].filter(Boolean).join('\n\n').trim();
  if (full.length <= maxLen) return full;
  return `${full.slice(0, maxLen - 1)}…`;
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

  const titleBase = video.title.includes('#Shorts')
    ? video.title
    : `${video.title} #Shorts`;
  const title = titleBase.slice(0, 100);
  const tags = (video.youtube_tags || 'shorts,viral,trending')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)
    .slice(0, 15);
  const description = [
    video.title,
    video.script && video.script !== video.title ? video.script : '',
    `#Shorts ${video.tiktok_hashtags || ''}`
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
// 2. TikTok (Content Posting API v2 — Direct Post with Auto-Fallback to Draft)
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

  const caption = buildCaption(video, 2200);

  let mode: 'direct' | 'inbox' = 'direct';
  let initRes = await fetch(
    'https://open.tiktokapis.com/v2/post/publish/video/init/',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cred.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify({
        post_info: {
          title: caption,
          privacy_level: 'SELF_ONLY', // Safe default for unaudited apps; user can switch or audited apps post public
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false
        },
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: totalSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      })
    }
  );
  let initData = (await initRes.json()) as any;

  // Automatically fall back to Creator Inbox Draft if Direct Post isn't audited yet
  if (!initRes.ok || initData?.error?.code !== 'ok') {
    mode = 'inbox';
    initRes = await fetch(
      'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cred.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: JSON.stringify({
          source_info: {
            source: 'FILE_UPLOAD',
            video_size: totalSize,
            chunk_size: chunkSize,
            total_chunk_count: totalChunkCount
          }
        })
      }
    );
    initData = (await initRes.json()) as any;
  }

  const uploadUrl = initData?.data?.upload_url;
  if (!initRes.ok || !uploadUrl) {
    throw new Error(
      initData?.error?.message || `TikTok upload init failed (${initRes.status})`
    );
  }

  // Upload chunks sequentially
  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const endExclusive =
      i === totalChunkCount - 1 ? totalSize : Math.min(totalSize, start + chunkSize);
    const slice = bytes.subarray(start, endExclusive);

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(slice.byteLength),
        'Content-Range': `bytes ${start}-${endExclusive - 1}/${totalSize}`
      },
      body: toBody(slice)
    });
    if (!putRes.ok && putRes.status !== 206) {
      throw new Error(`TikTok chunk ${i + 1}/${totalChunkCount} failed (${putRes.status})`);
    }
  }

  return {
    url: 'https://www.tiktok.com/tiktokstudio/content',
    message:
      mode === 'inbox'
        ? 'Uploaded to TikTok Drafts / Creator Inbox (tap notification in TikTok app to publish)'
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
  const recRes = await fetch(`${actualPds}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.accessJwt}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      repo: session.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: postText,
        createdAt: new Date().toISOString(),
        embed: {
          $type: 'app.bsky.embed.video',
          video: blob,
          alt: video.title.slice(0, 200)
        }
      }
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
  signedVideoUrl: string
): Promise<PublishOutcome[]> {
  // Only assemble full binary buffer if at least one direct binary uploader needs it
  const needsBinary = targets.some(p => {
    const cred = accountState.platforms[p];
    if (!cred?.connected) return false;
    if (cred.viaBridge) return false;
    return p !== 'instagram';
  });

  const videoBytes = needsBinary ? await assembleVideoBuffer(userId, video) : null;
  let accountMutated = false;

  const outcomes = await Promise.all(
    targets.map(async (platform): Promise<PublishOutcome> => {
      let cred = accountState.platforms[platform];
      if (!cred || !cred.connected) {
        return {
          platform,
          success: false,
          message: `${platform} is not connected yet. Connect it in Social Accounts.`
        };
      }

      try {
        // Universal Bridge publishing path
        if (cred.viaBridge) {
          const bridgeKey = getEffectiveBridgeKey(accountState.bridge?.apiKey);
          if (!bridgeKey) {
            throw new Error('Universal Bridge API key missing. Reconnect in Social Accounts.');
          }
          const res = await publishViaLateBridge(
            bridgeKey,
            cred,
            buildCaption(video, 2200),
            signedVideoUrl
          );
          return {
            platform,
            success: true,
            url: res.url,
            message: res.message
          };
        }

        // Refresh OAuth token automatically if expiring
        const refreshed = await refreshPlatformTokenIfNeeded(cred);
        if (refreshed.accessToken !== cred.accessToken) {
          accountState.platforms[platform] = refreshed;
          cred = refreshed;
          accountMutated = true;
        }

        if (platform === 'youtube') {
          const res = await publishYouTube(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }
        if (platform === 'tiktok') {
          const res = await publishTikTok(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }
        if (platform === 'instagram') {
          const res = await publishInstagram(cred, video, signedVideoUrl);
          return { platform, success: true, ...res };
        }
        if (platform === 'facebook') {
          const res = await publishFacebook(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }
        if (platform === 'x') {
          const res = await publishX(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }
        if (platform === 'linkedin') {
          const res = await publishLinkedIn(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }
        if (platform === 'bluesky') {
          const res = await publishBluesky(cred, video, videoBytes!);
          return { platform, success: true, ...res };
        }

        return {
          platform,
          success: false,
          message: `Unsupported platform: ${platform}`
        };
      } catch (err: any) {
        return {
          platform,
          success: false,
          message: err?.message || `Failed to publish to ${platform}`
        };
      }
    })
  );

  if (accountMutated) {
    await saveUserAccountState(userId, accountState);
  }

  return outcomes;
}
