import type { Config } from '@netlify/functions';
import { publishVideoToPlatforms } from './_lib/publishers';
import { buildSignedMediaUrl, verifyInternalJob } from './_lib/session';
import {
  PlatformId,
  getUserAccountState,
  getUserVideo,
  saveUserVideo
} from './_lib/storage';

interface PublishJobPayload {
  userId: string;
  videoIds: string[];
  targets: PlatformId[];
  origin: string;
  skipAlreadyPublished?: boolean;
}

/**
 * Netlify Background Function (15-minute execution limit).
 * Streams video chunks from Netlify Blobs and publishes concurrently to all
 * selected social platforms without hitting synchronous 60s limits.
 */
export default async (req: Request) => {
  const rawBody = await req.text();
  const sig = req.headers.get('x-viddy-sig');

  if (!verifyInternalJob(rawBody, sig)) {
    console.error('Rejected unsigned internal publish-background invocation');
    return;
  }

  let job: PublishJobPayload;
  try {
    job = JSON.parse(rawBody) as PublishJobPayload;
  } catch {
    console.error('Invalid JSON in publish-background');
    return;
  }

  const { userId, videoIds, targets, origin } = job;
  const accountState = await getUserAccountState(userId);
  console.log(
    `[publish-bg] start videos=${videoIds.length} targets=${targets.join(',')}`
  );

  for (const videoId of videoIds) {
    const video = await getUserVideo(userId, videoId);
    if (!video) continue;

    const effectiveTargets = job.skipAlreadyPublished
      ? targets.filter(p => video.results?.[p]?.status !== 'published')
      : targets;
    if (effectiveTargets.length === 0) continue;

    // Serialize progressive blob saves so concurrent targets never clobber each other
    let saveChain = Promise.resolve();
    const persistVideo = () => {
      saveChain = saveChain.then(() => saveUserVideo(userId, video));
      return saveChain;
    };

    try {
      const signedMediaUrl = buildSignedMediaUrl(origin, userId, video.id, 1800);
      const outcomes = await publishVideoToPlatforms(
        userId,
        accountState,
        video,
        effectiveTargets,
        signedMediaUrl,
        async out => {
          video.results[out.platform] = {
            platform: out.platform,
            status: out.success ? 'published' : 'failed',
            url: out.url,
            message: out.message,
            publishedAt: out.success ? new Date().toISOString() : undefined
          };
          if (out.success) {
            if (out.platform === 'youtube' && out.url) video.youtube_url = out.url;
            if (out.platform === 'tiktok' && out.url) video.tiktok_url = out.url;
          }
          await persistVideo();
        }
      );

      let anySuccess = false;
      const errors: string[] = [];

      for (const out of outcomes) {
        video.results[out.platform] = {
          platform: out.platform,
          status: out.success ? 'published' : 'failed',
          url: out.url,
          message: out.message,
          publishedAt: out.success ? new Date().toISOString() : undefined
        };

        if (out.success) {
          anySuccess = true;
          if (out.platform === 'youtube' && out.url) video.youtube_url = out.url;
          if (out.platform === 'tiktok' && out.url) video.tiktok_url = out.url;
        } else {
          errors.push(`${out.platform.toUpperCase()}: ${out.message}`);
        }
      }

      video.status = anySuccess ? 'published' : 'failed';
      video.error_message = errors.length > 0 ? errors.join(' · ') : undefined;
      await persistVideo();
      console.log(
        `[publish-bg] done video=${video.id} status=${video.status} ok=${outcomes.filter(o => o.success).length}/${outcomes.length}`
      );
    } catch (err: any) {
      video.status = 'failed';
      video.error_message = err?.message || 'Unexpected publishing error';
      console.error(`[publish-bg] fatal video=${video.id} err=${video.error_message}`);
      for (const p of targets) {
        if (video.results[p]?.status === 'publishing') {
          video.results[p] = {
            platform: p,
            status: 'failed',
            message: video.error_message
          };
        }
      }
      await persistVideo();
    }
  }
};

export const config: Config = {
  background: true,
  path: '/api/internal/publish-background',
  method: 'POST'
};
