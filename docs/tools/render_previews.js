/**
 * Render visual page previews of our generated HTML/print layouts at exact A4
 * dimensions (cover, TOC, diagram, and table pages) so we can visually inspect
 * typography, margins, contrast, tables, and headers/footers.
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core'); // resolved from the project's node_modules
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

// Reads the intermediate HTML written by build.sh and writes PNG previews next to it.
const BUILD_DIR = path.join(__dirname, '.build');
const PREV_DIR = path.join(BUILD_DIR, 'previews');
fs.mkdirSync(PREV_DIR, { recursive: true });

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  // 1. Check actual rendered PDF page via Chrome built-in PDF viewer (or print-emulated HTML)
  for (const [label, htmlFile] of [
    ['api', 'api_doc.html'],
    ['manual', 'system_manual.html'],
    ['blueprint', 'blueprint_doc.html'],
  ]) {
    const html = fs.readFileSync(path.join(BUILD_DIR, htmlFile), 'utf8');
    const page = await browser.newPage();
    // Exact A4 width at 96dpi (210mm = 794px, 297mm = 1123px)
    await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1.5 });
    await page.emulateMediaType('print');
    await page.setContent(html, { waitUntil: 'load' });

    // Capture cover page (top)
    await page.screenshot({ path: path.join(PREV_DIR, `${label}_cover.png`), clip: { x: 0, y: 0, width: 794, height: 1123 } });

    // Capture TOC section
    const tocBox = await page.evaluate(() => {
      const el = document.querySelector('.toc-page');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: 0, y: Math.max(0, r.top - 20), width: 794, height: Math.min(1123, Math.max(600, r.height + 40)) };
    });
    if (tocBox) {
      await page.screenshot({ path: path.join(PREV_DIR, `${label}_toc.png`), clip: tocBox });
    }

    // Capture Section 1 + Diagram + Table sample
    const sec1Box = await page.evaluate(() => {
      const el = document.querySelector('main.content h2');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: 0, y: Math.max(0, r.top - 16), width: 794, height: 1123 };
    });
    if (sec1Box) {
      await page.screenshot({ path: path.join(PREV_DIR, `${label}_sec1.png`), clip: sec1Box });
    }

    // Capture Webhook / Quote-to-Cash diagram + dense table section
    const diag2Box = await page.evaluate(() => {
      const figs = document.querySelectorAll('figure.diagram-box');
      const el = figs.length > 1 ? figs[1] : figs[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: 0, y: Math.max(0, r.top - 80), width: 794, height: 1123 };
    });
    if (diag2Box) {
      await page.screenshot({ path: path.join(PREV_DIR, `${label}_diag_table.png`), clip: diag2Box });
    }

    // Check for any horizontal overflow across the whole document!
    const overflow = await page.evaluate(() => {
      const docW = document.documentElement.clientWidth;
      const bad = [];
      for (const el of document.querySelectorAll('table, pre, svg, .callout, .code-block')) {
        const r = el.getBoundingClientRect();
        if (r.right > docW + 2) {
          bad.push({ tag: el.tagName, cls: el.className, right: Math.round(r.right), docW });
        }
      }
      return bad;
    });
    console.log(`${label}: horizontal overflow elements =`, overflow.length, overflow.slice(0, 5));
    await page.close();
  }

  await browser.close();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
