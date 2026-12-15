# Documentation build tools

The Markdown files in `docs/` are the source of truth. These scripts turn them into
the styled Word (`.docx`) and PDF versions next to them.

## Rebuild after editing a `.md` file

```bash
docs/tools/build.sh            # both documents, then audit
docs/tools/build.sh manual     # System_Manual only
docs/tools/build.sh api        # API_Documentation only
docs/tools/build.sh --diagrams # also re-render diagrams/*.svg to PNG first
```

`build.sh` holds the cover-page text (title, subtitle, audience, summary, scope note)
for each document. Edit it there if the cover needs to change.

Requirements: `python3` with `python-docx`, the project's `node_modules`
(`puppeteer-core`), and Google Chrome at `/usr/bin/google-chrome` (or set `CHROME_PATH`).

## Files

| File | Purpose |
|---|---|
| `build.sh` | Builds DOCX and PDF for both documents with their cover settings, then runs the audit. |
| `build_docx.py` | Markdown to Word: cover page, table of contents field, styled headings, tables, callouts, code blocks, diagrams (PNG). |
| `build_pdf.js` | Markdown to HTML to PDF with headless Chrome: cover, linked table of contents, diagrams (SVG), page header and footer. |
| `audit_docs.py` | Checks there are no emoji in any source or output, Word structure (headings, tables, images, header/footer, update-fields flag), and PDF validity and page counts. |
| `render_diagrams.js` | Renders `diagrams/*.svg` to high-resolution PNGs for the Word build. |
| `render_previews.js` | Screenshots the cover, contents, first section and a diagram/table page of each document into `.build/previews/` for a visual check, and reports elements that overflow the page width. |
| `diagrams/` | Diagram sources (`.svg`) and their PNG renders. |

## Markdown conventions the builders understand

- `#` title, `##` numbered sections, `###` subsections (these feed the table of contents).
- Pipe tables, fenced code blocks, `**bold**`, `*italic*`, `` `code` ``, links.
- `> **NOTE:** ...` or `> **SECURITY:** ...` become callout boxes.
- `<!-- DIAGRAM:diagram_name|Figure caption -->` inserts `diagrams/diagram_name.svg` (PDF) or `.png` (Word).
- Avoid wide two-column "list" tables whose cells hold long sentences: the column sizing
  can push the second column off the page. Use bullet lists instead.
- No emoji anywhere (the audit fails on them).

Intermediate HTML and previews are written to `.build/` (git-ignored).
