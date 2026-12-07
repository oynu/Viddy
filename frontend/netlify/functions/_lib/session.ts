import crypto from 'node:crypto';
import type { Context } from '@netlify/functions';

const SESSION_COOKIE = 'viddy_sid';

function getSigningSecret(): string {
  const explicit = Netlify.env.get('SESSION_SECRET');
  if (explicit && explicit.length >= 16) return explicit;
  // Deterministic per-site fallback so sessions survive across cold starts
  // even before the user sets a custom SESSION_SECRET in Netlify UI.
  const siteId = Netlify.env.get('SITE_ID') || 'viddy-local-dev';
  const context = Netlify.env.get('CONTEXT') || 'dev';
  return crypto
    .createHash('sha256')
    .update(`viddy-session-key::${siteId}::${context}`)
    .digest('hex');
}

function getEncryptionKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(`viddy-aes-key::${getSigningSecret()}`)
    .digest();
}

export function hmacSign(payload: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');
}

export function hmacVerify(payload: string, signature: string): boolean {
  if (!payload || !signature) return false;
  const expected = hmacSign(payload);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function encryptString(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptString(ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function encryptJson<T>(obj: T): string {
  return encryptString(JSON.stringify(obj));
}

export function decryptJson<T>(ciphertext: string): T | null {
  try {
    return JSON.parse(decryptString(ciphertext)) as T;
  } catch {
    return null;
  }
}

export function getOrigin(req: Request): string {
  const url = new URL(req.url);
  const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;
  return `${proto}://${host}`;
}

export function isHttpsOrigin(req: Request): boolean {
  return getOrigin(req).startsWith('https://');
}

export function encodeSessionCookie(userId: string): string {
  const sig = hmacSign(userId);
  return `${userId}.${sig}`;
}

export function decodeSessionCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  const lastDot = raw.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const userId = raw.slice(0, lastDot);
  const sig = raw.slice(lastDot + 1);
  if (!hmacVerify(userId, sig)) return null;
  return userId;
}

export interface SessionInfo {
  userId: string;
  isNew: boolean;
}

export function getOrCreateSession(req: Request, context: Context): SessionInfo {
  const existing = decodeSessionCookie(context.cookies.get(SESSION_COOKIE));
  if (existing) {
    return { userId: existing, isNew: false };
  }
  const newId = `anon_${crypto.randomBytes(16).toString('hex')}`;
  setSessionCookie(req, context, newId);
  return { userId: newId, isNew: true };
}

export function setSessionCookie(req: Request, context: Context, userId: string): void {
  context.cookies.set({
    name: SESSION_COOKIE,
    value: encodeSessionCookie(userId),
    httpOnly: true,
    secure: isHttpsOrigin(req),
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30 // 30 days
  });
}

export function clearSessionCookie(context: Context): void {
  context.cookies.delete(SESSION_COOKIE);
}

/**
 * Generates a short-lived HMAC-signed URL so Meta/TikTok servers can pull a
 * video from /api/media/:videoId during publishing without making blobs public.
 */
export function buildSignedMediaUrl(
  origin: string,
  userId: string,
  videoId: string,
  ttlSeconds = 1800
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `media:${userId}:${videoId}:${exp}`;
  const sig = hmacSign(payload);
  const params = new URLSearchParams({
    uid: userId,
    exp: String(exp),
    sig
  });
  return `${origin}/api/media/${encodeURIComponent(videoId)}?${params.toString()}`;
}

export function verifySignedMediaParams(
  videoId: string,
  url: URL
): string | null {
  const uid = url.searchParams.get('uid');
  const expStr = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  if (!uid || !expStr || !sig) return null;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return null;
  const payload = `media:${uid}:${videoId}:${exp}`;
  if (!hmacVerify(payload, sig)) return null;
  return uid;
}

export function signInternalJob(bodyText: string): string {
  return hmacSign(`internal-job:${bodyText}`);
}

export function verifyInternalJob(bodyText: string, sig: string | null): boolean {
  if (!sig) return false;
  return hmacVerify(`internal-job:${bodyText}`, sig);
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
  return { verifier, challenge };
}
