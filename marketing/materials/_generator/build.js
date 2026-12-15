#!/usr/bin/env node
/*
 * Renders social media flyers for every campaign in campaigns.js.
 *
 *   node marketing/materials/_generator/build.js                 # all campaigns
 *   node marketing/materials/_generator/build.js calendar-sync   # one campaign (slug or folder name)
 *
 * Output per campaign: marketing/materials/<date>_<slug>/
 *   square-1080x1080.png     Instagram / Facebook feed
 *   portrait-1080x1350.png   Instagram / Facebook / LinkedIn feed (4:5)
 *   story-1080x1920.png      Stories, Reels cover, WhatsApp Status, TikTok
 *   landscape-1200x628.png   LinkedIn, X (Twitter), Facebook link posts
 *   caption.md               Ready-to-paste post copy
 *
 * Needs Google Chrome (CHROME_PATH, default /usr/bin/google-chrome). Fonts are bundled in ./fonts.
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require(require.resolve('puppeteer-core', { paths: [path.resolve(__dirname, '../../..')] }));
const campaigns = require('./campaigns');
const { icon, logoMark } = require('./icons');

const OUT = path.resolve(__dirname, '..');
const URL_TEXT = 'projects.freestylecodetechnologies.com';
const FONTS = path.join(__dirname, 'fonts');
// IBM Plex (SIL Open Font License), inlined so rendering works offline.
const fontCss = fs.readFileSync(path.join(FONTS, 'fonts.css'), 'utf8').replace(/url\(([^)]+\.woff2)\)/g,
  (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(FONTS, f)).toString('base64')})`);
const css = fontCss + fs.readFileSync(path.join(__dirname, 'flyer.css'), 'utf8');

const formats = [
  { key: 'square', w: 1080, h: 1080 },
  { key: 'portrait', w: 1080, h: 1350 },
  { key: 'story', w: 1080, h: 1920 },
  { key: 'landscape', w: 1200, h: 628 },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const emph = (s) => esc(s).replace(/\*(.+?)\*/g, '<em>$1</em>');

function page(c, fmt) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>${css}</style></head>
<body class="fmt-${fmt.key} theme-${c.theme}">
<div class="frame">
  <div class="glow"></div><div class="grid-dots"></div>
  <header class="brand">${logoMark}<div><b>PM &amp; ERP <span>SaaS</span></b><small>Projects, Invoicing &amp; Operations</small></div></header>
  <section class="copy">
    <div class="eyebrow">${esc(c.eyebrow)}</div>
    <h1>${emph(c.headline)}</h1>
    <p class="sub">${esc(c.sub)}</p>
    <ul class="points">${c.points.map((p) => `<li>${icon('check')}${esc(p)}</li>`).join('')}</ul>
  </section>
  <section class="visual"><div class="vwrap">${c.visual()}</div></section>
  <footer class="cta"><span class="btn">${esc(c.cta)} ${icon('arrow')}</span><span class="url">${URL_TEXT}</span></footer>
</div>
<script>
  // Scale the visual mock-up to fill its slot without overflowing.
  window.fitVisual = () => {
    const slot = document.querySelector('.visual'), w = slot.querySelector('.vwrap');
    w.style.transform = 'none';
    const s = Math.min(slot.clientWidth / w.offsetWidth, slot.clientHeight / w.offsetHeight, ${fmt.key === 'story' ? 1.75 : 1.5}) * 0.96;
    w.style.transform = 'scale(' + s + ')';
  };
</script>
</body></html>`;
}

function caption(c) {
  const pts = c.points.map((p) => `- ${p}`).join('\n');
  return `# ${c.date} · ${c.eyebrow}

**Run window:** ${c.period}
**Theme:** ${c.theme} · **CTA link:** https://${URL_TEXT}

## Files
| File | Use it on |
| --- | --- |
| \`square-1080x1080.png\` | Instagram feed, Facebook feed |
| \`portrait-1080x1350.png\` | Instagram / Facebook / LinkedIn feed (takes more screen space) |
| \`story-1080x1920.png\` | Instagram & Facebook Stories, WhatsApp Status, TikTok, Reels cover |
| \`landscape-1200x628.png\` | LinkedIn, X (Twitter), Facebook link posts |

## Caption: Instagram / Facebook
${c.headline.replace(/\*/g, '')}

${c.sub}

${pts}

${c.cta} at the link in bio 👉 ${URL_TEXT}

${c.tags}

## Caption: LinkedIn
${c.headline.replace(/\*/g, '')}

${c.sub}

${pts}

30-day trial on every plan, or pay for a single invoice or quotation with no subscription.
https://${URL_TEXT}

## Caption: X (Twitter)
${c.headline.replace(/\*/g, '')} ${c.sub.split('. ')[0].replace(/\.$/, '')}. ${c.cta}: https://${URL_TEXT} ${c.tags.split(' ').slice(0, 2).join(' ')}

## WhatsApp Status / broadcast
${c.headline.replace(/\*/g, '')} ${c.cta} 👉 https://${URL_TEXT}
`;
}

(async () => {
  const filter = process.argv[2];
  const list = campaigns.filter((c) => !filter || c.slug === filter || `${c.date}_${c.slug}` === filter);
  if (!list.length) { console.error(`No campaign matches "${filter}"`); process.exit(1); }

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  try {
    const tab = await browser.newPage();
    for (const c of list) {
      const dir = path.join(OUT, `${c.date}_${c.slug}`);
      fs.mkdirSync(dir, { recursive: true });
      for (const fmt of formats) {
        await tab.setViewport({ width: fmt.w, height: fmt.h, deviceScaleFactor: 1 });
        await tab.setContent(page(c, fmt), { waitUntil: 'load' });
        await tab.evaluate(async () => { await document.fonts.ready; window.fitVisual(); });
        const file = path.join(dir, `${fmt.key}-${fmt.w}x${fmt.h}.png`);
        await tab.screenshot({ path: file, type: 'png' });
        console.log('✓', path.relative(OUT, file));
      }
      fs.writeFileSync(path.join(dir, 'caption.md'), caption(c));
    }
  } finally {
    await browser.close();
  }
})();
