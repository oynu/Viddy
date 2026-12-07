import type { Config, Context } from '@netlify/functions';
import { exchangeOAuthCode, type OAuthProvider } from './_lib/oauth';
import { getOrigin, setSessionCookie } from './_lib/session';
import {
  consumeOAuthState,
  getUserAccountState,
  mergeAnonymousWorkspace,
  saveUserAccountState
} from './_lib/storage';

const VALID_PROVIDERS = new Set<OAuthProvider>([
  'google',
  'tiktok',
  'meta',
  'x',
  'linkedin'
]);

export default async (req: Request, context: Context) => {
  const provider = context.params.provider as OAuthProvider;
  const origin = getOrigin(req);
  const url = new URL(req.url);

  if (!VALID_PROVIDERS.has(provider)) {
    return Response.redirect(`${origin}/?auth_error=${encodeURIComponent('Unknown OAuth provider')}`, 302);
  }

  const oauthError = url.searchParams.get('error') || url.searchParams.get('error_description');
  if (oauthError) {
    return Response.redirect(
      `${origin}/?auth_error=${encodeURIComponent(`${provider} sign-in cancelled: ${oauthError}`)}`,
      302
    );
  }

  const code = url.searchParams.get('code');
  const stateToken = url.searchParams.get('state');
  if (!code || !stateToken) {
    return Response.redirect(
      `${origin}/?auth_error=${encodeURIComponent('Missing OAuth code or state parameter')}`,
      302
    );
  }

  const storedState = await consumeOAuthState(stateToken);
  if (!storedState || storedState.provider !== provider) {
    return Response.redirect(
      `${origin}/?auth_error=${encodeURIComponent('OAuth session expired or invalid. Please try again.')}`,
      302
    );
  }

  try {
    const exchanged = await exchangeOAuthCode(
      provider,
      code,
      origin,
      storedState.codeVerifier
    );

    // Upgrade anonymous session to persistent Google user ID on Sign in with Google
    let targetUserId = storedState.userId;
    if (exchanged.canonicalUserId && exchanged.canonicalUserId !== storedState.userId) {
      await mergeAnonymousWorkspace(storedState.userId, exchanged.canonicalUserId);
      targetUserId = exchanged.canonicalUserId;
    }

    const accountState = await getUserAccountState(targetUserId);
    if (exchanged.profile) {
      accountState.profile = exchanged.profile;
    }
    for (const cred of exchanged.credentials) {
      accountState.platforms[cred.platform] = cred;
    }
    await saveUserAccountState(targetUserId, accountState);

    // Set/refresh signed HttpOnly session cookie
    setSessionCookie(req, context, targetUserId);

    const connectedList = exchanged.credentials.map(c => c.platform).join(',');
    return Response.redirect(
      `${origin}/?connected=${encodeURIComponent(connectedList)}`,
      302
    );
  } catch (err: any) {
    const msg = err?.message || `Failed to finish ${provider} connection`;
    return Response.redirect(
      `${origin}/?auth_error=${encodeURIComponent(msg)}`,
      302
    );
  }
};

export const config: Config = {
  path: '/api/auth/:provider/callback',
  method: 'GET'
};
