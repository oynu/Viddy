import React, { useState, useEffect, useRef } from 'react';
import {
  UploadCloud,
  Check,
  ExternalLink,
  Copy,
  Hash,
  MessageSquareQuote,
  Trash2,
  Sparkles,
  ArrowUpRight,
  AlertCircle,
  Loader2,
  Play,
  Zap,
  Link2,
  LogOut,
  CheckCircle2,
  XCircle,
  Share2
} from 'lucide-react';
import { LiquidGlassCanvas } from './components/LiquidGlassCanvas';

type PlatformId =
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'x'
  | 'linkedin'
  | 'bluesky';

interface PlatformMeta {
  id: PlatformId;
  label: string;
  shortLabel: string;
  oauthProvider?: 'google' | 'tiktok' | 'meta' | 'x' | 'linkedin';
  quickUploadUrl: string;
}

const PLATFORMS: PlatformMeta[] = [
  {
    id: 'youtube',
    label: 'YouTube Shorts',
    shortLabel: 'YouTube',
    oauthProvider: 'google',
    quickUploadUrl: 'https://studio.youtube.com/'
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TikTok',
    oauthProvider: 'tiktok',
    quickUploadUrl: 'https://www.tiktok.com/tiktokstudio/upload'
  },
  {
    id: 'instagram',
    label: 'Instagram Reels',
    shortLabel: 'Instagram',
    oauthProvider: 'meta',
    quickUploadUrl: 'https://www.instagram.com/'
  },
  {
    id: 'facebook',
    label: 'Facebook Reels',
    shortLabel: 'Facebook',
    oauthProvider: 'meta',
    quickUploadUrl: 'https://www.facebook.com/reels/create'
  },
  {
    id: 'x',
    label: 'X (Twitter)',
    shortLabel: 'X',
    oauthProvider: 'x',
    quickUploadUrl: 'https://x.com/compose/post'
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LinkedIn',
    oauthProvider: 'linkedin',
    quickUploadUrl: 'https://www.linkedin.com/feed/'
  },
  {
    id: 'bluesky',
    label: 'Bluesky',
    shortLabel: 'Bluesky',
    quickUploadUrl: 'https://bsky.app/'
  }
];

const CHUNK_SIZE_BYTES = 3 * 1024 * 1024;

interface VideoMeta {
  duration: number;
  width: number;
  height: number;
}

function extractVideoMeta(file: File): Promise<VideoMeta> {
  return new Promise(resolve => {
    const empty = { duration: 0, width: 0, height: 0 };
    try {
      const video = document.createElement('video');
      video.preload = 'metadata';
      const url = URL.createObjectURL(file);
      video.onloadedmetadata = () => {
        const meta = {
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0
        };
        URL.revokeObjectURL(url);
        resolve(meta);
      };
      video.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(empty);
      };
      video.src = url;
    } catch {
      resolve(empty);
    }
  });
}

// Re-renders a horizontal video into a vertical 1080x1920 (9:16) video entirely
// in the user's browser (blurred background + centered video). Real-time speed.
async function convertToVertical(
  file: File,
  onProgress?: (fraction: number) => void
): Promise<File> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Could not read this video file.'));
  });

  const W = 1080;
  const H = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Your browser cannot convert videos.');

  const stream = canvas.captureStream(30);
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  const audioCtx = AC ? new AC() : null;
  try {
    if (audioCtx) {
      const srcNode = audioCtx.createMediaElementSource(video);
      const dest = audioCtx.createMediaStreamDestination();
      srcNode.connect(dest); // not connected to speakers -> silent while converting
      dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
    }
  } catch {
    // Silent video or browser without audio capture still converts cleanly
  }

  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  const mime = candidates.find(m => (window as any).MediaRecorder?.isTypeSupported?.(m));
  if (!mime) {
    audioCtx?.close().catch(() => {});
    URL.revokeObjectURL(url);
    throw new Error('Your browser cannot convert videos. Use Chrome, Edge or Brave.');
  }

  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: 8_000_000
  });
  const parts: BlobPart[] = [];
  recorder.ondataavailable = e => {
    if (e.data && e.data.size > 0) parts.push(e.data);
  };
  const stopped = new Promise<void>(resolve => {
    recorder.onstop = () => resolve();
  });

  const vw = video.videoWidth || W;
  const vh = video.videoHeight || H;
  const coverScale = Math.max(W / vw, H / vh);
  const containScale = Math.min(W / vw, H / vh);
  let raf = 0;

  const draw = () => {
    ctx.filter = 'blur(40px) brightness(0.55)';
    ctx.drawImage(
      video,
      (W - vw * coverScale) / 2,
      (H - vh * coverScale) / 2,
      vw * coverScale,
      vh * coverScale
    );
    ctx.filter = 'none';
    ctx.drawImage(
      video,
      (W - vw * containScale) / 2,
      (H - vh * containScale) / 2,
      vw * containScale,
      vh * containScale
    );
    if (onProgress && video.duration) onProgress(video.currentTime / video.duration);
    raf = requestAnimationFrame(draw);
  };

  try {
    if (audioCtx) await audioCtx.resume().catch(() => {});
    try {
      await video.play();
    } catch {
      throw new Error('Your browser blocked playback. Click the button again to convert.');
    }
    recorder.start(500);
    draw();

    await new Promise<void>((resolve, reject) => {
      video.onended = () => resolve();
      video.onerror = () => reject(new Error('Video playback interrupted during conversion.'));
    });
    cancelAnimationFrame(raf);
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
  } finally {
    cancelAnimationFrame(raf);
    audioCtx?.close().catch(() => {});
    URL.revokeObjectURL(url);
  }

  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const base = file.name.replace(/\.[^.]+$/, '');
  const outFile = new File(parts, `${base}-9x16.${ext}`, {
    type: ext === 'mp4' ? 'video/mp4' : 'video/webm'
  });
  if (outFile.size === 0) {
    throw new Error('Converted video was empty. Keep this tab visible during conversion.');
  }
  return outFile;
}

async function downloadVideoBlob(video: any): Promise<Blob> {
  const total = Number(video.size_bytes || 0);
  const step = 15 * 1024 * 1024;
  const chunks: BlobPart[] = [];
  for (let start = 0; start < total; start += step) {
    const end = Math.min(total - 1, start + step - 1);
    const res = await fetch(video.media_url, { headers: { Range: `bytes=${start}-${end}` } });
    if (!res.ok && res.status !== 206) throw new Error('Could not load the video to convert it.');
    chunks.push(await res.arrayBuffer());
  }
  return new Blob(chunks, { type: video.content_type || 'video/mp4' });
}

function generateUploadId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const GoogleIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
    />
  </svg>
);

export const App: React.FC = () => {
  const [videos, setVideos] = useState<any[]>([]);
  const [channels, setChannels] = useState<any>({
    mode: 'netlify',
    user: null,
    platforms: {},
    oauth_configured: {}
  });
  const [queueStatus, setQueueStatus] = useState<any>({
    is_running: false,
    queued_count: 0,
    completed_count: 0,
    failed_count: 0,
    active_item: null
  });

  const [selectedTargets, setSelectedTargets] = useState<PlatformId[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('viddy_selected_targets') || '[]');
      if (Array.isArray(saved)) {
        const valid = saved.filter((id: any) => PLATFORMS.some(p => p.id === id)) as PlatformId[];
        if (valid.length > 0) return valid;
      }
    } catch {}
    return ['youtube'];
  });
  const [autoPublishOnDrop, setAutoPublishOnDrop] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [notification, setNotification] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showChannelsModal, setShowChannelsModal] = useState<boolean>(false);
  const [showBlueskyForm, setShowBlueskyForm] = useState<boolean>(false);
  const [bskyHandle, setBskyHandle] = useState<string>('');
  const [bskyPassword, setBskyPassword] = useState<string>('');
  const [bskyConnecting, setBskyConnecting] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const showNotification = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 5000);
  };

  const getPlatformInfo = (id: PlatformId) => {
    return (
      channels?.platforms?.[id] ||
      (id === 'youtube' ? channels?.youtube : id === 'tiktok' ? channels?.tiktok : null) || {
        connected: false
      }
    );
  };

  const connectedPlatforms = PLATFORMS.filter(p => getPlatformInfo(p.id)?.connected);

  const isDirectLoginReady = (meta: PlatformMeta) => {
    if (meta.id === 'bluesky') return true;
    return Boolean(meta.oauthProvider && channels?.oauth_configured?.[meta.oauthProvider]);
  };

  const fetchVideos = async () => {
    try {
      const res = await fetch('/api/videos');
      if (res.ok) setVideos(await res.json());
    } catch (_) {}
  };

  const fetchChannels = async () => {
    try {
      const res = await fetch('/api/channels');
      if (res.ok) {
        const data = await res.json();
        setChannels(data);
        const connected = PLATFORMS.map(p => p.id).filter(
          id => data?.platforms?.[id]?.connected
        );
        if (connected.length > 0) {
          setSelectedTargets(prev => {
            const stillConnected = prev.filter(id => connected.includes(id));
            return stillConnected.length > 0 ? prev : connected;
          });
        }
      }
    } catch (_) {}
  };

  useEffect(() => {
    try {
      localStorage.setItem('viddy_selected_targets', JSON.stringify(selectedTargets));
    } catch {}
  }, [selectedTargets]);

  const fetchQueueStatus = async () => {
    try {
      const res = await fetch('/api/queue/status');
      if (res.ok) setQueueStatus(await res.json());
    } catch (_) {}
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const authError = params.get('auth_error');

    if (connected) {
      const newlyConnected = connected
        .split(',')
        .map(p => p.trim() as PlatformId)
        .filter(p => PLATFORMS.some(m => m.id === p));
      if (newlyConnected.length > 0) {
        setSelectedTargets(prev => Array.from(new Set([...prev, ...newlyConnected])));
      }
      const names = connected
        .split(',')
        .map(p => p.toUpperCase())
        .join(' + ');
      showNotification(`✓ Connected ${names}!`);
    } else if (authError) {
      showNotification(authError);
    }

    if (connected || authError) {
      window.history.replaceState({}, '', '/');
    }

    fetchVideos();
    fetchChannels();
    fetchQueueStatus();

    const interval = setInterval(() => {
      fetchQueueStatus();
      fetchVideos();
    }, 4500);
    return () => clearInterval(interval);
  }, []);

  const toggleTarget = (id: PlatformId) => {
    setSelectedTargets(prev => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter(p => p !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const selectAllConnected = () => {
    if (connectedPlatforms.length > 0) {
      setSelectedTargets(connectedPlatforms.map(p => p.id));
    }
  };

  const uploadFileToServer = async (
    file: File,
    meta: VideoMeta,
    opts: { targets: PlatformId[]; autoPublish: boolean },
    onPct?: (fraction: number) => void
  ) => {
    const uploadId = generateUploadId();
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

    for (let c = 0; c < totalChunks; c++) {
      const start = c * CHUNK_SIZE_BYTES;
      const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
      const chunkRes = await fetch(
        `/api/videos/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${c}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file.slice(start, end)
        }
      );
      if (!chunkRes.ok) {
        const errData = await chunkRes.json().catch(() => ({}));
        throw new Error(errData?.error || `Chunk upload failed (${chunkRes.status})`);
      }
      onPct?.((c + 1) / totalChunks);
    }

    const completeRes = await fetch('/api/videos/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadId,
        filename: file.name,
        contentType: file.type || 'video/mp4',
        sizeBytes: file.size,
        chunkCount: totalChunks,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        targets: opts.targets,
        autoPublish: opts.autoPublish
      })
    });
    const completeData = await completeRes.json();
    if (!completeRes.ok || !completeData.success) {
      throw new Error(completeData?.error || 'Failed to finalize upload');
    }
  };

  const handleFixForShorts = async (video: any) => {
    setIsUploading(true);
    setUploadProgress(2);
    try {
      showNotification('Converting to vertical 9:16 for Shorts. Keep this tab open and visible...');
      const blob = await downloadVideoBlob(video);
      const original = new File([blob], video.filename || 'video.mp4', {
        type: video.content_type || 'video/mp4'
      });
      const converted = await convertToVertical(original, f =>
        setUploadProgress(Math.max(2, Math.round(f * 80)))
      );
      const meta = await extractVideoMeta(converted);
      await uploadFileToServer(
        converted,
        { duration: video.duration || meta.duration, width: 1080, height: 1920 },
        { targets: video.targets?.length ? video.targets : selectedTargets, autoPublish: false },
        f => setUploadProgress(80 + Math.round(f * 19))
      );
      await fetch(`/api/videos/${video.id}`, { method: 'DELETE' });
      showNotification('✓ Converted to 9:16. Now press Auto-Post.');
      await fetchVideos();
    } catch (e: any) {
      showNotification(e?.message || 'Conversion failed.');
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploading(true);
    setUploadProgress(5);
    showNotification(`Uploading ${files.length} video(s)...`);

    try {
      const isNetlify = channels?.mode !== 'local';

      if (isNetlify) {
        const totalFiles = files.length;
        for (let fIdx = 0; fIdx < totalFiles; fIdx++) {
          let file = files[fIdx];
          let meta = await extractVideoMeta(file);

          // YouTube only makes Shorts from vertical/square videos: auto-convert horizontal ones.
          if (selectedTargets.includes('youtube') && meta.width > 0 && meta.width > meta.height) {
            showNotification(
              'Horizontal video detected. Converting to 9:16 for YouTube Shorts (keep this tab open)...'
            );
            try {
              file = await convertToVertical(file, f =>
                setUploadProgress(
                  Math.max(5, Math.round(((fIdx + f * 0.8) / totalFiles) * 100))
                )
              );
              meta = { duration: meta.duration, width: 1080, height: 1920 };
            } catch (convErr: any) {
              showNotification(
                (convErr?.message || 'Conversion failed.') +
                  ' Uploading the original; YouTube will not accept it as a Short.'
              );
            }
          }

          const connectedSelected = selectedTargets.filter(t => getPlatformInfo(t)?.connected);
          const shouldAutoPublish = autoPublishOnDrop && connectedSelected.length > 0;

          await uploadFileToServer(
            file,
            meta,
            {
              targets: shouldAutoPublish ? connectedSelected : selectedTargets,
              autoPublish: shouldAutoPublish
            },
            f =>
              setUploadProgress(
                Math.max(5, Math.min(95, Math.round(((fIdx + 0.8 + f * 0.2) / totalFiles) * 100)))
              )
          );
          setUploadProgress(Math.round(((fIdx + 1) / totalFiles) * 100));
        }

        showNotification(
          autoPublishOnDrop && connectedPlatforms.length > 0
            ? `Uploaded & publishing to your connected account(s)!`
            : `Imported ${totalFiles} video(s) & crafted viral captions!`
        );
      } else {
        const formData = new FormData();
        for (let i = 0; i < files.length; i++) {
          formData.append('files', files[i]);
        }
        formData.append('destination', selectedTargets[0] || 'tiktok');
        formData.append('auto_publish', String(autoPublishOnDrop));
        const res = await fetch('/api/videos/upload', { method: 'POST', body: formData });
        const data = await res.json();
        showNotification(data.message || `Imported ${data.count || files.length} video(s).`);
      }

      await fetchVideos();
      await fetchQueueStatus();
    } catch (e: any) {
      showNotification(e?.message || 'Error uploading videos.');
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConnectPlatform = (meta: PlatformMeta) => {
    if (meta.id === 'bluesky') {
      setShowBlueskyForm(prev => !prev);
      return;
    }
    if (meta.oauthProvider && channels?.oauth_configured?.[meta.oauthProvider]) {
      window.location.href = `/api/auth/${meta.oauthProvider}/start`;
    }
  };

  const handleQuickShare = async (video: any, targetId?: PlatformId) => {
    const caption = `${video.title}\n\n${video.tiktok_hashtags || ''}`.trim();
    try {
      await navigator.clipboard.writeText(caption);
    } catch (_) {}

    const mediaUrl = getVideoSrc(video);
    const navAny = navigator as any;
    if (!targetId && navAny.share && mediaUrl) {
      try {
        showNotification('Caption copied! Opening share sheet...');
        const blob = await fetch(mediaUrl).then(r => r.blob());
        const file = new File([blob], video.filename || 'viddy-video.mp4', {
          type: video.content_type || 'video/mp4'
        });
        if (navAny.canShare && navAny.canShare({ files: [file] })) {
          await navAny.share({ files: [file], title: video.title, text: caption });
          return;
        }
      } catch (_) {}
    }

    const chosen =
      PLATFORMS.find(p => p.id === (targetId || selectedTargets[0])) || PLATFORMS[0];
    showNotification(`Caption copied! Opening ${chosen.label}...`);
    window.open(chosen.quickUploadUrl, '_blank', 'noopener,noreferrer');
  };

  const handlePublishSingle = async (videoId: string | number) => {
    const connectedSelected = selectedTargets.filter(t => getPlatformInfo(t)?.connected);
    const disconnectedSelected = selectedTargets.filter(t => !getPlatformInfo(t)?.connected);
    if (connectedSelected.length === 0) {
      const video = videos.find(v => v.id === videoId);
      if (video) {
        handleQuickShare(video);
      } else {
        setShowChannelsModal(true);
      }
      return;
    }

    try {
      const res = await fetch(`/api/videos/${videoId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targets: connectedSelected,
          destination: connectedSelected[0]
        })
      });
      const data = await res.json();
      if (data.success) {
        const skippedNote =
          disconnectedSelected.length > 0
            ? ` (Connect ${disconnectedSelected.map(t => t.toUpperCase()).join(', ')} in Your Accounts to include it too.)`
            : '';
        showNotification(
          (data.message ||
            `Publishing to ${connectedSelected.map(t => t.toUpperCase()).join(', ')}...`) +
            skippedNote
        );
        await fetchQueueStatus();
        await fetchVideos();
      } else {
        showNotification(data.error || 'Failed to publish video.');
      }
    } catch {
      showNotification('Failed to publish video.');
    }
  };

  const handlePublishAll = async () => {
    const connectedSelected = selectedTargets.filter(t => getPlatformInfo(t)?.connected);
    if (connectedSelected.length === 0) {
      setShowChannelsModal(true);
      showNotification('Connect an account first, or use Quick Share on any video.');
      return;
    }
    try {
      const res = await fetch('/api/queue/publish-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targets: connectedSelected,
          destination: connectedSelected[0]
        })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(
          data.message ||
            `Publishing ${data.enqueued_count} video(s) to ${connectedSelected
              .map(t => t.toUpperCase())
              .join(', ')}!`
        );
        await fetchQueueStatus();
        await fetchVideos();
      }
    } catch {
      showNotification('Failed to start publishing.');
    }
  };

  const handleClearAll = async () => {
    try {
      await fetch('/api/videos/clear', { method: 'POST' });
      setVideos([]);
      showNotification('Cleared all videos.');
      await fetchQueueStatus();
    } catch {
      showNotification('Failed to clear videos.');
    }
  };

  const handleDeleteVideo = async (videoId: string | number) => {
    try {
      const res = await fetch(`/api/videos/${videoId}`, { method: 'DELETE' });
      if (res.ok) {
        setVideos(prev => prev.filter(v => v.id !== videoId));
        showNotification('Video removed.');
      }
    } catch {
      showNotification('Failed to delete video.');
    }
  };

  const handleRegenerateMetadata = async (videoId: string | number) => {
    try {
      showNotification('Regenerating caption & hashtags...');
      const res = await fetch(`/api/videos/${videoId}/auto-metadata`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showNotification('Caption & hashtags updated!');
        await fetchVideos();
      }
    } catch {
      showNotification('Failed to generate metadata.');
    }
  };

  const handleConnectBluesky = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bskyHandle.trim() || !bskyPassword.trim()) return;
    setBskyConnecting(true);
    try {
      const res = await fetch('/api/channels/bluesky', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: bskyHandle.trim(),
          app_password: bskyPassword.trim()
        })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(`✓ Connected Bluesky (${data.account_name})!`);
        setBskyHandle('');
        setBskyPassword('');
        setShowBlueskyForm(false);
        await fetchChannels();
      } else {
        showNotification(data.error || 'Could not connect Bluesky.');
      }
    } catch {
      showNotification('Failed to connect Bluesky.');
    } finally {
      setBskyConnecting(false);
    }
  };

  const handleDisconnect = async (platform: string) => {
    try {
      await fetch('/api/channels/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform })
      });
      showNotification(`Disconnected ${platform.toUpperCase()}.`);
      await fetchChannels();
    } catch {
      showNotification('Failed to disconnect.');
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      window.location.reload();
    } catch (_) {}
  };

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const pendingVideos = videos.filter(
    v => v.status === 'ready' || v.status === 'queued' || v.status === 'failed'
  );

  const getVideoSrc = (video: any) => {
    if (video.media_url) return video.media_url;
    if (video.video_path) {
      return `/media/${
        video.video_path.replace(/\\/g, '/').split('output/')[1] || 'uploads/video.mp4'
      }`;
    }
    return '';
  };

  const anySelectedConnected = selectedTargets.some(t => getPlatformInfo(t)?.connected);

  return (
    <div className="min-h-screen text-white selection:bg-purple-500 selection:text-white font-sans antialiased relative overflow-x-hidden pb-24">
      <LiquidGlassCanvas />

      <div className="fixed -top-44 left-1/2 -translate-x-1/2 w-[960px] h-[520px] bg-gradient-to-b from-purple-500/[0.18] via-fuchsia-500/[0.06] to-transparent rounded-full blur-[130px] pointer-events-none -z-10" />
      <div className="fixed top-1/4 -left-40 w-[580px] h-[580px] bg-violet-600/[0.1] rounded-full blur-[130px] pointer-events-none -z-10" />
      <div className="fixed top-1/2 -right-40 w-[580px] h-[580px] bg-purple-500/[0.1] rounded-full blur-[130px] pointer-events-none -z-10" />

      {notification && (
        <div className="fixed top-6 right-6 z-50 glass-modal px-4 py-2.5 rounded-full text-xs font-medium flex items-center gap-2.5 shadow-2xl border border-purple-400/35 max-w-md animate-in fade-in slide-in-from-top-2 duration-200">
          <span className="w-2 h-2 shrink-0 rounded-full bg-purple-400 shadow-[0_0_10px_rgba(192,132,252,1)] animate-pulse" />
          <span className="text-white tracking-tight truncate">{notification}</span>
        </div>
      )}

      {/* Floating Liquid Glass Header */}
      <div className="sticky top-5 z-40 max-w-4xl mx-auto px-4 w-full relative">
        <header className="glass-panel rounded-2xl px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all relative overflow-hidden">
          <div className="absolute top-0 left-10 right-10 h-[1px] bg-gradient-to-r from-transparent via-purple-300/60 to-transparent pointer-events-none" />

          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-white via-purple-100 to-purple-400 flex items-center justify-center text-black font-black text-xs shadow-[0_0_20px_rgba(168,85,247,0.5)] border border-white/80">
              V
            </div>
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-sm tracking-widest font-black uppercase bg-gradient-to-r from-white via-purple-100 to-purple-300 bg-clip-text text-transparent">
                VIDDY
              </span>
              <span className="text-xs text-purple-400/40 font-mono">/</span>
              <span className="text-xs text-zinc-300/90 font-medium tracking-tight">
                Auto-Video Publisher
              </span>
            </div>

            {queueStatus?.is_running && (
              <span className="ml-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-purple-500/20 border border-purple-400/40 text-purple-200 flex items-center gap-1.5 animate-pulse">
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                Publishing ({queueStatus.queued_count})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {channels?.user ? (
              <div className="flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full glass-pill border-purple-400/35">
                {channels.user.picture ? (
                  <img
                    src={channels.user.picture}
                    alt=""
                    className="w-5 h-5 rounded-full border border-white/40"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="w-5 h-5 rounded-full bg-purple-500/40 flex items-center justify-center text-[10px] font-bold">
                    {(channels.user.name || channels.user.email || 'U')[0]}
                  </span>
                )}
                <span className="text-xs font-mono text-white max-w-[130px] truncate">
                  {channels.user.name || channels.user.email}
                </span>
                <button
                  onClick={handleLogout}
                  title="Sign out"
                  className="text-zinc-400 hover:text-white transition-colors cursor-pointer ml-1"
                >
                  <LogOut className="w-3 h-3" />
                </button>
              </div>
            ) : channels?.oauth_configured?.google ? (
              <button
                onClick={() => (window.location.href = '/api/auth/google/start')}
                className="px-3.5 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
              >
                <GoogleIcon className="w-3.5 h-3.5" />
                <span>Sign in with Google</span>
              </button>
            ) : null}

            <button
              onClick={() => setShowChannelsModal(true)}
              className={`px-4 py-1.5 rounded-full text-xs flex items-center gap-2 transition-all cursor-pointer ${
                connectedPlatforms.length > 0 || channels?.oauth_configured?.google
                  ? 'glass-pill font-mono text-white border-purple-400/35 hover:border-purple-300/70'
                  : 'liquid-btn-primary font-semibold'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>
                {connectedPlatforms.length > 0
                  ? `Accounts (${connectedPlatforms.length})`
                  : 'Accounts'}
              </span>
              {connectedPlatforms.length > 0 && (
                <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]" />
              )}
            </button>

            {videos.length > 0 && (
              <button
                onClick={handleClearAll}
                title="Clear all videos"
                className="p-2 rounded-full glass-pill hover:border-rose-500/50 text-zinc-300 hover:text-rose-400 transition-all cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </header>
      </div>

      {/* Main Content */}
      <main className="max-w-3xl mx-auto px-6 pt-10 space-y-8 relative z-10">
        {/* Multi-Platform Target Picker */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400 shadow-[0_0_8px_rgba(192,132,252,0.9)]" />
              <span className="text-xs font-mono uppercase tracking-widest text-purple-200/80 font-semibold">
                Upload Targets ({selectedTargets.length} selected)
              </span>
            </div>

            <div className="flex items-center gap-3">
              {connectedPlatforms.length > 1 && (
                <button
                  onClick={selectAllConnected}
                  className="text-[11px] font-mono text-purple-200/80 hover:text-white transition-colors cursor-pointer"
                >
                  Select Connected
                </button>
              )}
              <button
                onClick={() => setShowChannelsModal(true)}
                className="text-[11px] font-mono text-zinc-300 hover:text-purple-200 transition-colors cursor-pointer"
              >
                Manage Accounts
              </button>
            </div>
          </div>

          <div className="p-1.5 rounded-2xl glass-panel flex flex-wrap items-center gap-1.5 shadow-inner">
            {PLATFORMS.map(p => {
              const info = getPlatformInfo(p.id);
              const isSelected = selectedTargets.includes(p.id);
              return (
                <button
                  key={p.id}
                  onClick={() => toggleTarget(p.id)}
                  className={`px-3.5 py-1.5 rounded-full text-xs flex items-center gap-2 transition-all cursor-pointer ${
                    isSelected
                      ? 'glass-pill-active font-semibold shadow-md'
                      : 'text-zinc-300 hover:text-white font-medium hover:bg-purple-500/[0.14]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      info?.connected
                        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]'
                        : isSelected
                        ? 'bg-purple-700/60'
                        : 'bg-zinc-500/60'
                    }`}
                  />
                  <span>{p.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean, Minimalist Liquid Glass Drop Box */}
        <section
          onDragOver={e => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={e => {
            e.preventDefault();
            setIsDragging(false);
            handleFileUpload(e.dataTransfer.files);
          }}
          className={`rounded-3xl p-12 text-center transition-all cursor-pointer group relative overflow-hidden glass-dropzone ${
            isDragging ? 'glass-dropzone-dragover' : ''
          }`}
          onClick={() => !isUploading && fileInputRef.current?.click()}
        >
          <div className="absolute top-0 left-1/6 right-1/6 h-[1.5px] bg-gradient-to-r from-transparent via-white/80 to-transparent pointer-events-none group-hover:via-purple-200 transition-all duration-300" />
          <div className="absolute bottom-0 left-1/4 right-1/4 h-[1px] bg-gradient-to-r from-transparent via-purple-400/50 to-transparent pointer-events-none" />
          <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-80 h-48 bg-purple-500/20 rounded-full blur-3xl pointer-events-none group-hover:bg-purple-500/30 transition-all duration-500" />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/mp4,video/quicktime,video/webm,video/x-matroska,video/avi,video/*"
            className="hidden"
            onChange={e => handleFileUpload(e.target.files)}
          />

          <div className="flex flex-col items-center justify-center space-y-5 relative z-10">
            <div className="relative">
              <div className="absolute -inset-2 rounded-3xl bg-gradient-to-tr from-purple-500/40 via-fuchsia-400/20 to-white/30 blur-xl opacity-70 group-hover:opacity-100 transition-opacity duration-300" />
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-b from-white/[0.22] via-purple-500/[0.12] to-black/40 border border-white/[0.35] shadow-[inset_0_1.5px_2px_rgba(255,255,255,0.6),inset_0_-1.5px_2px_rgba(168,85,247,0.4),0_16px_32px_rgba(0,0,0,0.6)] flex items-center justify-center group-hover:scale-105 group-hover:-translate-y-0.5 transition-all duration-300 backdrop-blur-xl relative">
                {isUploading ? (
                  <Loader2 className="w-7 h-7 text-purple-200 animate-spin" />
                ) : (
                  <UploadCloud className="w-7 h-7 text-white drop-shadow-[0_0_12px_rgba(192,132,252,0.8)]" />
                )}
              </div>
            </div>

            <h2 className="text-base font-semibold text-white tracking-tight">
              {isUploading
                ? `Uploading your videos... ${uploadProgress}%`
                : 'Drop your videos here or click to import'}
            </h2>

            {isUploading && (
              <div className="w-64 h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-purple-400 via-fuchsia-300 to-white transition-all duration-200"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            )}

            <div
              className="pt-1"
              onClick={e => {
                e.stopPropagation();
                setAutoPublishOnDrop(!autoPublishOnDrop);
              }}
            >
              <div className="inline-flex items-center gap-3 px-4 py-2 rounded-full glass-pill border-white/20 hover:border-purple-300/50 cursor-pointer select-none">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoPublishOnDrop}
                  className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors duration-300 ${
                    autoPublishOnDrop
                      ? 'bg-gradient-to-r from-purple-500 to-fuchsia-500 shadow-[0_0_12px_rgba(168,85,247,0.7)]'
                      : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform duration-300 ${
                      autoPublishOnDrop ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
                <span className="text-xs font-mono text-zinc-200 flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-purple-300 fill-purple-300" />
                  Auto-post immediately upon drop
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Batch Action Bar */}
        {videos.length > 0 && (
          <div className="flex items-center justify-between pt-2 glass-panel px-5 py-3 rounded-2xl">
            <span className="text-xs font-mono text-purple-100/80">
              {videos.length} video(s) ·{' '}
              <span className="text-white font-semibold">
                {videos.filter(v => v.status === 'published').length} published
              </span>
            </span>

            {pendingVideos.length > 0 && anySelectedConnected && (
              <button
                onClick={handlePublishAll}
                className="px-5 py-2 rounded-full liquid-btn-primary text-xs font-bold flex items-center gap-2 transition-all cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Post All ({pendingVideos.length})</span>
              </button>
            )}
          </div>
        )}

        {/* Video Cards */}
        {videos.length > 0 && (
          <div className="space-y-6">
            {videos.map(video => {
              const resultsObj = video.results || {};
              const resultEntries = Object.values(resultsObj) as any[];
              const publishedCount = resultEntries.filter(r => r.status === 'published').length;
              const failedCount = resultEntries.filter(r => r.status === 'failed').length;
              const isPartial = video.status === 'published' && failedCount > 0;
              const connectedSelectedCount = selectedTargets.filter(
                t => getPlatformInfo(t)?.connected
              ).length;
              const deliveryNotes = resultEntries.filter(
                r =>
                  r.status === 'published' &&
                  r.message &&
                  !/^Published to (YouTube Shorts|TikTok|Instagram|Facebook|X|LinkedIn|Bluesky)$/i.test(
                    r.message
                  )
              );

              return (
                <article
                  key={video.id}
                  className="glass-card rounded-3xl p-6 space-y-4 relative overflow-hidden group"
                >
                  <div className="absolute top-0 left-8 right-8 h-[1.5px] bg-gradient-to-r from-transparent via-purple-200/60 to-transparent pointer-events-none group-hover:via-white/90 transition-all duration-300" />

                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-mono uppercase px-2.5 py-0.5 rounded-full bg-purple-500/15 border border-purple-400/25 text-purple-200">
                          {video.duration ? `${Number(video.duration).toFixed(1)}s` : 'Video'}
                        </span>

                        <span
                          className={`text-[10px] font-mono px-3 py-0.5 rounded-full border uppercase backdrop-blur-md ${
                            isPartial
                              ? 'bg-amber-500/15 text-amber-200 border-amber-400/45'
                              : video.status === 'published'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 shadow-[0_0_12px_rgba(52,211,153,0.25)]'
                              : video.status === 'publishing'
                              ? 'bg-purple-500/25 text-purple-200 border-purple-400/45 animate-pulse shadow-[0_0_14px_rgba(168,85,247,0.35)]'
                              : video.status === 'failed'
                              ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                              : 'bg-white/[0.07] text-zinc-200 border-white/[0.16]'
                          }`}
                        >
                          {isPartial
                            ? `Partial (${publishedCount}/${publishedCount + failedCount})`
                            : video.status === 'published'
                            ? 'Published'
                            : video.status === 'publishing'
                            ? 'Publishing...'
                            : video.status === 'failed'
                            ? 'Needs Attention'
                            : 'Ready'}
                        </span>

                        {video.width > 0 && video.height > 0 && (
                          video.width > video.height ? (
                            <button
                              onClick={() => handleFixForShorts(video)}
                              disabled={isUploading}
                              title="YouTube only makes Shorts from vertical videos. Click to convert to 9:16."
                              className="text-[10px] font-mono px-3 py-0.5 rounded-full border border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 cursor-pointer disabled:opacity-50"
                            >
                              Horizontal: Fix for Shorts (9:16)
                            </button>
                          ) : video.duration > 180 ? (
                            <span className="text-[10px] font-mono px-3 py-0.5 rounded-full border border-amber-400/50 bg-amber-500/15 text-amber-200">
                              Over 3 min: not a Short
                            </span>
                          ) : (
                            <span className="text-[10px] font-mono px-3 py-0.5 rounded-full border border-emerald-400/35 bg-emerald-500/10 text-emerald-300">
                              Shorts-ready
                            </span>
                          )
                        )}
                      </div>

                      <h3 className="text-base font-semibold text-white tracking-tight">
                        {video.title}
                      </h3>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {anySelectedConnected ? (
                        <>
                          <button
                            onClick={() => handleQuickShare(video)}
                            className="px-3.5 py-1.5 rounded-full glass-pill hover:border-purple-300/60 text-xs font-medium text-purple-100 flex items-center gap-1.5 cursor-pointer transition-all"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            <span>Share</span>
                          </button>
                          <button
                            onClick={() => handlePublishSingle(video.id)}
                            disabled={video.status === 'publishing'}
                            className="px-4 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shadow-sm disabled:opacity-50"
                          >
                            {video.status === 'publishing' ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3 fill-current" />
                            )}
                            <span>
                              {video.status === 'published' ? 'Repost' : 'Auto-Post'}
                              {connectedSelectedCount > 1 ? ` (${connectedSelectedCount})` : ''}
                            </span>
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => handleQuickShare(video)}
                          className="px-4 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shadow-sm"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Copy Caption & Post</span>
                        </button>
                      )}

                      <button
                        onClick={() => handleRegenerateMetadata(video.id)}
                        title="Regenerate caption and hashtags"
                        className="p-2 rounded-full glass-pill hover:border-purple-300/50 text-purple-200 hover:text-white transition-all cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                      </button>

                      <button
                        onClick={() => handleDeleteVideo(video.id)}
                        title="Delete video"
                        className="p-2 rounded-full glass-pill hover:border-rose-500/50 text-zinc-400 hover:text-rose-400 transition-all cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {resultEntries.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-2">
                        {resultEntries.map((r: any) => {
                          const pMeta = PLATFORMS.find(p => p.id === r.platform);
                          const label = pMeta?.shortLabel || r.platform;
                          if (r.status === 'published' && r.url) {
                            return (
                              <a
                                key={r.platform}
                                href={r.url}
                                target="_blank"
                                rel="noreferrer"
                                title={r.message}
                                className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 hover:text-white text-[11px] font-mono flex items-center gap-1.5 transition-all"
                              >
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                <span>{label}</span>
                                <ArrowUpRight className="w-3 h-3" />
                              </a>
                            );
                          }
                          if (r.status === 'publishing') {
                            return (
                              <span
                                key={r.platform}
                                className="px-3 py-1 rounded-full bg-purple-500/20 border border-purple-400/35 text-purple-200 text-[11px] font-mono flex items-center gap-1.5 animate-pulse"
                              >
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>{label}</span>
                              </span>
                            );
                          }
                          return (
                            <span
                              key={r.platform}
                              title={r.message}
                              className="px-3 py-1 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[11px] font-mono flex items-center gap-1.5"
                            >
                              <XCircle className="w-3 h-3 text-rose-400" />
                              <span>{label}</span>
                            </span>
                          );
                        })}
                      </div>

                      {deliveryNotes.map((r: any) => {
                        const pMeta = PLATFORMS.find(p => p.id === r.platform);
                        return (
                          <div
                            key={`note-${r.platform}`}
                            className="p-3 bg-purple-500/10 border border-purple-400/30 rounded-2xl text-xs text-purple-100 flex items-start gap-2 backdrop-blur-md"
                          >
                            <CheckCircle2 className="w-4 h-4 shrink-0 text-purple-300 mt-0.5" />
                            <span>
                              <strong className="font-mono uppercase text-[11px] text-purple-200">
                                {pMeta?.shortLabel || r.platform}:
                              </strong>{' '}
                              {r.message}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {getVideoSrc(video) && (
                    <div className="rounded-2xl border border-purple-300/[0.16] bg-black/70 flex justify-center p-2.5 relative overflow-hidden backdrop-blur-md shadow-2xl">
                      <video
                        controls
                        className="max-h-72 w-auto rounded-xl shadow-xl"
                        src={getVideoSrc(video)}
                      />
                    </div>
                  )}

                  {video.tiktok_hashtags && (
                    <div className="p-4 bg-white/[0.04] border border-purple-300/[0.16] rounded-2xl space-y-2.5 text-xs backdrop-blur-md">
                      <div className="flex items-center justify-between text-zinc-300">
                        <span className="font-mono text-[10px] uppercase text-purple-200 font-semibold flex items-center gap-1.5">
                          <Hash className="w-3.5 h-3.5 text-purple-400" />
                          <span>Caption & Hashtags</span>
                        </span>
                        <button
                          onClick={() => {
                            const full = `${video.title}\n\n${video.tiktok_hashtags}`;
                            copyToClipboard(full, `cap-${video.id}`);
                          }}
                          className="text-xs hover:text-white flex items-center gap-1.5 cursor-pointer font-mono text-purple-200/80 transition-colors"
                        >
                          {copiedKey === `cap-${video.id}` ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span className="text-emerald-400 font-semibold">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-zinc-200 text-xs font-mono select-all bg-black/65 p-3.5 rounded-xl border border-purple-400/[0.15] leading-relaxed">
                        <span className="text-white font-semibold">{video.title}</span>
                        <br />
                        <br />
                        <span className="text-purple-300/90">{video.tiktok_hashtags}</span>
                      </p>
                    </div>
                  )}

                  {video.tiktok_commentary && (
                    <div className="p-4 bg-white/[0.04] border border-purple-300/[0.16] rounded-2xl space-y-2 text-xs backdrop-blur-md">
                      <div className="flex items-center justify-between text-zinc-300">
                        <span className="font-mono text-[10px] uppercase text-purple-200 font-semibold flex items-center gap-1.5">
                          <MessageSquareQuote className="w-3.5 h-3.5 text-purple-400" />
                          <span>Pinned Comment</span>
                        </span>
                        <button
                          onClick={() =>
                            copyToClipboard(video.tiktok_commentary, `comm-${video.id}`)
                          }
                          className="text-xs hover:text-white flex items-center gap-1.5 cursor-pointer font-mono text-purple-200/80 transition-colors"
                        >
                          {copiedKey === `comm-${video.id}` ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span className="text-emerald-400 font-semibold">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-zinc-200 text-xs leading-relaxed font-mono select-all bg-black/65 p-3.5 rounded-xl border border-purple-400/[0.15]">
                        {video.tiktok_commentary}
                      </p>
                    </div>
                  )}

                  {video.error_message && (
                    <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-xs text-rose-300 flex items-center gap-2.5 backdrop-blur-md">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                      <span>{video.error_message}</span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>

      <footer className="relative z-10 max-w-4xl mx-auto px-6 pb-8 pt-2 flex items-center justify-center gap-5 text-[11px] font-mono text-zinc-500">
        <a href="/terms.html" className="hover:text-purple-200 transition-colors">
          Terms of Service
        </a>
        <span aria-hidden="true">·</span>
        <a href="/privacy.html" className="hover:text-purple-200 transition-colors">
          Privacy Policy
        </a>
      </footer>

      {/* Clean, Private, Per-User Accounts Modal */}
      {showChannelsModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-2xl flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setShowChannelsModal(false)}
        >
          <div
            className="glass-modal rounded-3xl max-w-lg w-full max-h-[85vh] flex flex-col shadow-2xl relative overflow-hidden animate-in zoom-in-95 duration-200"
            onClick={e => e.stopPropagation()}
          >
            <div className="absolute top-0 left-8 right-8 h-[1.5px] bg-gradient-to-r from-transparent via-purple-300/70 to-transparent pointer-events-none" />

            <div className="flex items-center justify-between border-b border-white/[0.12] px-6 py-4 shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-purple-400 shadow-[0_0_8px_rgba(192,132,252,1)]" />
                <h3 className="text-sm font-semibold tracking-wider text-white font-mono uppercase">
                  Your Accounts
                </h3>
              </div>
              <button
                onClick={() => setShowChannelsModal(false)}
                className="w-7 h-7 rounded-full glass-pill flex items-center justify-center text-zinc-300 hover:text-white text-xs font-mono cursor-pointer transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-2.5 overflow-y-auto">
              <p className="text-[11px] text-zinc-400 pb-1">
                Private to your browser session. Only you can access your connected accounts.
              </p>

              {PLATFORMS.map(meta => {
                const info = getPlatformInfo(meta.id);
                const directReady = isDirectLoginReady(meta);

                return (
                  <div
                    key={meta.id}
                    className="rounded-2xl bg-white/[0.04] border border-white/[0.11] px-4 py-3 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            info.connected
                              ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]'
                              : directReady
                              ? 'bg-purple-400/75'
                              : 'bg-zinc-600'
                          }`}
                        />
                        <div className="min-w-0">
                          <span className="text-xs font-semibold text-white block truncate">
                            {meta.label}
                          </span>
                          {info.connected && (
                            <span className="text-[11px] font-mono text-emerald-300/90 block truncate">
                              {info.account_name}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {info.connected ? (
                          <button
                            onClick={() => handleDisconnect(meta.id)}
                            className="px-3 py-1 rounded-full glass-pill text-[11px] font-mono text-zinc-300 hover:text-rose-300 cursor-pointer"
                          >
                            Disconnect
                          </button>
                        ) : directReady ? (
                          <button
                            onClick={() => handleConnectPlatform(meta)}
                            className="px-4 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold cursor-pointer flex items-center gap-1.5"
                          >
                            {meta.id === 'youtube' && <GoogleIcon className="w-3.5 h-3.5" />}
                            <span>
                              {meta.id === 'youtube' ? 'Sign in with Google' : 'Sign in'}
                            </span>
                          </button>
                        ) : (
                          <a
                            href={meta.quickUploadUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="px-3 py-1 rounded-full glass-pill text-[11px] font-mono text-purple-200 hover:text-white flex items-center gap-1"
                          >
                            <span>Quick Share</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    {meta.id === 'bluesky' && showBlueskyForm && !info.connected && (
                      <form
                        onSubmit={handleConnectBluesky}
                        className="pt-2 border-t border-white/10 space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            placeholder="you.bsky.social"
                            value={bskyHandle}
                            onChange={e => setBskyHandle(e.target.value)}
                            className="bg-black/50 border border-purple-300/20 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-purple-400"
                          />
                          <input
                            type="password"
                            placeholder="App Password"
                            value={bskyPassword}
                            onChange={e => setBskyPassword(e.target.value)}
                            className="bg-black/50 border border-purple-300/20 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-purple-400"
                          />
                        </div>
                        <div className="flex items-center justify-between">
                          <a
                            href="https://bsky.app/settings/app-passwords"
                            target="_blank"
                            rel="noreferrer"
                            className="text-[11px] text-purple-300 hover:text-white flex items-center gap-1"
                          >
                            <span>Get Bluesky App Password</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                          <button
                            type="submit"
                            disabled={bskyConnecting}
                            className="px-4 py-1.5 rounded-full liquid-btn-purple text-xs font-semibold cursor-pointer"
                          >
                            {bskyConnecting ? 'Signing in...' : 'Sign in'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
