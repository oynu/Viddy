import type { Config, Context } from '@netlify/functions';
import { generateSmartMetadata } from './_lib/metadata';
import {
  getOrigin,
  getOrCreateSession,
  signInternalJob
} from './_lib/session';
import {
  ALL_PLATFORMS,
  PlatformId,
  VideoRecord,
  clearUserVideos,
  deleteUserVideo,
  getUserVideo,
  listUserVideos,
  saveUserVideo,
  saveVideoChunk
} from './_lib/storage';

const ALLOWED_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);

function normalizeTargets(input?: unknown, legacyDest?: string): PlatformId[] {
  if (Array.isArray(input)) {
    const valid = input.filter((p): p is PlatformId =>
      ALL_PLATFORMS.includes(p as PlatformId)
    );
    if (valid.length > 0) return Array.from(new Set(valid));
  }
  if (legacyDest === 'both') return ['youtube', 'tiktok'];
  if (legacyDest && ALL_PLATFORMS.includes(legacyDest as PlatformId)) {
    return [legacyDest as PlatformId];
  }
  return ['youtube'];
}

async function triggerBackgroundPublish(
  origin: string,
  userId: string,
  videoIds: string[],
  targets: PlatformId[]
): Promise<void> {
  const payload = JSON.stringify({ userId, videoIds, targets, origin });
  const sig = signInternalJob(payload);
  await fetch(`${origin}/api/internal/publish-background`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-viddy-sig': sig
    },
    body: payload
  });
}

function serializeVideo(v: VideoRecord) {
  return {
    ...v,
    media_url: `/api/media/${encodeURIComponent(v.id)}`
  };
}

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = getOrigin(req);
  const { userId } = getOrCreateSession(req, context);

  // -------------------------------------------------------------------------
  // GET /api/videos — List workspace videos
  // -------------------------------------------------------------------------
  if (path === '/api/videos' && req.method === 'GET') {
    const videos = await listUserVideos(userId);
    return Response.json(videos.map(serializeVideo), {
      headers: { 'Cache-Control': 'no-store' }
    });
  }

  // -------------------------------------------------------------------------
  // PUT /api/videos/chunk — Store one <= 3 MB binary video chunk in Blobs
  // -------------------------------------------------------------------------
  if (path === '/api/videos/chunk' && req.method === 'PUT') {
    const uploadId = (url.searchParams.get('uploadId') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const index = Number(url.searchParams.get('index'));

    if (!uploadId || !Number.isInteger(index) || index < 0 || index > 200) {
      return Response.json(
        { success: false, error: 'Invalid uploadId or chunk index.' },
        { status: 400 }
      );
    }

    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 4.2 * 1024 * 1024) {
      return Response.json(
        { success: false, error: 'Chunk size must be between 1 byte and 4 MB.' },
        { status: 400 }
      );
    }

    await saveVideoChunk(userId, uploadId, index, buf);
    return Response.json({ success: true, uploadId, index, bytes: buf.byteLength });
  }

  // -------------------------------------------------------------------------
  // POST /api/videos/complete — Finalize chunked upload & generate metadata
  // -------------------------------------------------------------------------
  if (path === '/api/videos/complete' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as {
      uploadId?: string;
      filename?: string;
      contentType?: string;
      sizeBytes?: number;
      chunkCount?: number;
      duration?: number;
      width?: number;
      height?: number;
      targets?: PlatformId[];
      destination?: string;
      autoPublish?: boolean;
    };

    const uploadId = (body.uploadId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const filename = (body.filename || 'video.mp4').trim();
    const extMatch = filename.toLowerCase().match(/\.[a-z0-9]+$/);
    const ext = extMatch ? extMatch[0] : '.mp4';

    if (!uploadId || !body.chunkCount || body.chunkCount < 1) {
      return Response.json(
        { success: false, error: 'Invalid upload metadata.' },
        { status: 400 }
      );
    }
    if (!ALLOWED_EXT.has(ext)) {
      return Response.json(
        { success: false, error: `Unsupported video file extension: ${ext}` },
        { status: 400 }
      );
    }

    const targets = normalizeTargets(body.targets, body.destination);
    const meta = await generateSmartMetadata(filename);

    const record: VideoRecord = {
      id: uploadId,
      title: meta.title,
      clean_title: meta.clean_title,
      filename,
      content_type: body.contentType || 'video/mp4',
      size_bytes: Number(body.sizeBytes || 0),
      chunk_count: Number(body.chunkCount),
      duration: Number(body.duration || 0),
      width: Number(body.width || 0),
      height: Number(body.height || 0),
      script: meta.script,
      tiktok_hashtags: meta.tiktok_hashtags,
      tiktok_commentary: meta.tiktok_commentary,
      youtube_tags: meta.youtube_tags,
      status: body.autoPublish ? 'publishing' : 'ready',
      targets,
      results: {},
      created_at: new Date().toISOString()
    };

    if (body.autoPublish) {
      for (const p of targets) {
        record.results[p] = { platform: p, status: 'publishing' };
      }
    }

    await saveUserVideo(userId, record);

    if (body.autoPublish) {
      await triggerBackgroundPublish(origin, userId, [record.id], targets);
    }

    return Response.json({
      success: true,
      video: serializeVideo(record),
      message: body.autoPublish
        ? `Imported & publishing to ${targets.map(t => t.toUpperCase()).join(', ')}...`
        : 'Video imported & viral metadata crafted!'
    });
  }

  // -------------------------------------------------------------------------
  // POST /api/videos/clear — Delete all workspace videos
  // -------------------------------------------------------------------------
  if (path === '/api/videos/clear' && req.method === 'POST') {
    const deleted = await clearUserVideos(userId);
    return Response.json({
      success: true,
      message: `Cleared ${deleted} video(s).`
    });
  }

  // -------------------------------------------------------------------------
  // /api/videos/:id routes
  // -------------------------------------------------------------------------
  const videoId = context.params.id;
  if (!videoId) {
    return new Response('Not found', { status: 404 });
  }

  if (path === `/api/videos/${videoId}` && req.method === 'DELETE') {
    await deleteUserVideo(userId, videoId);
    return Response.json({ success: true, message: 'Video deleted.' });
  }

  if (path === `/api/videos/${videoId}` && req.method === 'PATCH') {
    const video = await getUserVideo(userId, videoId);
    if (!video) return Response.json({ error: 'Video not found' }, { status: 404 });

    const body = (await req.json().catch(() => ({}))) as Partial<VideoRecord>;
    if (typeof body.title === 'string') video.title = body.title;
    if (typeof body.script === 'string') video.script = body.script;
    if (typeof body.tiktok_hashtags === 'string') video.tiktok_hashtags = body.tiktok_hashtags;
    if (typeof body.tiktok_commentary === 'string') video.tiktok_commentary = body.tiktok_commentary;
    if (typeof body.youtube_tags === 'string') video.youtube_tags = body.youtube_tags;

    await saveUserVideo(userId, video);
    return Response.json({ success: true, video: serializeVideo(video) });
  }

  if (path === `/api/videos/${videoId}/auto-metadata` && req.method === 'POST') {
    const video = await getUserVideo(userId, videoId);
    if (!video) return Response.json({ error: 'Video not found' }, { status: 404 });

    const body = (await req.json().catch(() => ({}))) as { prompt?: string };
    const meta = await generateSmartMetadata(
      video.clean_title || video.filename,
      video.script,
      body.prompt
    );

    video.title = meta.title;
    video.tiktok_hashtags = meta.tiktok_hashtags;
    video.tiktok_commentary = meta.tiktok_commentary;
    video.youtube_tags = meta.youtube_tags;

    await saveUserVideo(userId, video);
    return Response.json({ success: true, video: serializeVideo(video) });
  }

  if (path === `/api/videos/${videoId}/publish` && req.method === 'POST') {
    const video = await getUserVideo(userId, videoId);
    if (!video) return Response.json({ error: 'Video not found' }, { status: 404 });

    const body = (await req.json().catch(() => ({}))) as {
      targets?: PlatformId[];
      destination?: string;
    };
    const targets = normalizeTargets(body.targets, body.destination);

    video.status = 'publishing';
    video.targets = targets;
    video.error_message = undefined;
    for (const p of targets) {
      video.results[p] = { platform: p, status: 'publishing' };
    }
    await saveUserVideo(userId, video);

    await triggerBackgroundPublish(origin, userId, [video.id], targets);
    return Response.json({
      success: true,
      targets,
      message: `Publishing to ${targets.map(t => t.toUpperCase()).join(', ')}...`
    });
  }

  return new Response('Method not allowed', { status: 405 });
};

export const config: Config = {
  path: [
    '/api/videos',
    '/api/videos/chunk',
    '/api/videos/complete',
    '/api/videos/clear',
    '/api/videos/:id',
    '/api/videos/:id/auto-metadata',
    '/api/videos/:id/publish'
  ]
};
