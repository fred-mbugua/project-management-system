#!/usr/bin/env node
/*
 * Builds the social media copy PDF that accompanies the flyers.
 *
 *   node marketing/materials/_generator/build-copy-pdf.js
 *
 * Run build.js first: the PDF shows a thumbnail of each campaign's square flyer.
 * Output: marketing/materials/social-media-copy_<first date>_to_<last date>.pdf
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require(require.resolve('puppeteer-core', { paths: [path.resolve(__dirname, '../../..')] }));
const campaignList = require('./campaigns');
const { general, campaigns: copy, URL } = require('./copy');
const { logoMark } = require('./icons');

const OUT = path.resolve(__dirname, '..');
const FONTS = path.join(__dirname, 'fonts');
// IBM Plex + the Noto Color Emoji subsets the copy uses (both SIL Open Font License).
const fontCss = ['fonts.css', 'emoji.css'].map((f) => fs.readFileSync(path.join(FONTS, f), 'utf8')).join('\n').replace(/url\(([^)]+\.woff2)\)/g,
  (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(FONTS, f)).toString('base64')})`);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const para = (s) => esc(s).replace(/\n/g, '<br>');
const plain = (s) => s.replace(/\*/g, '');
const fmtDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const css = `${fontCss}
@page { size: A4; margin: 16mm 16mm 18mm; }
@page :first { margin: 0; }
* { box-sizing: border-box; }
body { font-family: 'IBM Plex Sans', 'Noto Color Emoji', sans-serif; color: #0F172A; font-size: 10pt; line-height: 1.5; margin: 0; }
h1, h2, h3 { margin: 0; letter-spacing: -.01em; }
.mono { font-family: 'IBM Plex Mono', monospace; }
.muted { color: #64748B; }
.page-break { break-before: page; }
.brand { display: flex; align-items: center; gap: 8px; font-weight: 700; }
.brand svg { width: 28px; height: 28px; }
.brand span { color: #E8650A; }

/* cover */
.cover { height: 296mm; display: flex; flex-direction: column; justify-content: space-between; background: #0F172A; color: #fff; padding: 26mm 22mm;
  background-image: radial-gradient(60% 40% at 100% 0%, rgba(232,101,10,.45), transparent 70%), radial-gradient(50% 35% at 0% 100%, rgba(232,101,10,.2), transparent 70%); }
.cover .brand { font-size: 15pt; } .cover .brand svg { width: 40px; height: 40px; }
.cover .eyebrow { color: #FFB380; font-weight: 600; letter-spacing: .1em; text-transform: uppercase; font-size: 10pt; }
.cover h1 { font-size: 38pt; line-height: 1.05; margin-top: 8px; }
.cover h1 em { font-style: normal; color: #FF9A52; }
.cover p { color: #CBD5E1; font-size: 12pt; max-width: 130mm; }
.cover .meta { display: grid; grid-template-columns: repeat(3, auto); gap: 6px 28px; font-size: 9.5pt; color: #CBD5E1; justify-content: start; }
.cover .meta b { display: block; color: #fff; font-size: 11pt; }

/* sections */
.sec-title { font-size: 18pt; margin-bottom: 4px; }
.lead { color: #475569; margin: 0 0 12px; }
table { width: 100%; border-collapse: collapse; font-size: 9pt; margin: 6px 0 14px; }
th { text-align: left; font-weight: 600; color: #64748B; font-size: 8pt; text-transform: uppercase; letter-spacing: .06em; border-bottom: 1.5px solid #E2E8F0; padding: 6px 8px; }
td { border-bottom: 1px solid #F1F5F9; padding: 6px 8px; vertical-align: top; }
h3 { font-size: 11pt; margin: 14px 0 6px; }
.box { background: #FFF7F0; border: 1px solid #F3E3D6; border-radius: 6px; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
ul.tips { margin: 4px 0 0; padding-left: 18px; } ul.tips li { margin: 2px 0; }

/* campaign */
.camp-head { display: grid; grid-template-columns: 1fr 52mm; gap: 8mm; align-items: start; margin-bottom: 10px; }
.camp-head img { width: 52mm; border-radius: 6px; box-shadow: 0 2px 10px rgba(15,23,42,.18); }
.tag { display: inline-block; background: #FFF1E6; color: #B84700; font-weight: 600; font-size: 8pt; letter-spacing: .08em; text-transform: uppercase; padding: 3px 8px; border-radius: 99px; }
.camp-head h2 { font-size: 20pt; line-height: 1.1; margin: 8px 0 6px; }
.camp-head h2 em { font-style: normal; color: #E8650A; }
.facts { font-size: 9pt; color: #475569; }
.facts b { color: #0F172A; }
.hooks { margin: 6px 0 0; padding: 0; list-style: none; }
.hooks li { padding: 4px 0 4px 14px; position: relative; font-weight: 500; }
.hooks li::before { content: ''; position: absolute; left: 0; top: 11px; width: 7px; height: 7px; border-radius: 2px; background: #E8650A; }
.block { border: 1px solid #E2E8F0; border-radius: 6px; margin-bottom: 9px; break-inside: avoid; overflow: hidden; }
.block-h { display: flex; justify-content: space-between; align-items: center; background: #F8FAFC; border-bottom: 1px solid #E2E8F0; padding: 5px 10px; font-weight: 600; font-size: 9pt; }
.block-h small { font-weight: 400; color: #64748B; }
.block-b { padding: 8px 10px; white-space: normal; }
.frames { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.frames div { background: #0F172A; color: #fff; border-radius: 6px; padding: 10px 8px; min-height: 22mm; display: flex; flex-direction: column; justify-content: center; text-align: center; font-weight: 600; font-size: 9.5pt; }
.frames small { color: #FFB380; font-weight: 600; font-size: 7pt; letter-spacing: .08em; margin-bottom: 4px; }
.hashtags { color: #1D4ED8; }
.faq td:first-child { font-weight: 600; width: 34%; }
`;

function campaignSection(c, img) {
  const t = copy[c.slug];
  if (!t) throw new Error(`No copy for ${c.slug}`);
  const block = (title, note, body, cls = '') => `<div class="block"><div class="block-h">${title}<small>${note}</small></div><div class="block-b ${cls}">${body}</div></div>`;
  return `<section class="page-break">
  <div class="camp-head">
    <div>
      <span class="tag">${esc(fmtDate(c.date))} · ${esc(c.eyebrow)}</span>
      <h2>${esc(c.headline).replace(/\*(.+?)\*/g, '<em>$1</em>')}</h2>
      <div class="facts"><b>Run window:</b> ${esc(c.period)} &nbsp;·&nbsp; <b>Folder:</b> <span class="mono">${c.date}_${c.slug}</span></div>
      <h3>Opening hooks <span class="muted" style="font-weight:400;font-size:9pt">(first line of a post, ad headline or video caption; A/B test them)</span></h3>
      <ul class="hooks">${t.hooks.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
    </div>
    <img src="${img}" alt="">
  </div>
  ${block('Facebook', 'Long post · pair with square or portrait flyer', para(t.facebook))}
  ${block('Instagram', 'Caption · square or portrait flyer, story for Stories', para(t.instagram) + `<br><br><span class="hashtags">${esc(t.hashtags)}</span>`)}
  ${block('LinkedIn', 'Company page / founder post · portrait or landscape flyer', para(t.linkedin))}
  ${block('X (Twitter)', 'Two posts: launch and reminder · landscape flyer', t.x.map((x, i) => `<b>Post ${i + 1}.</b> ${esc(x)}`).join('<br><br>'))}
  ${block('WhatsApp Status / Broadcast', 'Story flyer for Status · square for broadcast lists', para(t.whatsapp))}
  ${block('Story text overlays', 'One line per frame for Instagram / Facebook / WhatsApp stories', `<div class="frames">${t.story.map((s, i) => `<div><small>FRAME ${i + 1}</small>${esc(s)}</div>`).join('')}</div>`)}
</section>`;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const tab = await browser.newPage();

    // Small JPEG thumbnails of each square flyer, so the PDF stays light.
    const thumbs = {};
    await tab.setViewport({ width: 540, height: 540 });
    for (const c of campaignList) {
      const png = path.join(OUT, `${c.date}_${c.slug}`, 'square-1080x1080.png');
      if (!fs.existsSync(png)) throw new Error(`Missing ${png}. Run build.js first.`);
      await tab.setContent(`<body style="margin:0"><img style="width:540px;display:block" src="data:image/png;base64,${fs.readFileSync(png).toString('base64')}"></body>`, { waitUntil: 'load' });
      thumbs[c.slug] = 'data:image/jpeg;base64,' + (await tab.screenshot({ type: 'jpeg', quality: 82, encoding: 'base64' }));
    }

    const first = campaignList[0].date, last = campaignList[campaignList.length - 1];
    const lastEnd = last.period.split('–').pop().trim();
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Social Media Copy · PM &amp; ERP SaaS</title><style>${css}</style></head><body>

<section class="cover">
  <div class="brand">${logoMark}<div>PM &amp; ERP <span>SaaS</span></div></div>
  <div>
    <div class="eyebrow">Social media copy deck</div>
    <h1>Posts, captions and hooks<br>for every <em>flyer.</em></h1>
    <p>Ready-to-paste text for Facebook, Instagram, LinkedIn, X and WhatsApp, written to go with the flyers in <span class="mono">marketing/materials/</span>.</p>
  </div>
  <div class="meta">
    <div><b>${campaignList.length} promotions</b>one per offering</div>
    <div><b>${fmtDate(first)} – ${esc(lastEnd)}</b>campaign period</div>
    <div><b>${URL}</b>link for every post</div>
  </div>
</section>

<section class="page-break">
  <h2 class="sec-title">How to use this deck</h2>
  <p class="lead">Each promotion has its own folder of flyers, named by the date it starts. Post the flyer with the matching text from that promotion's page.</p>

  <table>
    <thead><tr><th>Start</th><th>Promotion</th><th>Run window</th><th>Page</th></tr></thead>
    <tbody>${campaignList.map((c, i) => `<tr><td class="mono">${c.date}</td><td><b>${esc(c.eyebrow)}</b><br><span class="muted">${esc(plain(c.headline))}</span></td><td>${esc(c.period)}</td><td>${i * 2 + 3}</td></tr>`).join('')}</tbody>
  </table>

  <div class="box"><b>Suggested rhythm for each two-week promotion</b>
    <ul class="tips">
      <li><b>Day 1:</b> Facebook + Instagram feed post (square or portrait flyer) and LinkedIn post.</li>
      <li><b>Day 1–2:</b> Instagram / Facebook / WhatsApp story using the four story frames, ending on the story flyer.</li>
      <li><b>Day 2:</b> X post 1 with the landscape flyer. WhatsApp broadcast to your contact lists.</li>
      <li><b>Day 7–9:</b> X post 2, a repeat story, and an Instagram post using a different opening hook.</li>
      <li>Paid ads: use the hooks as ad headlines and test two at a time.</li>
    </ul>
  </div>

  <div class="box"><b>Notes</b>
    <ul class="tips">
      <li>Every post links to <span class="mono">https://${URL}</span>. On Instagram, put the link in your bio.</li>
      <li>No prices are quoted, because plans are managed in the admin panel. For pricing questions, use the reply on the last page.</li>
      <li>Client names and amounts on the flyers are fictional sample data.</li>
    </ul>
  </div>
</section>

${campaignList.map((c) => campaignSection(c, thumbs[c.slug])).join('\n')}

<section class="page-break">
  <h2 class="sec-title">Always-on text</h2>
  <p class="lead">Use these on any platform, at any time.</p>
  <h3>Profile bio</h3>
  <div class="box">${esc(general.bio)}</div>
  <h3>Call-to-action lines</h3>
  <ul class="hooks">${general.ctas.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
  <h3>Brand hashtags</h3>
  <div class="box hashtags">${esc(general.hashtags)}</div>
  <h3>Replies to common comments and DMs</h3>
  <table class="faq"><tbody>${general.replies.map(([q, a]) => `<tr><td>${esc(q)}</td><td>${esc(a)}</td></tr>`).join('')}</tbody></table>
</section>
</body></html>`;

    await tab.setContent(html, { waitUntil: 'load' });
    await tab.evaluate(async () => { await document.fonts.ready; });
    const lastDate = new Date(new Date(last.date + 'T00:00:00Z').getTime() + 13 * 864e5).toISOString().slice(0, 10);
    const file = path.join(OUT, `social-media-copy_${first}_to_${lastDate}.pdf`);
    await tab.pdf({
      path: file, format: 'A4', printBackground: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="font-family:sans-serif;font-size:7pt;color:#94A3B8;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span>PM &amp; ERP SaaS · Social media copy</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      preferCSSPageSize: true,
    });
    console.log('✓', path.relative(process.cwd(), file));
  } finally {
    await browser.close();
  }
})();
