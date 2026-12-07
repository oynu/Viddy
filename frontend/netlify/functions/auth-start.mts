import type { Config, Context } from '@netlify/functions';
import { buildOAuthAuthorizeUrl, type OAuthProvider } from './_lib/oauth';
import { getOrigin, getOrCreateSession } from './_lib/session';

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

  if (!VALID_PROVIDERS.has(provider)) {
    return Response.redirect(`${origin}/?auth_error=${encodeURIComponent('Unsupported provider')}`, 302);
  }

  try {
    const { userId } = getOrCreateSession(req, context);
    const authorizeUrl = await buildOAuthAuthorizeUrl(provider, origin, userId);
    return Response.redirect(authorizeUrl, 302);
  } catch (err: any) {
    const msg = err?.message || `Failed to start ${provider} sign-in`;
    return Response.redirect(
      `${origin}/?auth_error=${encodeURIComponent(msg)}&setup=${encodeURIComponent(provider)}`,
      302
    );
  }
};

export const config: Config = {
  path: '/api/auth/:provider/start',
  method: 'GET'
};
