import { onRequest } from './functions/api/[[route]]';
import { CloudflareEnv, PagesEventContext } from './functions/_lib/types';

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

function workerJsonError(message: string, status = 500): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default {
  async fetch(request: Request, env: CloudflareEnv, ctx?: WorkerExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const routeSegments = pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
      const pagesContext: PagesEventContext<CloudflareEnv> = {
        request,
        env,
        params: { route: routeSegments },
        waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
      };
      try {
        return await onRequest(pagesContext);
      } catch (err) {
        return workerJsonError(
          err instanceof Error ? err.message : 'Unexpected API worker error.',
          500
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return workerJsonError('Static ASSETS binding is not configured on this Worker.', 503);
  },
};
