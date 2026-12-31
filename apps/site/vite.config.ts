import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import guide from '../../docs/guide/manifest.json';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const docsAssetsDir = path.resolve(repoRoot, 'docs/assets');
const desktopIconPath = path.resolve(repoRoot, 'apps/desktop/icon.svg');

function normalizeBase(raw: string | undefined): string {
  const value = raw && raw.trim().length > 0 ? raw.trim() : '/Muho/';
  const withLeading = value.startsWith('/') ? value : `/${value}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

const SITE_BASE = normalizeBase(process.env.VITE_SITE_BASE);

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.svg':
      return 'image/svg+xml; charset=utf-8';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function resolveSharedAsset(assetName: string): string | null {
  const safeName = path.basename(assetName);
  if (!safeName || safeName !== assetName || safeName.includes('..')) {
    return null;
  }
  if (safeName === 'icon.svg' && fs.existsSync(desktopIconPath)) {
    return desktopIconPath;
  }
  const candidate = path.join(docsAssetsDir, safeName);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }
  return null;
}

function muhoSiteAssetsPlugin(): Plugin {
  let outDir = path.resolve(__dirname, 'dist');

  return {
    name: 'muho-site-assets',
    configResolved(resolved) {
      outDir = path.resolve(resolved.root, resolved.build.outDir);
    },
    configureServer(server) {
      const prefixes = [
        `${SITE_BASE}assets/`,
        '/assets/',
      ];

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const pathname = rawUrl.split('?')[0] ?? '';
        let matchedName: string | null = null;
        for (const prefix of prefixes) {
          if (pathname.startsWith(prefix)) {
            matchedName = decodeURIComponent(pathname.slice(prefix.length));
            break;
          }
        }
        if (!matchedName) {
          next();
          return;
        }
        const resolvedPath = resolveSharedAsset(matchedName);
        if (!resolvedPath) {
          next();
          return;
        }
        res.setHeader('Content-Type', contentTypeFor(resolvedPath));
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(resolvedPath).pipe(res);
      });
    },
    closeBundle() {
      const targetAssetsDir = path.join(outDir, 'assets');
      fs.mkdirSync(targetAssetsDir, { recursive: true });

      if (fs.existsSync(docsAssetsDir)) {
        for (const entry of fs.readdirSync(docsAssetsDir)) {
          const src = path.join(docsAssetsDir, entry);
          if (fs.statSync(src).isFile()) {
            fs.copyFileSync(src, path.join(targetAssetsDir, entry));
          }
        }
      }

      if (fs.existsSync(desktopIconPath)) {
        fs.copyFileSync(desktopIconPath, path.join(targetAssetsDir, 'icon.svg'));
      }

      const indexHtml = path.join(outDir, 'index.html');
      const fallbackHtml = path.join(outDir, '404.html');
      if (fs.existsSync(indexHtml)) {
        fs.copyFileSync(indexHtml, fallbackHtml);
        // GitHub Pages serves deep links directly before the client router runs.
        const routes = ['docs', 'changelog'];
        for (const section of guide.sections) {
          for (const { slug } of section.pages) {
            if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid guide slug: ' + slug);
            routes.push('docs/' + slug);
          }
        }
        for (const route of routes) {
          const dir = path.join(outDir, route);
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(indexHtml, path.join(dir, 'index.html'));
        }
      }
    },
  };
}

export default defineConfig({
  base: SITE_BASE,
  plugins: [react(), tailwindcss(), muhoSiteAssetsPlugin()],
  server: {
    port: 4174,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          markdown: ['react-markdown', 'remark-gfm'],
          highlight: ['highlight.js'],
          icons: ['lucide-react'],
        },
      },
    },
  },
});
