import { defineConfig, type Plugin } from 'vite';

/**
 * Serves the api/*.ts handlers during `vite dev`, so the page can be tried locally against
 * the live Umbral API. In production Vercel runs them as functions.
 */
function devApi(): Plugin {
  return {
    name: 'cocina-dev-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const match = /^\/api\/([a-z]+(?:\/[a-z]+)?)$/.exec(url.pathname);
        if (!match) return next();
        try {
          const mod = (await server.ssrLoadModule(`/api/${match[1]}.ts`)) as Record<string, (r: Request) => Promise<Response>>;
          const handler = mod[req.method ?? 'GET'];
          if (!handler) return next();
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const body = chunks.length ? Buffer.concat(chunks) : undefined;
          const response = await handler(
            new Request(url, { method: req.method, headers: req.headers as HeadersInit, body })
          );
          res.statusCode = response.status;
          response.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [devApi()],
  build: { target: 'es2022' },
});
