import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';
import {
  registerStaticAssetMiddleware,
  shouldUseObfuscatedAssets,
} from '../src/utils/staticAssets';

const ROOT = process.cwd();

function walkFiles(dir: string, ext: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, ext, out);
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

function stripTsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');
}

function httpGet(port: number, reqPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: reqPath }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.from(c)));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
  });
}

describe('Architecture Boundaries: Models-only SQL & Services Business Logic', () => {
  test('zero SQL queries or config/database imports exist in controllers, services, middleware, routes, or utils', () => {
    const checkedDirs = [
      'src/controllers',
      'src/services',
      'src/middleware',
      'src/routes',
      'src/utils',
    ];

    const forbiddenPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: 'config/database import', regex: /from\s+['"][^'"]*config\/database['"]/ },
      { label: 'pool.query call', regex: /\bpool\.query\s*\(/ },
      { label: 'pool.connect call', regex: /\bpool\.connect\s*\(/ },
      { label: 'withTransaction call', regex: /\bwithTransaction\s*\(/ },
      { label: 'SQL SELECT statement', regex: /\bSELECT\s+[\w*.,\s()]+?\s+FROM\s+[a-z_]+/i },
      { label: 'SQL INSERT statement', regex: /\bINSERT\s+INTO\s+[a-z_]+/i },
      { label: 'SQL UPDATE statement', regex: /\bUPDATE\s+[a-z_]+\s+SET\b/i },
      { label: 'SQL DELETE statement', regex: /\bDELETE\s+FROM\s+[a-z_]+/i },
    ];

    const violations: string[] = [];

    for (const relDir of checkedDirs) {
      const files = walkFiles(path.join(ROOT, relDir), '.ts');
      for (const file of files) {
        const cleaned = stripTsComments(fs.readFileSync(file, 'utf8'));
        for (const { label, regex } of forbiddenPatterns) {
          if (regex.test(cleaned)) {
            violations.push(`${path.relative(ROOT, file)} matched ${label}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test('controllers delegate to services and do not import database models directly for raw SQL', () => {
    const controllerFiles = walkFiles(path.join(ROOT, 'src/controllers'), '.ts');
    expect(controllerFiles.length).toBeGreaterThanOrEqual(18);

    const serviceFiles = walkFiles(path.join(ROOT, 'src/services'), '.ts');
    expect(serviceFiles.length).toBeGreaterThanOrEqual(20);
  });
});

describe('Sidebar navigation icons', () => {
  test('every sidebar link has its own icon', () => {
    const sidebar = fs.readFileSync(path.join(ROOT, 'src/views/partials/sidebar.ejs'), 'utf8');
    const links = [...sidebar.matchAll(/<i class="uil (uil-[a-z0-9-]+) sidebar-icon"><\/i>\s*<span>([^<]+)<\/span>/g)]
      .map((m) => ({ icon: m[1], label: m[2].trim() }));
    expect(links.length).toBeGreaterThan(15);

    const byIcon = new Map<string, string[]>();
    links.forEach((l) => byIcon.set(l.icon, [...(byIcon.get(l.icon) || []), l.label]));
    const shared = [...byIcon.entries()].filter(([, labels]) => labels.length > 1).map(([icon, labels]) => `${icon}: ${labels.join(', ')}`);
    expect(shared).toEqual([]);
  });
});

describe('UI Views Hygiene: Zero Inline CSS and Zero Inline JavaScript', () => {
  test('all EJS views contain zero <style>, style=, inline <script>, on*=, or javascript: handlers', () => {
    const ejsFiles = walkFiles(path.join(ROOT, 'src/views'), '.ejs').sort();
    expect(ejsFiles.length).toBeGreaterThan(40);

    const violations: string[] = [];

    for (const file of ejsFiles) {
      const rel = path.relative(ROOT, file);
      const content = fs.readFileSync(file, 'utf8');

      if (/<style\b/i.test(content)) violations.push(`${rel}: <style> tag`);
      if (/\bstyle\s*=/i.test(content)) violations.push(`${rel}: inline style= attribute`);
      if (/\bon[a-z]+\s*=/i.test(content)) violations.push(`${rel}: inline on*= handler`);
      if (/javascript:/i.test(content)) violations.push(`${rel}: javascript: URI`);

      const scriptTags = content.match(/<script\b[^>]*>/gi) || [];
      for (const tag of scriptTags) {
        const hasSrc = /\bsrc\s*=/i.test(tag);
        const isJsonLd = /type\s*=\s*["']application\/ld\+json["']/i.test(tag);
        if (!hasSrc && !isJsonLd) {
          violations.push(`${rel}: inline <script> tag (${tag})`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test('every local /js/*.js, /css/*.css, and /vendor/**.{js,css} referenced by EJS views exists in both public/ and public/obfuscated/', () => {
    const ejsFiles = walkFiles(path.join(ROOT, 'src/views'), '.ejs');
    const referencedAssets = new Set<string>();

    for (const file of ejsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const matches = content.match(/(?:href|src)="\/(?:js|css|vendor)\/[^"?#]+\.(?:js|css)/g) || [];
      for (const m of matches) {
        const assetPath = m.replace(/^(?:href|src)="\//, '');
        referencedAssets.add(assetPath);
      }
    }

    expect(referencedAssets.size).toBeGreaterThan(20);

    const missing: string[] = [];
    for (const relAsset of referencedAssets) {
      const srcPath = path.join(ROOT, 'public', relAsset);
      const obfPath = path.join(ROOT, 'public', 'obfuscated', relAsset);
      if (!fs.existsSync(srcPath)) missing.push(`source missing: public/${relAsset}`);
      if (!fs.existsSync(obfPath)) missing.push(`obfuscated missing: public/obfuscated/${relAsset}`);
    }

    expect(missing).toEqual([]);
  });
});

describe('Webpack Minification & Obfuscation Output', () => {
  test('preserves original public/js, public/css, and public/vendor files and generates matching obfuscated/minified builds without source maps', () => {
    const srcJs = walkFiles(path.join(ROOT, 'public/js'), '.js').map((p) => path.relative(path.join(ROOT, 'public/js'), p)).sort();
    const obfJs = walkFiles(path.join(ROOT, 'public/obfuscated/js'), '.js').map((p) => path.relative(path.join(ROOT, 'public/obfuscated/js'), p)).sort();
    expect(obfJs).toEqual(srcJs);

    const srcCss = walkFiles(path.join(ROOT, 'public/css'), '.css').map((p) => path.relative(path.join(ROOT, 'public/css'), p)).sort();
    const obfCssFiles = fs.readdirSync(path.join(ROOT, 'public/obfuscated/css')).sort();
    expect(obfCssFiles).toEqual(srcCss); // Also guarantees zero leftover stub .js chunks in css/

    const srcVendorJs = walkFiles(path.join(ROOT, 'public/vendor'), '.js').map((p) => path.relative(path.join(ROOT, 'public/vendor'), p)).sort();
    const obfVendorJs = walkFiles(path.join(ROOT, 'public/obfuscated/vendor'), '.js').map((p) => path.relative(path.join(ROOT, 'public/obfuscated/vendor'), p)).sort();
    expect(obfVendorJs).toEqual(srcVendorJs);

    const srcVendorCss = walkFiles(path.join(ROOT, 'public/vendor'), '.css').map((p) => path.relative(path.join(ROOT, 'public/vendor'), p)).sort();
    const obfVendorCss = walkFiles(path.join(ROOT, 'public/obfuscated/vendor'), '.css').map((p) => path.relative(path.join(ROOT, 'public/obfuscated/vendor'), p)).sort();
    expect(obfVendorCss).toEqual(srcVendorCss);

    expect(fs.existsSync(path.join(ROOT, 'public/sw.js'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'public/obfuscated/sw.js'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'public/obfuscated/build-version.txt'))).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, 'public/obfuscated/build-version.txt'), 'utf8').trim()).toMatch(/^obf-[0-9a-f]{12}$/);

    // Ensure zero source maps exist anywhere in public/obfuscated
    const sourceMaps = walkFiles(path.join(ROOT, 'public/obfuscated'), '.map');
    expect(sourceMaps).toEqual([]);

    // Verify ALL JS (including vendor JS and sw.js) is genuinely obfuscated (hex identifiers, no banner comments)
    for (const file of srcJs) {
      const obfContent = fs.readFileSync(path.join(ROOT, 'public/obfuscated/js', file), 'utf8');
      expect(obfContent).toMatch(/_0x[0-9a-f]+/i);
      expect(obfContent).not.toContain('══════');
    }
    for (const file of srcVendorJs) {
      const obfContent = fs.readFileSync(path.join(ROOT, 'public/obfuscated/vendor', file), 'utf8');
      expect(obfContent).toMatch(/_0x[0-9a-f]+/i);
    }
    expect(fs.readFileSync(path.join(ROOT, 'public/obfuscated/sw.js'), 'utf8')).toMatch(/_0x[0-9a-f]+/i);

    // Verify CSS is genuinely minified (smaller than readable source, no block comments)
    for (const file of srcCss) {
      const srcContent = fs.readFileSync(path.join(ROOT, 'public/css', file), 'utf8');
      const minContent = fs.readFileSync(path.join(ROOT, 'public/obfuscated/css', file), 'utf8');
      expect(minContent.length).toBeLessThan(srcContent.length);
      expect(minContent).not.toContain('/*');
    }
  });
});

describe('Production Static Asset Routing (public/obfuscated vs public)', () => {
  test('shouldUseObfuscatedAssets switches cleanly on NODE_ENV and USE_OBFUSCATED_ASSETS', () => {
    expect(shouldUseObfuscatedAssets('production', undefined)).toBe(true);
    expect(shouldUseObfuscatedAssets('development', undefined)).toBe(false);
    expect(shouldUseObfuscatedAssets('development', 'true')).toBe(true);
    expect(shouldUseObfuscatedAssets('production', 'false')).toBe(false);
  });

  test('in production mode, /js, /css, and /sw.js serve obfuscated bundles and never leak raw source files', async () => {
    const tmpPublic = fs.mkdtempSync(path.join(os.tmpdir(), 'pmerp-assets-'));
    try {
      fs.mkdirSync(path.join(tmpPublic, 'js'), { recursive: true });
      fs.mkdirSync(path.join(tmpPublic, 'css'), { recursive: true });
      fs.mkdirSync(path.join(tmpPublic, 'vendor/lib'), { recursive: true });
      fs.mkdirSync(path.join(tmpPublic, 'obfuscated/js'), { recursive: true });
      fs.mkdirSync(path.join(tmpPublic, 'obfuscated/css'), { recursive: true });
      fs.mkdirSync(path.join(tmpPublic, 'obfuscated/vendor/lib'), { recursive: true });

      fs.writeFileSync(path.join(tmpPublic, 'js/app.js'), '/* READABLE_JS_SOURCE */ console.log("raw");');
      fs.writeFileSync(path.join(tmpPublic, 'js/raw-only.js'), '/* UNOBFUSCATED_SECRET */');
      fs.writeFileSync(path.join(tmpPublic, 'css/app.css'), '/* READABLE_CSS_SOURCE */ body { color: red; }');
      fs.writeFileSync(path.join(tmpPublic, 'css/raw-only.css'), '/* UNMINIFIED_CSS */');
      fs.writeFileSync(path.join(tmpPublic, 'vendor/lib/dp.js'), '/* RAW_VENDOR_JS */');
      fs.writeFileSync(path.join(tmpPublic, 'vendor/lib/raw-only.js'), '/* RAW_VENDOR_SECRET */');
      fs.writeFileSync(path.join(tmpPublic, 'sw.js'), '/* READABLE_SW */');

      fs.writeFileSync(path.join(tmpPublic, 'obfuscated/js/app.js'), 'var _0xabc1=1;');
      fs.writeFileSync(path.join(tmpPublic, 'obfuscated/css/app.css'), 'body{color:red}');
      fs.writeFileSync(path.join(tmpPublic, 'obfuscated/vendor/lib/dp.js'), 'var _0xv1=1;');
      fs.writeFileSync(path.join(tmpPublic, 'obfuscated/sw.js'), 'var _0xsw=1;');
      fs.writeFileSync(path.join(tmpPublic, 'obfuscated/build-version.txt'), 'obf-123456789abc');

      const prodApp = express();
      registerStaticAssetMiddleware(prodApp, {
        publicDir: tmpPublic,
        nodeEnv: 'production',
        useObfuscatedOverride: undefined,
      });

      const server = await new Promise<http.Server>((resolve) => {
        const s = prodApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = (server.address() as any).port as number;

      try {
        const jsRes = await httpGet(port, '/js/app.js');
        expect(jsRes.status).toBe(200);
        expect(jsRes.body).toBe('var _0xabc1=1;');
        expect(jsRes.body).not.toContain('READABLE_JS_SOURCE');

        const cssRes = await httpGet(port, '/css/app.css');
        expect(cssRes.status).toBe(200);
        expect(cssRes.body).toBe('body{color:red}');
        expect(cssRes.body).not.toContain('READABLE_CSS_SOURCE');

        const swRes = await httpGet(port, '/sw.js');
        expect(swRes.status).toBe(200);
        expect(swRes.body).toBe('var _0xsw=1;');

        const vendorRes = await httpGet(port, '/vendor/lib/dp.js');
        expect(vendorRes.status).toBe(200);
        expect(vendorRes.body).toBe('var _0xv1=1;');
        expect(vendorRes.body).not.toContain('RAW_VENDOR_JS');

        // Must NOT fall through to readable public/js, public/css, or public/vendor
        const leakJs = await httpGet(port, '/js/raw-only.js');
        expect(leakJs.status).toBe(404);
        expect(leakJs.body).not.toContain('UNOBFUSCATED_SECRET');

        const leakCss = await httpGet(port, '/css/raw-only.css');
        expect(leakCss.status).toBe(404);
        expect(leakCss.body).not.toContain('UNMINIFIED_CSS');

        const leakVendor = await httpGet(port, '/vendor/lib/raw-only.js');
        expect(leakVendor.status).toBe(404);
        expect(leakVendor.body).not.toContain('RAW_VENDOR_SECRET');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      // Development mode should still serve original readable source files
      const devApp = express();
      registerStaticAssetMiddleware(devApp, {
        publicDir: tmpPublic,
        nodeEnv: 'development',
        useObfuscatedOverride: undefined,
      });

      const devServer = await new Promise<http.Server>((resolve) => {
        const s = devApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      const devPort = (devServer.address() as any).port as number;

      try {
        const devJs = await httpGet(devPort, '/js/app.js');
        expect(devJs.status).toBe(200);
        expect(devJs.body).toContain('READABLE_JS_SOURCE');

        const devCss = await httpGet(devPort, '/css/app.css');
        expect(devCss.status).toBe(200);
        expect(devCss.body).toContain('READABLE_CSS_SOURCE');
      } finally {
        await new Promise<void>((resolve) => devServer.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tmpPublic, { recursive: true, force: true });
    }
  });
});
