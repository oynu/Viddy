import type { Config, Context } from '@netlify/functions';
import {
  decodeSessionCookie,
  verifySignedMediaParams
} from './_lib/session';
import {
  getUserVideo,
  getVideoChunk
} from './_lib/storage';

const CHUNK_SIZE_BYTES = 3 * 1024 * 1024; // Must match client chunk size (3 MB)

export default async (req: Request, context: Context) => {
  const videoId = context.params.id;
  if (!videoId) return new Response('Missing video id', { status: 400 });

  const url = new URL(req.url);

  // Gate private video blobs behind either:
  // 1) A short-lived HMAC-signed URL (for Instagram/Meta/Bridge server-side pulls), OR
  // 2) The owner's signed HttpOnly session cookie (for in-browser <video> preview).
  let userId = verifySignedMediaParams(videoId, url);
  if (!userId) {
    userId = decodeSessionCookie(context.cookies.get('viddy_sid'));
  }
  if (!userId) {
    return new Response('Unauthorized', { status: 401 });
  }

  const video = await getUserVideo(userId, videoId);
  if (!video) {
    return new Response('Video not found', { status: 404 });
  }

  const totalSize = video.size_bytes;
  const contentType = video.content_type || 'video/mp4';

  if (req.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300'
      }
    });
  }

  // Parse HTTP Range header (supports HTML5 <video> scrubbing & large video streaming)
  const rangeHeader = req.headers.get('range');
  let start = 0;
  let end = totalSize - 1;
  let isPartial = false;

  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    isPartial = true;
    const [rawStart, rawEnd] = rangeHeader.replace('bytes=', '').split('-');
    start = rawStart ? Number(rawStart) : 0;
    end = rawEnd ? Number(rawEnd) : Math.min(totalSize - 1, start + 6 * 1024 * 1024 - 1);
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= totalSize) end = totalSize - 1;
    if (start > end) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }
  }

  // Cap single range window at 18 MB (safely below Netlify's 20 MB streamed response cap)
  if (isPartial && end - start + 1 > 18 * 1024 * 1024) {
    end = start + 18 * 1024 * 1024 - 1;
  }

  const startChunk = Math.floor(start / CHUNK_SIZE_BYTES);
  const endChunk = Math.min(video.chunk_count - 1, Math.floor(end / CHUNK_SIZE_BYTES));
  const contentLength = end - start + 1;

  // Stream chunk slices directly into a ReadableStream so responses can reach up to 20 MB
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let idx = startChunk; idx <= endChunk; idx++) {
          const chunk = await getVideoChunk(userId!, videoId, idx);
          if (!chunk) {
            controller.error(new Error(`Missing chunk ${idx}`));
            return;
          }
          const chunkGlobalStart = idx * CHUNK_SIZE_BYTES;
          const sliceStart = Math.max(0, start - chunkGlobalStart);
          const sliceEnd = Math.min(chunk.byteLength, end - chunkGlobalStart + 1);
          if (sliceEnd > sliceStart) {
            controller.enqueue(chunk.subarray(sliceStart, sliceEnd));
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    }
  });

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(contentLength),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300'
  };

  if (isPartial) {
    headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
    return new Response(stream, { status: 206, headers });
  }

  return new Response(stream, { status: 200, headers });
};

export const config: Config = {
  path: '/api/media/:id',
  method: ['GET', 'HEAD']
};
