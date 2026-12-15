// ══════════════════════════════════════════════════════════════════════
// Small HTML builders used when writing documentation articles.
// Content is authored by us (never user input), so values are trusted.
// ══════════════════════════════════════════════════════════════════════

/** A UI element name as it appears on screen, e.g. ui('New invoice'). */
export const ui = (label: string): string => `<span class="doc-ui">${label}</span>`;

/** A menu path, e.g. path('Settings', 'Payment options'). */
export const path = (...parts: string[]): string =>
  `<span class="doc-path">${parts.map((p) => `<span class="doc-ui">${p}</span>`).join('<i class="uil uil-angle-right" aria-hidden="true"></i>')}</span>`;

/** Numbered step-by-step instructions. */
export const steps = (items: string[]): string =>
  `<ol class="doc-steps">${items.map((s) => `<li>${s}</li>`).join('')}</ol>`;

const callout = (kind: string, icon: string, label: string, html: string): string =>
  `<div class="doc-callout doc-callout-${kind}" role="note"><i class="uil uil-${icon}" aria-hidden="true"></i><div><strong>${label}</strong> ${html}</div></div>`;

export const tip = (html: string): string => callout('tip', 'lightbulb-alt', 'Tip:', html);
export const note = (html: string): string => callout('note', 'info-circle', 'Note:', html);
export const warn = (html: string): string => callout('warn', 'exclamation-triangle', 'Important:', html);

/** A simple table: first row is the header. */
export const table = (head: string[], rows: string[][]): string =>
  `<div class="doc-table-wrap"><table class="doc-table"><thead><tr>${head
    .map((h) => `<th scope="col">${h}</th>`)
    .join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;

/** Link to another documentation article ("category/slug"). */
export const doc = (ref: string, text: string): string => `<a href="/docs/${ref}">${text}</a>`;

/** A question and answer, used on FAQ pages (picked up for FAQPage structured data). */
export const qa = (question: string, answerHtml: string): string =>
  `<div class="doc-qa"><h3>${question}</h3><div class="doc-qa-answer">${answerHtml}</div></div>`;
