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
  KeyRound,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ChevronDown,
  ChevronUp,
  Globe,
  ShieldCheck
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
  consoleUrl?: string;
  envVars?: string[];
  setupHint?: string;
}

const PLATFORMS: PlatformMeta[] = [
  {
    id: 'youtube',
    label: 'YouTube Shorts',
    shortLabel: 'YouTube',
    oauthProvider: 'google',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
    envVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    setupHint: 'Enable YouTube Data API v3 in Google Cloud, create an OAuth Web Client, and paste the Redirect URI below.'
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TikTok',
    oauthProvider: 'tiktok',
    consoleUrl: 'https://developers.tiktok.com/apps',
    envVars: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    setupHint: 'Add Login Kit + Content Posting API in TikTok Developers and paste the Redirect URI below.'
  },
  {
    id: 'instagram',
    label: 'Instagram Reels',
    shortLabel: 'Instagram',
    oauthProvider: 'meta',
    consoleUrl: 'https://developers.facebook.com/apps',
    envVars: ['META_APP_ID', 'META_APP_SECRET'],
    setupHint: 'One Meta app connects BOTH Instagram Reels (Business/Creator) and Facebook Reels.'
  },
  {
    id: 'facebook',
    label: 'Facebook Reels',
    shortLabel: 'Facebook',
    oauthProvider: 'meta',
    consoleUrl: 'https://developers.facebook.com/apps',
    envVars: ['META_APP_ID', 'META_APP_SECRET'],
    setupHint: 'Connected automatically alongside Instagram when you click Continue with Meta.'
  },
  {
    id: 'x',
    label: 'X (Twitter)',
    shortLabel: 'X',
    oauthProvider: 'x',
    consoleUrl: 'https://developer.x.com/en/portal/dashboard',
    envVars: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
    setupHint: 'Enable OAuth 2.0 (Read & Write) in the X Developer Portal and paste the Redirect URI below.'
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LinkedIn',
    oauthProvider: 'linkedin',
    consoleUrl: 'https://www.linkedin.com/developers/apps',
    envVars: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    setupHint: 'Enable "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn" products.'
  },
  {
    id: 'bluesky',
    label: 'Bluesky',
    shortLabel: 'Bluesky'
  }
];

const CHUNK_SIZE_BYTES = 3 * 1024 * 1024; // 3 MB chunks stay safely under Netlify's 6 MB function limit

function extractVideoDuration(file: File): Promise<number> {
  return new Promise(resolve => {
    try {
      const video = document.createElement('video');
      video.preload = 'metadata';
      const url = URL.createObjectURL(file);
      video.onloadedmetadata = () => {
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(video.duration) ? video.duration : 0);
      };
      video.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(0);
      };
      video.src = url;
    } catch {
      resolve(0);
    }
  });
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
    oauth_configured: {},
    bridge: { configured: false, from_env: false },
    callbacks: {}
  });
  const [queueStatus, setQueueStatus] = useState<any>({
    is_running: false,
    queued_count: 0,
    completed_count: 0,
    failed_count: 0,
    active_item: null
  });

  const [selectedTargets, setSelectedTargets] = useState<PlatformId[]>(['youtube']);
  const [autoPublishOnDrop, setAutoPublishOnDrop] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [notification, setNotification] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Connections modal state
  const [showChannelsModal, setShowChannelsModal] = useState<boolean>(false);
  const [modalTab, setModalTab] = useState<'direct' | 'bridge'>('direct');
  const [expandedSetup, setExpandedSetup] = useState<string | null>(null);

  // Bluesky instant-connect form
  const [bskyHandle, setBskyHandle] = useState<string>('');
  const [bskyPassword, setBskyPassword] = useState<string>('');
  const [bskyConnecting, setBskyConnecting] = useState<boolean>(false);

  // Universal 1-key bridge form
  const [bridgeApiKey, setBridgeApiKey] = useState<string>('');
  const [bridgeBusy, setBridgeBusy] = useState<boolean>(false);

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

  const fetchVideos = async () => {
    try {
      const res = await fetch('/api/videos');
      if (res.ok) setVideos(await res.json());
    } catch (_) {}
  };

  const fetchChannels = async (syncBridge = false) => {
    try {
      const res = await fetch(syncBridge ? '/api/channels?sync=1' : '/api/channels');
      if (res.ok) {
        const data = await res.json();
        setChannels(data);
        // Auto-select connected platforms on first load if user hasn't picked custom ones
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

  const fetchQueueStatus = async () => {
    try {
      const res = await fetch('/api/queue/status');
      if (res.ok) setQueueStatus(await res.json());
    } catch (_) {}
  };

  // Handle OAuth / Bridge callback URL query parameters on load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const bridgeConnected = params.get('bridge_connected');
    const authError = params.get('auth_error');
    const setupProvider = params.get('setup');

    if (connected) {
      const names = connected
        .split(',')
        .map(p => p.toUpperCase())
        .join(' + ');
      showNotification(`✓ Connected ${names}!`);
    } else if (bridgeConnected) {
      showNotification(`✓ Connected ${bridgeConnected.toUpperCase()} via Universal Bridge!`);
    } else if (authError) {
      showNotification(authError);
      if (setupProvider) {
        setShowChannelsModal(true);
        setModalTab('direct');
        setExpandedSetup(setupProvider);
      }
    }

    if (connected || bridgeConnected || authError || setupProvider) {
      window.history.replaceState({}, '', '/');
    }

    fetchVideos();
    fetchChannels(Boolean(bridgeConnected));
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
          const file = files[fIdx];
          const uploadId = generateUploadId();
          const duration = await extractVideoDuration(file);
          const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

          for (let c = 0; c < totalChunks; c++) {
            const start = c * CHUNK_SIZE_BYTES;
            const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
            const slice = file.slice(start, end);

            const chunkRes = await fetch(
              `/api/videos/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${c}`,
              {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: slice
              }
            );
            if (!chunkRes.ok) {
              const errData = await chunkRes.json().catch(() => ({}));
              throw new Error(errData?.error || `Chunk upload failed (${chunkRes.status})`);
            }

            const fileFraction = (c + 1) / totalChunks;
            const overallPct = Math.round(((fIdx + fileFraction * 0.9) / totalFiles) * 100);
            setUploadProgress(Math.max(5, Math.min(95, overallPct)));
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
              duration,
              targets: selectedTargets,
              autoPublish: autoPublishOnDrop
            })
          });
          const completeData = await completeRes.json();
          if (!completeRes.ok || !completeData.success) {
            throw new Error(completeData?.error || 'Failed to finalize upload');
          }
          setUploadProgress(Math.round(((fIdx + 1) / totalFiles) * 100));
        }

        showNotification(
          autoPublishOnDrop
            ? `Uploaded ${totalFiles} video(s) & publishing to ${selectedTargets
                .map(t => t.toUpperCase())
                .join(', ')}!`
            : `Imported ${totalFiles} video(s) & crafted viral captions!`
        );
      } else {
        // Legacy local Python FastAPI fallback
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

  const handlePublishSingle = async (videoId: string | number) => {
    const missing = selectedTargets.filter(t => !getPlatformInfo(t)?.connected);
    if (missing.length === selectedTargets.length) {
      setShowChannelsModal(true);
      showNotification('Connect at least one selected platform first.');
      return;
    }

    try {
      const res = await fetch(`/api/videos/${videoId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targets: selectedTargets,
          destination: selectedTargets[0]
        })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(
          data.message ||
            `Publishing to ${selectedTargets.map(t => t.toUpperCase()).join(', ')}...`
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
    try {
      const res = await fetch('/api/queue/publish-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targets: selectedTargets,
          destination: selectedTargets[0]
        })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(
          data.message ||
            `Publishing ${data.enqueued_count} video(s) to ${selectedTargets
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

  const handleDirectOAuth = (provider: 'google' | 'tiktok' | 'meta' | 'x' | 'linkedin') => {
    const isConfigured = channels?.oauth_configured?.[provider];
    if (!isConfigured) {
      setShowChannelsModal(true);
      setModalTab('direct');
      setExpandedSetup(provider);
      showNotification(`Add ${provider.toUpperCase()} OAuth keys in Netlify (or use 1-Key Universal Connect).`);
      return;
    }
    window.location.href = `/api/auth/${provider}/start`;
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

  const handleSaveBridgeKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setBridgeBusy(true);
    try {
      const res = await fetch('/api/channels/bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: bridgeApiKey.trim() || undefined })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(
          `✓ Universal Bridge ready! Synced ${data.synced_count} connected account(s).`
        );
        setBridgeApiKey('');
        await fetchChannels();
      } else {
        showNotification(data.error || 'Invalid Bridge API key.');
      }
    } catch {
      showNotification('Failed to save Bridge API key.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleBridgeOAuth = async (platform: PlatformId) => {
    setBridgeBusy(true);
    try {
      const res = await fetch('/api/channels/bridge/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform })
      });
      const data = await res.json();
      if (data.success && data.auth_url) {
        window.location.href = data.auth_url;
      } else {
        showNotification(data.error || `Could not start ${platform} connect.`);
      }
    } catch {
      showNotification(`Could not start ${platform} connect.`);
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleBridgeSync = async () => {
    setBridgeBusy(true);
    try {
      const res = await fetch('/api/channels/bridge/sync', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showNotification(`✓ Synced ${data.synced_count} account(s) from Universal Bridge.`);
        await fetchChannels();
      } else {
        showNotification(data.error || 'Bridge sync failed.');
      }
    } catch {
      showNotification('Bridge sync failed.');
    } finally {
      setBridgeBusy(false);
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

  return (
    <div className="min-h-screen text-white selection:bg-purple-500 selection:text-white font-sans antialiased relative overflow-x-hidden pb-24">
      {/* Interactive 3D Liquid Glass & Playful Cursor Canvas */}
      <LiquidGlassCanvas />

      {/* Ambient Deep Purple & White Liquid Glow Spheres */}
      <div className="fixed -top-44 left-1/2 -translate-x-1/2 w-[960px] h-[520px] bg-gradient-to-b from-purple-500/[0.18] via-fuchsia-500/[0.06] to-transparent rounded-full blur-[130px] pointer-events-none -z-10" />
      <div className="fixed top-1/4 -left-40 w-[580px] h-[580px] bg-violet-600/[0.1] rounded-full blur-[130px] pointer-events-none -z-10" />
      <div className="fixed top-1/2 -right-40 w-[580px] h-[580px] bg-purple-500/[0.1] rounded-full blur-[130px] pointer-events-none -z-10" />

      {/* Liquid Glass Toast Notification */}
      {notification && (
        <div className="fixed top-6 right-6 z-50 glass-modal px-4 py-2.5 rounded-full text-xs font-medium flex items-center gap-2.5 shadow-2xl border border-purple-400/35 max-w-md animate-in fade-in slide-in-from-top-2 duration-200">
          <span className="w-2 h-2 shrink-0 rounded-full bg-purple-400 shadow-[0_0_10px_rgba(192,132,252,1)] animate-pulse" />
          <span className="text-white tracking-tight truncate">{notification}</span>
        </div>
      )}

      {/* Floating Liquid Glass Header Capsule */}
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

          {/* 1-Click Sign in with Google + Social Connections Hub */}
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
            ) : (
              <button
                onClick={() => handleDirectOAuth('google')}
                className="px-3.5 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
              >
                <GoogleIcon className="w-3.5 h-3.5" />
                <span>Sign in with Google</span>
              </button>
            )}

            <button
              onClick={() => setShowChannelsModal(true)}
              className="px-3.5 py-1.5 rounded-full text-xs font-mono flex items-center gap-2 transition-all cursor-pointer glass-pill text-white border-purple-400/30 hover:border-purple-300/70"
            >
              <Link2 className="w-3.5 h-3.5 text-purple-300" />
              <span>
                Accounts ({connectedPlatforms.length}/{PLATFORMS.length})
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

      {/* Main Container */}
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

            <div className="flex items-center gap-2">
              {connectedPlatforms.length > 1 && (
                <button
                  onClick={selectAllConnected}
                  className="text-[11px] font-mono text-purple-200/80 hover:text-white transition-colors cursor-pointer"
                >
                  Select All Connected
                </button>
              )}
              <button
                onClick={() => setShowChannelsModal(true)}
                className="text-[11px] font-mono text-zinc-300 hover:text-purple-200 transition-colors cursor-pointer"
              >
                + Connect More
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
          {/* Top & Bottom Specular Refracting Lines */}
          <div className="absolute top-0 left-1/6 right-1/6 h-[1.5px] bg-gradient-to-r from-transparent via-white/80 to-transparent pointer-events-none group-hover:via-purple-200 transition-all duration-300" />
          <div className="absolute bottom-0 left-1/4 right-1/4 h-[1px] bg-gradient-to-r from-transparent via-purple-400/50 to-transparent pointer-events-none" />

          {/* Ambient Internal Purple Core Glow */}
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
            {/* 3D Levitating Liquid Orb Icon */}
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

            {/* Custom Liquid Glass Toggle Switch */}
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

            {pendingVideos.length > 0 && (
              <button
                onClick={handlePublishAll}
                className="px-5 py-2 rounded-full liquid-btn-primary text-xs font-bold flex items-center gap-2 transition-all cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>
                  Post All ({pendingVideos.length}) to {selectedTargets.length} Platform
                  {selectedTargets.length === 1 ? '' : 's'}
                </span>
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

              return (
                <article
                  key={video.id}
                  className="glass-card rounded-3xl p-6 space-y-4 relative overflow-hidden group"
                >
                  <div className="absolute top-0 left-8 right-8 h-[1.5px] bg-gradient-to-r from-transparent via-purple-200/60 to-transparent pointer-events-none group-hover:via-white/90 transition-all duration-300" />

                  {/* Header: Title & Status */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-mono uppercase px-2.5 py-0.5 rounded-full bg-purple-500/15 border border-purple-400/25 text-purple-200">
                          {video.duration ? `${Number(video.duration).toFixed(1)}s` : 'Video'}
                        </span>

                        <span
                          className={`text-[10px] font-mono px-3 py-0.5 rounded-full border uppercase backdrop-blur-md ${
                            video.status === 'published'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 shadow-[0_0_12px_rgba(52,211,153,0.25)]'
                              : video.status === 'publishing'
                              ? 'bg-purple-500/25 text-purple-200 border-purple-400/45 animate-pulse shadow-[0_0_14px_rgba(168,85,247,0.35)]'
                              : video.status === 'failed'
                              ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                              : 'bg-white/[0.07] text-zinc-200 border-white/[0.16]'
                          }`}
                        >
                          {video.status === 'published'
                            ? 'Published'
                            : video.status === 'publishing'
                            ? 'Publishing...'
                            : video.status === 'failed'
                            ? 'Needs Attention'
                            : 'Ready to Post'}
                        </span>
                      </div>

                      <h3 className="text-base font-semibold text-white tracking-tight">
                        {video.title}
                      </h3>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-2 shrink-0">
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
                        <span>{video.status === 'published' ? 'Repost' : 'Post Now'}</span>
                      </button>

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

                  {/* Per-Platform Live Publishing Results */}
                  {resultEntries.length > 0 && (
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
                  )}

                  {/* Video Preview */}
                  {getVideoSrc(video) && (
                    <div className="rounded-2xl border border-purple-300/[0.16] bg-black/70 flex justify-center p-2.5 relative overflow-hidden backdrop-blur-md shadow-2xl">
                      <video
                        controls
                        className="max-h-72 w-auto rounded-xl shadow-xl"
                        src={getVideoSrc(video)}
                      />
                    </div>
                  )}

                  {/* Caption & Hashtags Box */}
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

                  {/* Pinned Discussion Comment */}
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

                  {/* Error Banner */}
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

      {/* One-Click Social Accounts Hub Modal */}
      {showChannelsModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-2xl flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setShowChannelsModal(false)}
        >
          <div
            className="glass-modal rounded-3xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-2xl relative overflow-hidden animate-in zoom-in-95 duration-200"
            onClick={e => e.stopPropagation()}
          >
            <div className="absolute top-0 left-8 right-8 h-[1.5px] bg-gradient-to-r from-transparent via-purple-300/70 to-transparent pointer-events-none" />

            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-white/[0.12] px-6 py-4 shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-purple-400 shadow-[0_0_8px_rgba(192,132,252,1)]" />
                <h3 className="text-sm font-semibold tracking-wider text-white font-mono uppercase">
                  Connect Social Accounts
                </h3>
              </div>
              <button
                onClick={() => setShowChannelsModal(false)}
                className="w-7 h-7 rounded-full glass-pill flex items-center justify-center text-zinc-300 hover:text-white text-xs font-mono cursor-pointer transition-colors"
              >
                ✕
              </button>
            </div>

            {/* Mode Switcher Tabs */}
            <div className="px-6 pt-4 shrink-0">
              <div className="p-1 rounded-full glass-panel grid grid-cols-2 gap-1">
                <button
                  onClick={() => setModalTab('direct')}
                  className={`py-2 px-3 rounded-full text-xs font-mono flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    modalTab === 'direct'
                      ? 'glass-pill-active font-semibold'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>1-Click Direct Sign-In</span>
                </button>
                <button
                  onClick={() => setModalTab('bridge')}
                  className={`py-2 px-3 rounded-full text-xs font-mono flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    modalTab === 'bridge'
                      ? 'glass-pill-active font-semibold'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>1-Key All Platforms (Zero Dev Apps)</span>
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="p-6 space-y-3 overflow-y-auto">
              {modalTab === 'direct' ? (
                <>
                  {/* 1. Google / YouTube Shorts */}
                  {(() => {
                    const yt = getPlatformInfo('youtube');
                    const configured = Boolean(channels?.oauth_configured?.google);
                    const isOpen = expandedSetup === 'google';
                    return (
                      <div className="p-4 rounded-2xl bg-white/[0.04] border border-purple-300/[0.18] space-y-3">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-3">
                            <div className="w-9 h-9 rounded-xl bg-white flex items-center justify-center shadow-md">
                              <GoogleIcon className="w-4 h-4" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-white">
                                  YouTube Shorts (Sign in with Google)
                                </span>
                                {yt.connected && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                                    Connected
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-zinc-300/80 block">
                                {yt.connected
                                  ? yt.account_name || 'YouTube Channel active'
                                  : '1-click Google login connects your account & YouTube Shorts automatically.'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {yt.connected ? (
                              <button
                                onClick={() => handleDisconnect('youtube')}
                                className="px-3 py-1.5 rounded-full glass-pill text-[11px] font-mono text-zinc-300 hover:text-rose-300 cursor-pointer"
                              >
                                Disconnect
                              </button>
                            ) : configured ? (
                              <button
                                onClick={() => handleDirectOAuth('google')}
                                className="px-4 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold flex items-center gap-2 cursor-pointer"
                              >
                                <GoogleIcon className="w-3.5 h-3.5" />
                                <span>Sign in with Google</span>
                              </button>
                            ) : (
                              <button
                                onClick={() =>
                                  setExpandedSetup(isOpen ? null : 'google')
                                }
                                className="px-3.5 py-1.5 rounded-full glass-pill text-[11px] font-mono text-purple-200 flex items-center gap-1.5 cursor-pointer"
                              >
                                <span>1-Time Setup</span>
                                {isOpen ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {isOpen && (
                          <div className="p-3.5 rounded-xl bg-black/55 border border-purple-400/20 space-y-2.5 text-[11px]">
                            <p className="text-zinc-300 leading-relaxed">
                              {PLATFORMS[0].setupHint}
                            </p>
                            <div className="flex items-center justify-between gap-2 bg-white/[0.04] px-3 py-2 rounded-lg border border-white/10 font-mono text-[10px]">
                              <span className="truncate text-purple-200">
                                {channels?.callbacks?.google || `${window.location.origin}/api/auth/google/callback`}
                              </span>
                              <button
                                onClick={() =>
                                  copyToClipboard(
                                    channels?.callbacks?.google ||
                                      `${window.location.origin}/api/auth/google/callback`,
                                    'cb-google'
                                  )
                                }
                                className="text-white hover:text-purple-200 shrink-0 cursor-pointer flex items-center gap-1"
                              >
                                {copiedKey === 'cb-google' ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>Copy URI</span>
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                              <span className="font-mono text-[10px] text-zinc-400">
                                Netlify env vars: <code className="text-purple-200">GOOGLE_CLIENT_ID</code>,{' '}
                                <code className="text-purple-200">GOOGLE_CLIENT_SECRET</code>
                              </span>
                              <a
                                href={PLATFORMS[0].consoleUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-purple-300 hover:text-white font-mono flex items-center gap-1"
                              >
                                <span>Google Cloud Console</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* 2. Bluesky — Instant Zero-Dev-App Connect! */}
                  {(() => {
                    const bsky = getPlatformInfo('bluesky');
                    return (
                      <div className="p-4 rounded-2xl bg-white/[0.04] border border-purple-300/[0.18] space-y-3">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">Bluesky</span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-purple-500/20 text-purple-200 border border-purple-400/30">
                                Zero Setup
                              </span>
                              {bsky.connected && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                                  Connected
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-zinc-300/80 block">
                              {bsky.connected
                                ? bsky.account_name
                                : 'Works immediately with your Bluesky handle + App Password (no developer app).'}
                            </span>
                          </div>

                          {bsky.connected && (
                            <button
                              onClick={() => handleDisconnect('bluesky')}
                              className="px-3 py-1.5 rounded-full glass-pill text-[11px] font-mono text-zinc-300 hover:text-rose-300 cursor-pointer"
                            >
                              Disconnect
                            </button>
                          )}
                        </div>

                        {!bsky.connected && (
                          <form onSubmit={handleConnectBluesky} className="space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                placeholder="handle.bsky.social"
                                value={bskyHandle}
                                onChange={e => setBskyHandle(e.target.value)}
                                className="bg-black/50 border border-purple-300/20 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-purple-400/80"
                              />
                              <input
                                type="password"
                                placeholder="App Password (xxxx-xxxx-xxxx-xxxx)"
                                value={bskyPassword}
                                onChange={e => setBskyPassword(e.target.value)}
                                className="bg-black/50 border border-purple-300/20 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-purple-400/80"
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <a
                                href="https://bsky.app/settings/app-passwords"
                                target="_blank"
                                rel="noreferrer"
                                className="text-[11px] text-purple-300 hover:text-white font-mono flex items-center gap-1"
                              >
                                <span>Create Bluesky App Password</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                              <button
                                type="submit"
                                disabled={bskyConnecting}
                                className="px-4 py-1.5 rounded-full liquid-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                              >
                                {bskyConnecting && <Loader2 className="w-3 h-3 animate-spin" />}
                                <span>Connect Bluesky</span>
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    );
                  })()}

                  {/* 3. TikTok, Meta (IG + FB), X, LinkedIn */}
                  {(
                    [
                      {
                        key: 'tiktok' as const,
                        title: 'TikTok',
                        subtitle: '1-click TikTok Login Kit + direct/draft video posting.',
                        linkedIds: ['tiktok'] as PlatformId[],
                        meta: PLATFORMS.find(p => p.id === 'tiktok')!
                      },
                      {
                        key: 'meta' as const,
                        title: 'Instagram Reels & Facebook Reels (Meta)',
                        subtitle: '1-click Meta sign-in connects BOTH Instagram Reels and Facebook Page Reels.',
                        linkedIds: ['instagram', 'facebook'] as PlatformId[],
                        meta: PLATFORMS.find(p => p.id === 'instagram')!
                      },
                      {
                        key: 'x' as const,
                        title: 'X (Twitter)',
                        subtitle: '1-click X OAuth 2.0 video tweet publishing.',
                        linkedIds: ['x'] as PlatformId[],
                        meta: PLATFORMS.find(p => p.id === 'x')!
                      },
                      {
                        key: 'linkedin' as const,
                        title: 'LinkedIn',
                        subtitle: '1-click LinkedIn native video feed publishing.',
                        linkedIds: ['linkedin'] as PlatformId[],
                        meta: PLATFORMS.find(p => p.id === 'linkedin')!
                      }
                    ] as const
                  ).map(group => {
                    const configured = Boolean(channels?.oauth_configured?.[group.key]);
                    const isOpen = expandedSetup === group.key;
                    const connectedInGroup = group.linkedIds
                      .map(id => ({ id, info: getPlatformInfo(id) }))
                      .filter(x => x.info?.connected);

                    return (
                      <div
                        key={group.key}
                        className="p-4 rounded-2xl bg-white/[0.04] border border-purple-300/[0.16] space-y-3"
                      >
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-white">
                                {group.title}
                              </span>
                              {connectedInGroup.map(c => (
                                <span
                                  key={c.id}
                                  className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-400/30"
                                >
                                  {c.id}: {c.info.account_name}
                                </span>
                              ))}
                            </div>
                            <span className="text-[11px] text-zinc-300/80 block mt-0.5">
                              {group.subtitle}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            {connectedInGroup.length > 0 && (
                              <button
                                onClick={() =>
                                  group.linkedIds.forEach(id => handleDisconnect(id))
                                }
                                className="px-3 py-1.5 rounded-full glass-pill text-[11px] font-mono text-zinc-300 hover:text-rose-300 cursor-pointer"
                              >
                                Disconnect
                              </button>
                            )}
                            {configured ? (
                              <button
                                onClick={() => handleDirectOAuth(group.key)}
                                className="px-3.5 py-1.5 rounded-full liquid-btn-purple text-xs font-semibold cursor-pointer"
                              >
                                {connectedInGroup.length > 0 ? 'Reconnect' : 'Connect'}
                              </button>
                            ) : (
                              <button
                                onClick={() =>
                                  setExpandedSetup(isOpen ? null : group.key)
                                }
                                className="px-3.5 py-1.5 rounded-full glass-pill text-[11px] font-mono text-purple-200 flex items-center gap-1.5 cursor-pointer"
                              >
                                <span>1-Time Setup</span>
                                {isOpen ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {isOpen && (
                          <div className="p-3.5 rounded-xl bg-black/55 border border-purple-400/20 space-y-2.5 text-[11px]">
                            <p className="text-zinc-300 leading-relaxed">
                              {group.meta.setupHint}
                            </p>
                            <div className="flex items-center justify-between gap-2 bg-white/[0.04] px-3 py-2 rounded-lg border border-white/10 font-mono text-[10px]">
                              <span className="truncate text-purple-200">
                                {channels?.callbacks?.[group.key] ||
                                  `${window.location.origin}/api/auth/${group.key}/callback`}
                              </span>
                              <button
                                onClick={() =>
                                  copyToClipboard(
                                    channels?.callbacks?.[group.key] ||
                                      `${window.location.origin}/api/auth/${group.key}/callback`,
                                    `cb-${group.key}`
                                  )
                                }
                                className="text-white hover:text-purple-200 shrink-0 cursor-pointer flex items-center gap-1"
                              >
                                {copiedKey === `cb-${group.key}` ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>Copy URI</span>
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                              <span className="font-mono text-[10px] text-zinc-400">
                                Netlify env vars:{' '}
                                {group.meta.envVars?.map((v, idx) => (
                                  <React.Fragment key={v}>
                                    {idx > 0 ? ', ' : ''}
                                    <code className="text-purple-200">{v}</code>
                                  </React.Fragment>
                                ))}
                              </span>
                              <a
                                href={group.meta.consoleUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-purple-300 hover:text-white font-mono flex items-center gap-1"
                              >
                                <span>Developer Console</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              ) : (
                /* Tab 2: Universal 1-Key Connect (Zero Developer Apps Needed!) */
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-purple-500/10 border border-purple-400/30 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <KeyRound className="w-4 h-4 text-purple-300" />
                      <span>Fastest Option: 1 API Key Unlocks Every Platform</span>
                    </div>
                    <p className="text-[11px] text-zinc-300 leading-relaxed">
                      Skip registering separate developer apps at TikTok, Meta, X, and LinkedIn.
                      Paste one free API key from{' '}
                      <a
                        href="https://getlate.dev"
                        target="_blank"
                        rel="noreferrer"
                        className="text-purple-300 underline hover:text-white"
                      >
                        getlate.dev (Zernio / Late)
                      </a>{' '}
                      and click any platform below for instant 1-click OAuth.
                    </p>
                  </div>

                  <form onSubmit={handleSaveBridgeKey} className="space-y-2.5">
                    <div className="flex gap-2">
                      <input
                        type="password"
                        placeholder={
                          channels?.bridge?.configured
                            ? 'Bridge active — paste a new key to replace...'
                            : 'Paste your getlate.dev API key (or set LATE_API_KEY in Netlify)...'
                        }
                        value={bridgeApiKey}
                        onChange={e => setBridgeApiKey(e.target.value)}
                        className="flex-1 bg-black/50 border border-purple-300/25 rounded-xl px-3.5 py-2 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-purple-400/80"
                      />
                      <button
                        type="submit"
                        disabled={bridgeBusy}
                        className="px-4 py-2 rounded-full liquid-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {channels?.bridge?.configured ? 'Update' : 'Activate'}
                      </button>
                    </div>
                  </form>

                  {channels?.bridge?.configured && (
                    <div className="space-y-3 pt-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono uppercase tracking-wider text-purple-200">
                          Click Any Platform to Link (1-Click OAuth)
                        </span>
                        <button
                          onClick={handleBridgeSync}
                          disabled={bridgeBusy}
                          className="text-[11px] font-mono text-purple-300 hover:text-white flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${bridgeBusy ? 'animate-spin' : ''}`}
                          />
                          <span>Sync Accounts</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {PLATFORMS.map(p => {
                          const info = getPlatformInfo(p.id);
                          return (
                            <div
                              key={p.id}
                              className="p-3 rounded-2xl bg-white/[0.04] border border-white/[0.12] flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <span className="text-xs font-semibold text-white block truncate">
                                  {p.label}
                                </span>
                                <span className="text-[10px] font-mono text-zinc-400 block truncate">
                                  {info.connected ? info.account_name : 'Not linked'}
                                </span>
                              </div>
                              <button
                                onClick={() => handleBridgeOAuth(p.id)}
                                disabled={bridgeBusy}
                                className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 ${
                                  info.connected
                                    ? 'glass-pill text-emerald-300 border-emerald-400/35'
                                    : 'liquid-btn-purple'
                                }`}
                              >
                                {info.connected ? 'Linked' : 'Connect'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
