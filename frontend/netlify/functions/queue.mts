import type { Config, Context } from '@netlify/functions';
import {
  getOrigin,
  getOrCreateSession,
  signInternalJob
} from './_lib/session';
import {
  ALL_PLATFORMS,
  PlatformId,
  listUserVideos,
  saveUserVideo
} from './_lib/storage';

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

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = getOrigin(req);
  const { userId } = getOrCreateSession(req, context);

  if (path === '/api/queue/status' && req.method === 'GET') {
    const videos = await listUserVideos(userId);
    const publishing = videos.filter(v => v.status === 'publishing' || v.status === 'queued');
    const completed = videos.filter(v => v.status === 'published');
    const failed = videos.filter(v => v.status === 'failed');

    return Response.json({
      is_running: publishing.length > 0,
      queued_count: publishing.length,
      completed_count: completed.length,
      failed_count: failed.length,
      active_item: publishing[0]?.id || null
    });
  }

  if (path === '/api/queue/publish-all' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as {
      targets?: PlatformId[];
      destination?: string;
      video_ids?: string[];
    };
    const targets = normalizeTargets(body.targets, body.destination);
    const videos = await listUserVideos(userId);

    const pending = videos.filter(v => {
      if (body.video_ids && body.video_ids.length > 0) {
        return body.video_ids.includes(v.id);
      }
      if (v.status === 'publishing') return false;
      const missingTarget = targets.some(t => v.results?.[t]?.status !== 'published');
      return (
        v.status === 'ready' ||
        v.status === 'queued' ||
        v.status === 'failed' ||
        missingTarget
      );
    });

    if (pending.length === 0) {
      return Response.json({
        success: true,
        enqueued_count: 0,
        message: 'No pending videos to publish.'
      });
    }

    const skipAlreadyPublished = !(body.video_ids && body.video_ids.length > 0);
    for (const v of pending) {
      const videoTargets = skipAlreadyPublished
        ? targets.filter(p => v.results?.[p]?.status !== 'published')
        : targets;
      v.status = 'publishing';
      v.targets = Array.from(new Set([...(v.targets || []), ...videoTargets]));
      v.error_message = undefined;
      for (const p of videoTargets) {
        v.results[p] = { platform: p, status: 'publishing' };
      }
      await saveUserVideo(userId, v);
    }

    const payload = JSON.stringify({
      userId,
      videoIds: pending.map(v => v.id),
      targets,
      origin,
      skipAlreadyPublished
    });
    const sig = signInternalJob(payload);

    await fetch(`${origin}/api/internal/publish-background`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-viddy-sig': sig
      },
      body: payload
    });

    return Response.json({
      success: true,
      enqueued_count: pending.length,
      targets,
      message: `Publishing ${pending.length} video(s) to ${targets.map(t => t.toUpperCase()).join(', ')}!`
    });
  }

  return new Response('Method not allowed', { status: 405 });
};

export const config: Config = {
  path: ['/api/queue/status', '/api/queue/publish-all']
};
