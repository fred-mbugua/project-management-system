#!/usr/bin/env node
/**
 * Convert structured Markdown documentation + inline vector SVGs into
 * publication-grade A4 PDF documents via Chromium (puppeteer-core).
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core'); // resolved from the project's node_modules
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      args[key] = argv[i + 1];
      i++;
    }
  }
  return args;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function slugify(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatInline(raw) {
  const text = raw.replace(/\\\|/g, '|');
  // Replace inline code spans with safe placeholders so **bold** can wrap `code` (even code containing *)
  const codeTokens = [];
  const placeholderText = text.replace(/`([^`]+)`/g, (_m, inner) => {
    const idx = codeTokens.length;
    if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(inner)) {
      codeTokens.push(`<span class="http-badge http-${inner.toLowerCase()}">${inner}</span>`);
    } else {
      codeTokens.push(`<code>${escapeHtml(inner)}</code>`);
    }
    return `\u0000CODE${idx}\u0000`;
  });

  let h = escapeHtml(placeholderText);
  // Links [label](url)
  h = h.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  // Bold **text**
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic *text*
  h = h.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  // Restore code spans
  h = h.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)]);
  return h;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

function isSepRow(line) {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseMarkdownToHtml(mdContent, diagramsDir) {
  const lines = mdContent.split(/\r?\n/);
  const toc = [];
  const htmlParts = [];
  let i = 0;
  let firstH1 = true;
  const slugCounts = {};

  function uniqueSlug(title) {
    const base = slugify(title) || 'section';
    slugCounts[base] = (slugCounts[base] || 0) + 1;
    return slugCounts[base] === 1 ? base : `${base}-${slugCounts[base]}`;
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Skip # Title (rendered on cover page)
    if (line.startsWith('# ') && !line.startsWith('## ')) {
      i++;
      continue;
    }

    if (trimmed === '---' || trimmed === '***' || trimmed === '___') {
      i++;
      continue;
    }

    // Diagram directive
    const dm = trimmed.match(/^<!--\s*DIAGRAM:([a-zA-Z0-9_-]+)\|(.*?)\s*-->$/);
    if (dm) {
      const svgPath = path.join(diagramsDir, `${dm[1]}.svg`);
      const caption = dm[2].trim();
      if (fs.existsSync(svgPath)) {
        const svg = fs.readFileSync(svgPath, 'utf8');
        htmlParts.push(
          `<figure class="diagram-box">${svg}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`
        );
      }
      i++;
      continue;
    }

    if (trimmed.startsWith('<!--') && trimmed.endsWith('-->')) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const shortClass = codeLines.length <= 22 ? ' code-keep' : '';
      htmlParts.push(
        `<div class="code-block${shortClass}">${lang ? `<div class="code-lang">${escapeHtml(lang.toUpperCase())}</div>` : ''}<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`
      );
      continue;
    }

    // Headings
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim();
      const id = uniqueSlug(title);
      toc.push({ level: 1, title: title.replace(/`/g, ''), id });
      const breakClass = firstH1 ? '' : ' section-break';
      firstH1 = false;
      htmlParts.push(`<h2 id="${id}" class="${breakClass}">${escapeHtml(title.replace(/`/g, ''))}</h2>`);
      i++;
      continue;
    }
    if (line.startsWith('### ')) {
      const title = line.slice(4).trim();
      const id = uniqueSlug(title);
      toc.push({ level: 2, title: title.replace(/`/g, ''), id });
      htmlParts.push(`<h3 id="${id}">${escapeHtml(title.replace(/`/g, ''))}</h3>`);
      i++;
      continue;
    }
    if (line.startsWith('#### ')) {
      const title = line.slice(5).trim();
      htmlParts.push(`<h4>${formatInline(title)}</h4>`);
      i++;
      continue;
    }

    // Callout / blockquote
    if (trimmed.startsWith('>')) {
      const bq = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bq.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const raw = bq.join(' ').trim();
      let kind = 'note';
      let label = 'NOTE';
      let body = raw;
      const cm = raw.match(/^\*\*(NOTE|IMPORTANT|SECURITY|WARNING|CAUTION):?\*\*\s*(.*)$/i);
      if (cm) {
        label = cm[1].toUpperCase();
        kind = label.toLowerCase();
        body = cm[2];
      }
      htmlParts.push(
        `<div class="callout callout-${kind}"><span class="callout-label">${label}:</span> ${formatInline(body)}</div>`
      );
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isSepRow(lines[i + 1])) {
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const denseClass = headers.length >= 5 ? ' table-dense' : '';
      let t = `<table class="doc-table${denseClass}"><thead><tr>`;
      for (const h of headers) {
        t += `<th>${formatInline(h)}</th>`;
      }
      t += '</tr></thead><tbody>';
      for (const r of rows) {
        t += '<tr>';
        for (let ci = 0; ci < headers.length; ci++) {
          const val = r[ci] !== undefined ? r[ci] : '';
          t += `<td>${formatInline(val)}</td>`;
        }
        t += '</tr>';
      }
      t += '</tbody></table>';
      htmlParts.push(t);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)[-*]\s+(.*)$/);
        items.push({ indent: m[1].length >= 2 ? 1 : 0, text: m[2].trim() });
        i++;
      }
      let ul = '<ul class="doc-list">';
      for (const it of items) {
        ul += `<li class="${it.indent ? 'sub-item' : ''}">${formatInline(it.text)}</li>`;
      }
      ul += '</ul>';
      htmlParts.push(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)(\d+)\.\s+(.*)$/);
        items.push({ num: m[2], indent: m[1].length >= 2 ? 1 : 0, text: m[3].trim() });
        i++;
      }
      let ol = '<ol class="doc-olist">';
      for (const it of items) {
        ol += `<li value="${it.num}" class="${it.indent ? 'sub-item' : ''}">${formatInline(it.text)}</li>`;
      }
      ol += '</ol>';
      htmlParts.push(ol);
      continue;
    }

    // Paragraph
    const pLines = [trimmed];
    i++;
    while (i < lines.length) {
      const nxt = lines[i];
      const nt = nxt.trim();
      if (
        !nt ||
        nt.startsWith('#') ||
        nt.startsWith('```') ||
        nt.startsWith('>') ||
        nt.startsWith('<!--') ||
        nt === '---' ||
        nt === '***' ||
        /^\s*[-*]\s+/.test(nxt) ||
        /^\s*\d+\.\s+/.test(nxt) ||
        (nxt.includes('|') && i + 1 < lines.length && isSepRow(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(nt);
      i++;
    }
    htmlParts.push(`<p>${formatInline(pLines.join(' '))}</p>`);
  }

  return { toc, bodyHtml: htmlParts.join('\n') };
}

function buildFullHtml(args, toc, bodyHtml) {
  const tocItemsHtml = toc
    .map((item) => {
      if (item.level === 1) {
        return `<li class="toc-l1"><a href="#${item.id}">${escapeHtml(item.title)}</a></li>`;
      }
      return `<li class="toc-l2"><a href="#${item.id}">${escapeHtml(item.title)}</a></li>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(args.title)}</title>
<style>
  @page {
    size: A4;
    margin: 20mm 16mm 20mm 16mm;
  }
  @page :first {
    margin: 0;
  }
  * { box-sizing: border-box; }
  body {
    font-family: "Liberation Sans", "DejaVu Sans", Arial, sans-serif;
    font-size: 9.2pt;
    line-height: 1.48;
    color: #1A202C;
    margin: 0;
    padding: 0;
    background: #FFFFFF;
  }

  /* Cover Page */
  .cover-page {
    width: 210mm;
    height: 297mm;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    page-break-after: always;
    break-after: page;
    background: #FFFFFF;
  }
  .cover-top-band {
    background: linear-gradient(135deg, #0F2942 0%, #1E4E79 100%);
    color: #FFFFFF;
    padding: 26mm 18mm 20mm 18mm;
  }
  .cover-classification {
    font-size: 9pt;
    font-weight: 700;
    letter-spacing: 1.6px;
    text-transform: uppercase;
    color: #90CDF4;
    margin-bottom: 10px;
  }
  .cover-title {
    font-size: 25pt;
    font-weight: 700;
    line-height: 1.18;
    margin: 0 0 12px 0;
    color: #FFFFFF;
  }
  .cover-subtitle {
    font-size: 11.5pt;
    line-height: 1.45;
    color: #E2E8F0;
    margin: 0;
    max-width: 165mm;
  }
  .cover-accent-strip {
    height: 4px;
    background: #2B6CB0;
  }
  .cover-body {
    padding: 14mm 18mm 10mm 18mm;
    flex: 1;
  }
  .cover-org {
    font-size: 12.5pt;
    font-weight: 700;
    color: #1E4E79;
    margin: 0 0 8px 0;
  }
  .cover-summary {
    font-size: 10pt;
    line-height: 1.55;
    color: #2D3748;
    margin: 0 0 18px 0;
  }
  .meta-table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 8px;
    font-size: 9pt;
  }
  .meta-table td {
    padding: 8px 11px;
    border-bottom: 1px solid #E2E8F0;
    vertical-align: top;
  }
  .meta-table tr:first-child td {
    border-top: 1.5px solid #0F2942;
  }
  .meta-table tr:last-child td {
    border-bottom: 1.5px solid #0F2942;
  }
  .meta-key {
    width: 30%;
    font-weight: 700;
    color: #0F2942;
    background: #F7FAFC;
  }
  .meta-val {
    color: #1A202C;
  }
  .cover-footer {
    padding: 0 18mm 16mm 18mm;
  }
  .cover-scope {
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-left: 4px solid #1E4E79;
    padding: 11px 14px;
    font-size: 8.3pt;
    color: #4A5568;
    line-height: 1.45;
  }
  .cover-scope strong {
    color: #0F2942;
  }

  /* Table of Contents Page */
  .toc-page {
    page-break-after: always;
    break-after: page;
  }
  .toc-title {
    font-size: 16pt;
    font-weight: 700;
    color: #0F2942;
    border-bottom: 2px solid #0F2942;
    padding-bottom: 6px;
    margin: 0 0 12px 0;
  }
  .toc-list {
    list-style: none;
    padding: 0;
    margin: 0;
    column-count: 2;
    column-gap: 18px;
  }
  .toc-list li {
    break-inside: avoid;
    margin-bottom: 3px;
  }
  .toc-l1 {
    font-weight: 700;
    font-size: 8.8pt;
    margin-top: 6px;
    color: #0F2942;
  }
  .toc-l1 a {
    color: #0F2942;
    text-decoration: none;
  }
  .toc-l2 {
    font-size: 8pt;
    padding-left: 11px;
    color: #4A5568;
  }
  .toc-l2 a {
    color: #4A5568;
    text-decoration: none;
  }

  /* Headings */
  h2 {
    font-size: 14.5pt;
    font-weight: 700;
    color: #0F2942;
    border-bottom: 1.5px solid #1E4E79;
    padding-bottom: 4px;
    margin: 6px 0 10px 0;
    break-after: avoid;
    page-break-after: avoid;
  }
  h2.section-break {
    page-break-before: always;
    break-before: page;
  }
  h3 {
    font-size: 11.2pt;
    font-weight: 700;
    color: #1E4E79;
    margin: 14px 0 6px 0;
    break-after: avoid;
    page-break-after: avoid;
  }
  h4 {
    font-size: 9.8pt;
    font-weight: 700;
    color: #2B6CB0;
    margin: 10px 0 4px 0;
    break-after: avoid;
    page-break-after: avoid;
  }

  p {
    margin: 0 0 7px 0;
    orphans: 3;
    widows: 3;
  }
  a {
    color: #2B6CB0;
    text-decoration: none;
  }

  /* Inline code & HTTP badges */
  code {
    font-family: "DejaVu Sans Mono", monospace;
    font-size: 8pt;
    background: #F1F5F9;
    color: #1A365D;
    padding: 1px 3.5px;
    border-radius: 3px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .http-badge {
    display: inline-block;
    font-family: "DejaVu Sans Mono", monospace;
    font-size: 7.4pt;
    font-weight: 700;
    padding: 1.5px 5.5px;
    border-radius: 3px;
    letter-spacing: 0.3px;
    white-space: nowrap;
    word-break: normal;
  }
  table.doc-table td:first-child:has(.http-badge) {
    white-space: nowrap;
    word-break: normal;
    width: 1%;
  }
  .http-get { background: #EBF4FF; color: #1E4E79; border: 0.5px solid #90CDF4; }
  .http-post { background: #E6F7F0; color: #1B6E4B; border: 0.5px solid #9AE6B4; }
  .http-put, .http-patch { background: #FEF5E7; color: #8A4B08; border: 0.5px solid #F6AD55; }
  .http-delete { background: #FDE8E8; color: #9B1C1C; border: 0.5px solid #FEB2B2; }

  /* Lists */
  ul.doc-list, ol.doc-olist {
    margin: 3px 0 8px 0;
    padding-left: 18px;
  }
  ul.doc-list li, ol.doc-olist li {
    margin-bottom: 3px;
  }
  li.sub-item {
    margin-left: 14px;
    list-style-type: circle;
  }

  /* Tables */
  table.doc-table {
    width: 100%;
    border-collapse: collapse;
    margin: 7px 0 11px 0;
    font-size: 8pt;
    line-height: 1.35;
    table-layout: auto;
  }
  table.doc-table.table-dense {
    font-size: 7.4pt;
  }
  table.doc-table thead {
    display: table-header-group;
  }
  table.doc-table tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  table.doc-table th {
    background: #0F2942;
    color: #FFFFFF;
    font-weight: 700;
    text-align: left;
    padding: 5.5px 7px;
    border: 0.6px solid #0F2942;
  }
  table.doc-table td {
    padding: 5px 7px;
    border: 0.6px solid #CBD5E0;
    vertical-align: top;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  table.doc-table tbody tr:nth-child(even) {
    background: #F7FAFC;
  }

  /* Code Blocks */
  .code-block {
    background: #F1F5F9;
    border: 0.8px solid #CBD5E0;
    border-left: 3.5px solid #1E4E79;
    border-radius: 4px;
    margin: 7px 0 10px 0;
    overflow: hidden;
  }
  .code-keep {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .code-lang {
    font-size: 7pt;
    font-weight: 700;
    letter-spacing: 0.6px;
    color: #4A5568;
    background: #E2E8F0;
    padding: 2.5px 8px;
  }
  .code-block pre {
    margin: 0;
    padding: 7px 9px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .code-block pre code {
    background: transparent;
    padding: 0;
    font-size: 7.5pt;
    line-height: 1.38;
    color: #1A202C;
  }

  /* Callouts */
  .callout {
    padding: 8px 11px;
    margin: 7px 0 10px 0;
    border-radius: 3px;
    font-size: 8.6pt;
    line-height: 1.42;
    break-inside: avoid;
    page-break-inside: avoid;
    border: 0.6px solid #E2E8F0;
  }
  .callout-label {
    font-weight: 700;
  }
  .callout-note, .callout-important {
    background: #EBF4FF;
    border-left: 3.5px solid #2B6CB0;
  }
  .callout-note .callout-label, .callout-important .callout-label { color: #1E4E79; }
  .callout-security {
    background: #E6F7F0;
    border-left: 3.5px solid #1B6E4B;
  }
  .callout-security .callout-label { color: #1B6E4B; }
  .callout-warning {
    background: #FEF5E7;
    border-left: 3.5px solid #8A4B08;
  }
  .callout-warning .callout-label { color: #8A4B08; }
  .callout-caution {
    background: #FDE8E8;
    border-left: 3.5px solid #9B1C1C;
  }
  .callout-caution .callout-label { color: #9B1C1C; }

  /* Diagrams */
  figure.diagram-box {
    margin: 10px 0 12px 0;
    padding: 0;
    text-align: center;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  figure.diagram-box svg {
    width: 100%;
    height: auto;
    display: block;
  }
  figure.diagram-box figcaption {
    font-size: 8.2pt;
    font-style: italic;
    color: #4A5568;
    margin-top: 4px;
  }
</style>
</head>
<body>

<section class="cover-page">
  <div>
    <div class="cover-top-band">
      <div class="cover-classification">${escapeHtml(args.classification)}</div>
      <h1 class="cover-title">${escapeHtml(args.title)}</h1>
      <p class="cover-subtitle">${escapeHtml(args.subtitle)}</p>
    </div>
    <div class="cover-accent-strip"></div>
    <div class="cover-body">
      <p class="cover-org">Free Style Code Technologies</p>
      <p class="cover-summary">${escapeHtml(args.summary)}</p>
      <table class="meta-table">
        <tr><td class="meta-key">System Name</td><td class="meta-val">PM &amp; ERP SaaS (Multi-Tenant Project Management, Invoicing &amp; ERP)</td></tr>
        <tr><td class="meta-key">Package / Release</td><td class="meta-val">pm-erp-saas v1.0.0</td></tr>
        <tr><td class="meta-key">Document Version</td><td class="meta-val">1.0</td></tr>
        <tr><td class="meta-key">Effective Date</td><td class="meta-val">December 15, 2026</td></tr>
        <tr><td class="meta-key">Publisher</td><td class="meta-val">Free Style Code Technologies</td></tr>
        <tr><td class="meta-key">Target Audience</td><td class="meta-val">${escapeHtml(args.audience)}</td></tr>
        <tr><td class="meta-key">Technology Stack</td><td class="meta-val">Node.js, TypeScript, Express 5, EJS, PostgreSQL, PM2, Nginx, PgBouncer, Cloudflare R2</td></tr>
      </table>
    </div>
  </div>
  <div class="cover-footer">
    <div class="cover-scope">
      <strong>DOCUMENT SCOPE:</strong> ${escapeHtml(args.scopeNote)}
    </div>
  </div>
</section>

<section class="toc-page">
  <div class="toc-title">Table of Contents</div>
  <ul class="toc-list">
    ${tocItemsHtml}
  </ul>
</section>

<main class="content">
  ${bodyHtml}
</main>

</body>
</html>`;
}

async function main() {
  const args = parseArgs(process.argv);
  const mdContent = fs.readFileSync(args.md, 'utf8');
  const { toc, bodyHtml } = parseMarkdownToHtml(mdContent, args.diagrams);
  const fullHtml = buildFullHtml(args, toc, bodyHtml);

  // Save the intermediate HTML (docs/tools/.build/) for inspection and previews
  if (args.htmlOut) {
    fs.mkdirSync(path.dirname(args.htmlOut), { recursive: true });
    fs.writeFileSync(args.htmlOut, fullHtml, 'utf8');
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const page = await browser.newPage();
  await page.setContent(fullHtml, { waitUntil: 'load' });

  const headerTemplate = `
    <div style="width:100%; font-family:Liberation Sans, Arial, sans-serif; font-size:7.8pt; color:#4A5568; padding:0 16mm; display:flex; justify-content:space-between; align-items:center; border-bottom:0.6px solid #CBD5E0; padding-bottom:4px; margin-top:4mm;">
      <span style="font-weight:700; color:#1E4E79;">${escapeHtml(args.headerTitle)}</span>
      <span>PM &amp; ERP SaaS v1.0.0</span>
    </div>`;

  const footerTemplate = `
    <div style="width:100%; font-family:Liberation Sans, Arial, sans-serif; font-size:7.8pt; color:#4A5568; padding:0 16mm; display:flex; justify-content:space-between; align-items:center; border-top:0.6px solid #CBD5E0; padding-top:4px; margin-bottom:4mm;">
      <span>Free Style Code Technologies  |  Technical Documentation</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>`;

  await page.pdf({
    path: args.out,
    format: 'A4',
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate,
    footerTemplate,
    margin: { top: '20mm', bottom: '20mm', left: '16mm', right: '16mm' },
    preferCSSPageSize: true,
  });

  await browser.close();
  const stats = fs.statSync(args.out);
  console.log(`Generated PDF: ${args.out} (${stats.size.toLocaleString()} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
