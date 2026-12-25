import app from 'vinext/server/app-router-entry';
import { pollConnectedAccounts } from './lib/background-sync';
import { demoOnlyApiAllowed, isDemoOnlyDeployment } from './lib/demo-mode';
import { getRuntimeValue } from './lib/runtime-env';
import { trustedTailnetLogin } from './lib/background-policy';

function applyDemoHeaders(response: Response) {
  const demoResponse = new Response(response.body, response);
  demoResponse.headers.set('X-Content-Type-Options', 'nosniff');
  demoResponse.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  demoResponse.headers.set('X-Frame-Options', 'DENY');
  return demoResponse;
}

const worker = {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    const tailnet = getRuntimeValue('STIMGRAPH_TAILNET') === 'true';
    const demoOnly = isDemoOnlyDeployment(getRuntimeValue);
    const url = new URL(request.url);
    if (demoOnly) {
      if (url.pathname.startsWith('/api/') && !demoOnlyApiAllowed(url.pathname)) {
        return applyDemoHeaders(Response.json(
          { error: 'Demo-only showcase. Self-host Stimgraph privately to connect X or store data.' },
          { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
        ));
      }
      if (url.pathname.startsWith('/s/')) {
        return applyDemoHeaders(new Response(
          'Shared map links are disabled on the stateless demo showcase. Export or import a .stimgraph file instead.',
          { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
        ));
      }
    }
    if (tailnet) {
      const trusted = trustedTailnetLogin(request.headers, getRuntimeValue('STIMGRAPH_TAILNET_LOGIN'));
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        && !request.headers.has('tailscale-user-login') && !request.headers.has('x-forwarded-for');
      if (!trusted && !local) return new Response('Forbidden', { status: 403 });
      const origin = getRuntimeValue('STIMGRAPH_PUBLIC_ORIGIN');
      if (origin) {
        const canonical = new URL(origin);
        url.protocol = canonical.protocol;
        url.host = canonical.host;
        request = new Request(url, request);
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        const originHeader = request.headers.get('origin');
        if (originHeader && originHeader !== origin && originHeader !== 'http://127.0.0.1:3001') {
          return new Response('Forbidden', { status: 403 });
        }
      }
    }
    let assetResponse: Response | undefined;
    const assets = (env as { ASSETS?: Fetcher }).ASSETS;
    if (typeof assets?.fetch === 'function' && (request.method === 'GET' || request.method === 'HEAD') && url.pathname.startsWith('/_next/static/')) {
      assetResponse = await assets.fetch(request);
      if (assetResponse.status === 404) assetResponse = undefined;
    }
    const response = assetResponse ?? await app.fetch(request, env, ctx);
    if (tailnet) {
      const privateResponse = new Response(response.body, response);
      privateResponse.headers.set('Cache-Control', 'private, no-store');
      privateResponse.headers.set('X-Content-Type-Options', 'nosniff');
      privateResponse.headers.set('Referrer-Policy', 'same-origin');
      privateResponse.headers.set('X-Frame-Options', 'DENY');
      return privateResponse;
    }
    if (demoOnly) return applyDemoHeaders(response);
    return response;
  },
  async scheduled() {
    if (isDemoOnlyDeployment(getRuntimeValue)) return;
    await pollConnectedAccounts();
  },
};

export default worker;
