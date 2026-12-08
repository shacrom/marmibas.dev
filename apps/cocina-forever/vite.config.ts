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
        const match = /^\/api\/([a-z]+)$/.exec(url.pathname);
        if (!match) return next();
        try {
          const mod = (await server.ssrLoadModule(`/api/${match[1]}.ts`)) as {
            GET?: (r: Request) => Promise<Response>;
          };
          if (!mod.GET) return next();
          const response = await mod.GET(new Request(url, { headers: req.headers as HeadersInit }));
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
