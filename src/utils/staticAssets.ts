// ══════════════════════════════════════════════════════════════════════
// Static Asset Middleware Helper
// Serves readable public/{js,css,vendor} in development, and strictly
// serves Webpack minified & obfuscated public/obfuscated/{js,css,vendor,sw.js}
// in production/deployment without ever falling through to raw sources.
// ══════════════════════════════════════════════════════════════════════

import express from 'express';
import path from 'path';
import fs from 'fs';

export interface StaticAssetOptions {
  publicDir?: string;
  nodeEnv?: string;
  useObfuscatedOverride?: string;
}

export function shouldUseObfuscatedAssets(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  overrideFlag: string | undefined = process.env.USE_OBFUSCATED_ASSETS
): boolean {
  if (overrideFlag === 'false') return false;
  return nodeEnv === 'production' || overrideFlag === 'true';
}

export function getAssetVersion(publicDir: string, useObfuscated: boolean): string {
  if (useObfuscated) {
    const versionFile = path.join(publicDir, 'obfuscated', 'build-version.txt');
    if (fs.existsSync(versionFile)) {
      const raw = fs.readFileSync(versionFile, 'utf8').trim();
      if (raw) return raw;
    }
  }
  return `dev-${Math.floor(Date.now() / 1000)}`;
}

export function resolveStaticAssetDirs(
  publicDir: string,
  useObfuscated: boolean
): {
  publicDir: string;
  obfuscatedDir: string;
  jsDir: string;
  cssDir: string;
  vendorDir: string;
  swPath: string;
  useObfuscated: boolean;
} {
  const obfuscatedDir = path.join(publicDir, 'obfuscated');
  const obfuscatedJsDir = path.join(obfuscatedDir, 'js');
  const obfuscatedCssDir = path.join(obfuscatedDir, 'css');
  const obfuscatedVendorDir = path.join(obfuscatedDir, 'vendor');
  const obfuscatedSwPath = path.join(obfuscatedDir, 'sw.js');

  if (useObfuscated) {
    return {
      publicDir,
      obfuscatedDir,
      jsDir: obfuscatedJsDir,
      cssDir: obfuscatedCssDir,
      vendorDir: obfuscatedVendorDir,
      swPath: fs.existsSync(obfuscatedSwPath) ? obfuscatedSwPath : path.join(publicDir, 'sw.js'),
      useObfuscated: true,
    };
  }

  return {
    publicDir,
    obfuscatedDir,
    jsDir: path.join(publicDir, 'js'),
    cssDir: path.join(publicDir, 'css'),
    vendorDir: path.join(publicDir, 'vendor'),
    swPath: path.join(publicDir, 'sw.js'),
    useObfuscated: false,
  };
}

export function registerStaticAssetMiddleware(
  app: express.Application,
  options: StaticAssetOptions = {}
): {
  useObfuscated: boolean;
  jsDir: string;
  cssDir: string;
  vendorDir: string;
  swPath: string;
  assetVersion: string;
} {
  const publicDir = options.publicDir || path.join(__dirname, '..', '..', 'public');
  const useObfuscated = shouldUseObfuscatedAssets(options.nodeEnv, options.useObfuscatedOverride);
  const resolved = resolveStaticAssetDirs(publicDir, useObfuscated);
  const assetVersion = getAssetVersion(publicDir, useObfuscated);

  // Expose build version to templates for automatic cache-busting across CDN, browser, and SW
  app.use((_req, res, next) => {
    res.locals.assetVersion = assetVersion;
    next();
  });

  // PWA Service Worker (no-cache so browsers pick up updates immediately)
  app.get('/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(resolved.swPath);
  });

  // PWA Manifest
  app.get('/manifest.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Type', 'application/manifest+json');
    res.sendFile(path.join(publicDir, 'manifest.json'));
  });

  if (resolved.useObfuscated) {
    // Revalidate obfuscated bundles via ETag/Last-Modified so CDN/browsers never serve stale pre-obfuscation files.
    const staticOpts = {
      etag: true,
      lastModified: true,
      maxAge: 0,
      setHeaders: (res: express.Response) => {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      },
    };

    // In production/deployment: serve ONLY Webpack-obfuscated JS, vendor JS/CSS, and minified CSS.
    // Terminate /js, /css, and /vendor with 404 on miss so requests NEVER fall through to readable source files.
    app.use('/js', express.static(resolved.jsDir, staticOpts));
    app.use('/js', (_req, res) => {
      res.status(404).end();
    });

    app.use('/css', express.static(resolved.cssDir, staticOpts));
    app.use('/css', (_req, res) => {
      res.status(404).end();
    });

    app.use('/vendor', express.static(resolved.vendorDir, staticOpts));
    app.use('/vendor', (_req, res) => {
      res.status(404).end();
    });
  }

  // Remaining static assets (icons, favicon, uploads, robots, sitemap, and dev /js, /css, /vendor)
  app.use(express.static(publicDir, { maxAge: '1d' }));

  return {
    useObfuscated: resolved.useObfuscated,
    jsDir: resolved.jsDir,
    cssDir: resolved.cssDir,
    vendorDir: resolved.vendorDir,
    swPath: resolved.swPath,
    assetVersion,
  };
}
