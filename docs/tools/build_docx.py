#!/usr/bin/env python3
"""
Convert structured Markdown documentation into publication-grade Word (.docx)
documents with cover page, Table of Contents, running headers/footers,
styled tables with repeating headers, callout boxes, code blocks, and diagrams.
"""

import argparse
import os
import re
import sys
from typing import List, Tuple, Optional

import docx
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import qn, nsdecls
from docx.shared import Inches, Mm, Pt, RGBColor

# Brand palette
NAVY = "0F2942"
SLATE = "1E4E79"
STEEL = "2B6CB0"
TEXT_DARK = "1A202C"
TEXT_MUTED = "4A5568"
TINT_ROW = "F7FAFC"
CODE_BG = "F1F5F9"
BORDER_GRAY = "CBD5E0"
BORDER_LIGHT = "E2E8F0"

CALLOUT_STYLES = {
    "NOTE": ("2B6CB0", "EBF4FF"),
    "IMPORTANT": ("1E4E79", "EBF4FF"),
    "SECURITY": ("1B6E4B", "E6F7F0"),
    "WARNING": ("8A4B08", "FEF5E7"),
    "CAUTION": ("9B1C1C", "FDE8E8"),
}

RGB_NAVY = RGBColor(0x0F, 0x29, 0x42)
RGB_SLATE = RGBColor(0x1E, 0x4E, 0x79)
RGB_STEEL = RGBColor(0x2B, 0x6C, 0xB0)
RGB_DARK = RGBColor(0x1A, 0x20, 0x2C)
RGB_MUTED = RGBColor(0x4A, 0x55, 0x68)
RGB_WHITE = RGBColor(0xFF, 0xFF, 0xFF)
RGB_CODE = RGBColor(0x1A, 0x36, 0x5D)

USABLE_WIDTH_MM = 174.0  # A4 (210mm) - 18mm left - 18mm right


def set_cell_shading(cell, hex_color: str):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{hex_color}"/>')
    tcPr.append(shd)


def set_cell_margins(cell, top=80, bottom=80, left=110, right=110):
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = OxmlElement("w:tcMar")
    for side, val in [("top", top), ("bottom", bottom), ("left", left), ("right", right)]:
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tcMar.append(node)
    tcPr.append(tcMar)


def set_cell_borders(cell, top=None, bottom=None, left=None, right=None):
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = OxmlElement("w:tcBorders")
    for side, spec in [("top", top), ("bottom", bottom), ("left", left), ("right", right)]:
        if spec is None:
            continue
        el = OxmlElement(f"w:{side}")
        val, sz, color = spec
        el.set(qn("w:val"), val)
        if sz is not None:
            el.set(qn("w:sz"), str(sz))
        if color is not None:
            el.set(qn("w:color"), color)
        el.set(qn("w:space"), "0")
        tcBorders.append(el)
    tcPr.append(tcBorders)


def set_table_borders(table, color=BORDER_GRAY, sz=4):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        f'<w:top w:val="single" w:sz="{sz}" w:space="0" w:color="{color}"/>'
        f'<w:bottom w:val="single" w:sz="{sz}" w:space="0" w:color="{color}"/>'
        f'<w:left w:val="none"/>'
        f'<w:right w:val="none"/>'
        f'<w:insideH w:val="single" w:sz="{sz}" w:space="0" w:color="{BORDER_LIGHT}"/>'
        f'<w:insideV w:val="single" w:sz="{sz}" w:space="0" w:color="{BORDER_LIGHT}"/>'
        f"</w:tblBorders>"
    )
    tblPr.append(borders)


def remove_table_borders(table):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        f'<w:top w:val="none"/><w:bottom w:val="none"/>'
        f'<w:left w:val="none"/><w:right w:val="none"/>'
        f'<w:insideH w:val="none"/><w:insideV w:val="none"/>'
        f"</w:tblBorders>"
    )
    tblPr.append(borders)


def set_row_cant_split(row):
    trPr = row._tr.get_or_add_trPr()
    trPr.append(OxmlElement("w:cantSplit"))


def set_row_header(row):
    trPr = row._tr.get_or_add_trPr()
    trPr.append(OxmlElement("w:tblHeader"))


def set_paragraph_bottom_border(p, color=SLATE, sz=10):
    pPr = p._p.get_or_add_pPr()
    pBdr = parse_xml(
        f'<w:pBdr {nsdecls("w")}>'
        f'<w:bottom w:val="single" w:sz="{sz}" w:space="4" w:color="{color}"/>'
        f"</w:pBdr>"
    )
    pPr.append(pBdr)


def add_field(paragraph, field_text: str, font_size=8.5, color=RGB_MUTED):
    run = paragraph.add_run()
    run.font.name = "Liberation Sans"
    run.font.size = Pt(font_size)
    run.font.color.rgb = color
    fldChar1 = OxmlElement("w:fldChar")
    fldChar1.set(qn("w:fldCharType"), "begin")
    instrText = OxmlElement("w:instrText")
    instrText.set(qn("xml:space"), "preserve")
    instrText.text = f" {field_text} "
    fldChar2 = OxmlElement("w:fldChar")
    fldChar2.set(qn("w:fldCharType"), "separate")
    fldChar3 = OxmlElement("w:fldChar")
    fldChar3.set(qn("w:fldCharType"), "end")
    run._r.append(fldChar1)
    run._r.append(instrText)
    run._r.append(fldChar2)
    run._r.append(fldChar3)


def enable_update_fields_on_open(doc):
    settings = doc.settings.element
    update_el = OxmlElement("w:updateFields")
    update_el.set(qn("w:val"), "true")
    settings.append(update_el)


INLINE_TOKEN_RE = re.compile(
    r"(\*\*(?:`[^`]+`|[^*])+\*\*|`[^`]+`|\*[^*\n]+\*|\[[^\]]+\]\([^)]+\))"
)


def add_formatted_runs(p, text: str, base_size=9.5, base_color=RGB_DARK, base_bold=False):
    # Clean escaped pipes from markdown tables
    text = text.replace("\\|", "|")
    pos = 0
    for m in INLINE_TOKEN_RE.finditer(text):
        if m.start() > pos:
            r = p.add_run(text[pos : m.start()])
            r.font.name = "Liberation Sans"
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
            if base_bold:
                r.bold = True
        tok = m.group(0)
        if tok.startswith("`") and tok.endswith("`"):
            code_txt = tok[1:-1]
            r = p.add_run(code_txt)
            r.font.name = "DejaVu Sans Mono"
            r.font.size = Pt(max(7.5, base_size - 1.0))
            r.font.color.rgb = RGB_CODE
            if base_bold:
                r.bold = True
        elif tok.startswith("**") and tok.endswith("**"):
            inner = tok[2:-2]
            add_formatted_runs(p, inner, base_size=base_size, base_color=base_color, base_bold=True)
        elif tok.startswith("*") and tok.endswith("*"):
            r = p.add_run(tok[1:-1])
            r.font.name = "Liberation Sans"
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
            r.italic = True
            if base_bold:
                r.bold = True
        elif tok.startswith("["):
            lm = re.match(r"\[([^\]]+)\]\(([^)]+)\)", tok)
            if lm:
                label, url = lm.group(1), lm.group(2)
                r = p.add_run(label)
                r.font.name = "Liberation Sans"
                r.font.size = Pt(base_size)
                r.font.color.rgb = RGB_STEEL
                r.underline = True
                if base_bold:
                    r.bold = True
        pos = m.end()
    if pos < len(text):
        r = p.add_run(text[pos:])
        r.font.name = "Liberation Sans"
        r.font.size = Pt(base_size)
        r.font.color.rgb = base_color
        if base_bold:
            r.bold = True


def split_md_table_row(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    # Split on unescaped pipes
    cells = re.split(r"(?<!\\)\|", s)
    return [c.strip() for c in cells]


def is_separator_row(line: str) -> bool:
    cells = split_md_table_row(line)
    if not cells:
        return False
    return all(re.match(r"^:?-{2,}:?$", c) for c in cells)


def compute_col_widths(headers: List[str], rows: List[List[str]]) -> List[float]:
    ncols = len(headers)
    if ncols == 1:
        return [USABLE_WIDTH_MM]
    # Score each column by typical text length (capped to prevent extreme skew)
    weights = []
    for col in range(ncols):
        h_len = len(re.sub(r"[`*]", "", headers[col]))
        sample_lens = [h_len]
        for r in rows[:30]:
            if col < len(r):
                clean = re.sub(r"[`*]", "", r[col])
                sample_lens.append(min(len(clean), 75))
        sample_lens.sort()
        p75 = sample_lens[int(0.75 * (len(sample_lens) - 1))]
        w = max(10, min(60, (h_len * 0.4 + p75 * 0.6)))
        # Keep narrow method / status / code columns compact
        hl = headers[col].strip().lower()
        if hl in ("method", "http", "code", "status", "type", "required", "boot run?", "boot"):
            w = min(w, 16)
        elif hl in ("path", "endpoint", "route", "url", "cron", "schedule"):
            w = max(w, 28)
        elif hl in ("description", "details", "parameters", "purpose", "notes", "response", "fields"):
            w = max(w, 34)
        weights.append(w)
    total = sum(weights)
    widths = [round((w / total) * USABLE_WIDTH_MM, 2) for w in weights]
    # Enforce minimum column width of 16mm (or 14mm if many columns)
    min_w = 13.0 if ncols >= 6 else 16.0
    for i in range(ncols):
        if widths[i] < min_w:
            widths[i] = min_w
    scale = USABLE_WIDTH_MM / sum(widths)
    return [round(w * scale, 2) for w in widths]


def add_cover_page(doc: Document, meta: dict):
    # Top Navy Banner
    banner = doc.add_table(rows=1, cols=1)
    banner.alignment = WD_TABLE_ALIGNMENT.CENTER
    banner.autofit = False
    cell = banner.cell(0, 0)
    cell.width = Mm(USABLE_WIDTH_MM)
    set_cell_shading(cell, NAVY)
    set_cell_margins(cell, top=420, bottom=420, left=320, right=320)
    remove_table_borders(banner)

    p0 = cell.paragraphs[0]
    p0.paragraph_format.space_before = Pt(0)
    p0.paragraph_format.space_after = Pt(10)
    r0 = p0.add_run(meta["classification"].upper())
    r0.font.name = "Liberation Sans"
    r0.font.size = Pt(9.5)
    r0.font.bold = True
    r0.font.color.rgb = RGBColor(0x90, 0xCD, 0xF4)

    p1 = cell.add_paragraph()
    p1.paragraph_format.space_before = Pt(0)
    p1.paragraph_format.space_after = Pt(10)
    r1 = p1.add_run(meta["title"])
    r1.font.name = "Liberation Sans"
    r1.font.size = Pt(24)
    r1.font.bold = True
    r1.font.color.rgb = RGB_WHITE

    p2 = cell.add_paragraph()
    p2.paragraph_format.space_before = Pt(0)
    p2.paragraph_format.space_after = Pt(0)
    r2 = p2.add_run(meta["subtitle"])
    r2.font.name = "Liberation Sans"
    r2.font.size = Pt(11.5)
    r2.font.color.rgb = RGBColor(0xE2, 0xE8, 0xF0)

    # Accent bar
    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_before = Pt(16)
    spacer.paragraph_format.space_after = Pt(8)
    r_org = spacer.add_run(meta["org"])
    r_org.font.name = "Liberation Sans"
    r_org.font.size = Pt(13)
    r_org.font.bold = True
    r_org.font.color.rgb = RGB_SLATE

    p_desc = doc.add_paragraph()
    p_desc.paragraph_format.space_before = Pt(2)
    p_desc.paragraph_format.space_after = Pt(18)
    p_desc.paragraph_format.line_spacing = 1.25
    r_desc = p_desc.add_run(meta["summary"])
    r_desc.font.name = "Liberation Sans"
    r_desc.font.size = Pt(10.5)
    r_desc.font.color.rgb = RGB_DARK

    # Metadata Grid
    meta_rows = [
        ("System Name", "PM & ERP SaaS (Multi-Tenant Project Management, Invoicing & ERP)"),
        ("Package / Release", "pm-erp-saas v1.0.0"),
        ("Document Version", "1.0"),
        ("Effective Date", "December 15, 2026"),
        ("Publisher", "Free Style Code Technologies"),
        ("Target Audience", meta["audience"]),
        ("Technology Stack", "Node.js, TypeScript, Express 5, EJS, PostgreSQL, PM2, Nginx, PgBouncer, Cloudflare R2"),
    ]
    tbl = doc.add_table(rows=len(meta_rows), cols=2)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    set_table_borders(tbl, color=BORDER_GRAY, sz=4)
    col_w = [48.0, USABLE_WIDTH_MM - 48.0]
    for idx, (k, v) in enumerate(meta_rows):
        row = tbl.rows[idx]
        set_row_cant_split(row)
        c0, c1 = row.cells[0], row.cells[1]
        c0.width = Mm(col_w[0])
        c1.width = Mm(col_w[1])
        set_cell_shading(c0, TINT_ROW)
        set_cell_shading(c1, "FFFFFF" if idx % 2 == 0 else "FAFCFF")
        set_cell_margins(c0, top=90, bottom=90, left=130, right=110)
        set_cell_margins(c1, top=90, bottom=90, left=130, right=110)
        p_k = c0.paragraphs[0]
        p_k.paragraph_format.space_before = Pt(0)
        p_k.paragraph_format.space_after = Pt(0)
        rk = p_k.add_run(k)
        rk.font.name = "Liberation Sans"
        rk.font.size = Pt(9.5)
        rk.font.bold = True
        rk.font.color.rgb = RGB_NAVY

        p_v = c1.paragraphs[0]
        p_v.paragraph_format.space_before = Pt(0)
        p_v.paragraph_format.space_after = Pt(0)
        rv = p_v.add_run(v)
        rv.font.name = "Liberation Sans"
        rv.font.size = Pt(9.5)
        rv.font.color.rgb = RGB_DARK

    # Bottom Scope Notice
    p_gap = doc.add_paragraph()
    p_gap.paragraph_format.space_before = Pt(44)
    p_gap.paragraph_format.space_after = Pt(6)

    notice = doc.add_table(rows=1, cols=1)
    notice.alignment = WD_TABLE_ALIGNMENT.CENTER
    notice.autofit = False
    nc = notice.cell(0, 0)
    nc.width = Mm(USABLE_WIDTH_MM)
    set_cell_shading(nc, "F8FAFC")
    set_cell_margins(nc, top=140, bottom=140, left=180, right=160)
    set_cell_borders(
        nc,
        top=("single", 4, BORDER_LIGHT),
        bottom=("single", 4, BORDER_LIGHT),
        right=("single", 4, BORDER_LIGHT),
        left=("single", 24, SLATE),
    )
    np = nc.paragraphs[0]
    np.paragraph_format.space_before = Pt(0)
    np.paragraph_format.space_after = Pt(0)
    np.paragraph_format.line_spacing = 1.2
    rn_lbl = np.add_run("DOCUMENT SCOPE: ")
    rn_lbl.font.name = "Liberation Sans"
    rn_lbl.font.size = Pt(8.5)
    rn_lbl.font.bold = True
    rn_lbl.font.color.rgb = RGB_NAVY
    rn_txt = np.add_run(meta["scope_note"])
    rn_txt.font.name = "Liberation Sans"
    rn_txt.font.size = Pt(8.5)
    rn_txt.font.color.rgb = RGB_MUTED

    doc.add_page_break()


def add_toc_page(doc: Document, sections: List[Tuple[int, str]]):
    p_h = doc.add_paragraph()
    p_h.paragraph_format.space_before = Pt(0)
    p_h.paragraph_format.space_after = Pt(8)
    set_paragraph_bottom_border(p_h, color=NAVY, sz=12)
    r = p_h.add_run("Table of Contents")
    r.font.name = "Liberation Sans"
    r.font.size = Pt(16)
    r.font.bold = True
    r.font.color.rgb = RGB_NAVY

    p_hint = doc.add_paragraph()
    p_hint.paragraph_format.space_before = Pt(2)
    p_hint.paragraph_format.space_after = Pt(8)
    rh = p_hint.add_run(
        "In Microsoft Word, right-click the Table of Contents field below and select 'Update Field' "
        "(or accept the automatic field update prompt on open) to refresh page numbers."
    )
    rh.font.name = "Liberation Sans"
    rh.font.size = Pt(8.5)
    rh.italic = True
    rh.font.color.rgb = RGB_MUTED

    # Native Word TOC field
    p_toc = doc.add_paragraph()
    p_toc.paragraph_format.space_before = Pt(2)
    p_toc.paragraph_format.space_after = Pt(12)
    add_field(p_toc, 'TOC \\o "1-3" \\h \\z \\u', font_size=9.5, color=RGB_SLATE)

    # Structured section index table (always visible immediately in any viewer)
    h1_items = [title for lvl, title in sections if lvl == 1]
    if h1_items:
        p_ov = doc.add_paragraph()
        p_ov.paragraph_format.space_before = Pt(8)
        p_ov.paragraph_format.space_after = Pt(6)
        rov = p_ov.add_run("Section Index")
        rov.font.name = "Liberation Sans"
        rov.font.size = Pt(11.5)
        rov.font.bold = True
        rov.font.color.rgb = RGB_SLATE

        tbl = doc.add_table(rows=len(h1_items) + 1, cols=2)
        tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
        tbl.autofit = False
        set_table_borders(tbl, color=BORDER_GRAY, sz=4)
        w0, w1 = 22.0, USABLE_WIDTH_MM - 22.0
        hdr = tbl.rows[0]
        set_row_header(hdr)
        set_row_cant_split(hdr)
        for ci, (lbl, cw) in enumerate([("No.", w0), ("Section Title", w1)]):
            c = hdr.cells[ci]
            c.width = Mm(cw)
            set_cell_shading(c, NAVY)
            set_cell_margins(c, top=70, bottom=70, left=100, right=100)
            p = c.paragraphs[0]
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            rt = p.add_run(lbl)
            rt.font.name = "Liberation Sans"
            rt.font.size = Pt(8.8)
            rt.font.bold = True
            rt.font.color.rgb = RGB_WHITE

        for idx, title in enumerate(h1_items, start=1):
            row = tbl.rows[idx]
            set_row_cant_split(row)
            bg = "FFFFFF" if idx % 2 == 1 else TINT_ROW
            plain_title = title.replace("`", "")
            m_num = re.match(r"^(\d+\.|Appendix[^:]*:?)\s*(.*)$", plain_title)
            if m_num:
                num_str = m_num.group(1).rstrip(":")
                clean_title = m_num.group(2)
            else:
                num_str = str(idx)
                clean_title = plain_title
            for ci, (val, cw, bold_flag) in enumerate([(num_str, w0, True), (clean_title, w1, False)]):
                c = row.cells[ci]
                c.width = Mm(cw)
                set_cell_shading(c, bg)
                set_cell_margins(c, top=55, bottom=55, left=100, right=100)
                p = c.paragraphs[0]
                p.paragraph_format.space_before = Pt(0)
                p.paragraph_format.space_after = Pt(0)
                rt = p.add_run(val)
                rt.font.name = "Liberation Sans"
                rt.font.size = Pt(9.0)
                rt.font.bold = bold_flag
                rt.font.color.rgb = RGB_NAVY if bold_flag else RGB_DARK

    doc.add_page_break()


def configure_headers_and_footers(doc: Document, title: str):
    sec = doc.sections[0]
    sec.different_first_page_header_footer = True

    # Header (pages 2+)
    header = sec.header
    hp = header.paragraphs[0]
    hp.paragraph_format.space_before = Pt(0)
    hp.paragraph_format.space_after = Pt(0)
    htbl = header.add_table(rows=1, cols=2, width=Mm(USABLE_WIDTH_MM))
    htbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    htbl.autofit = False
    remove_table_borders(htbl)
    hc0, hc1 = htbl.rows[0].cells[0], htbl.rows[0].cells[1]
    hc0.width = Mm(USABLE_WIDTH_MM * 0.68)
    hc1.width = Mm(USABLE_WIDTH_MM * 0.32)
    set_cell_borders(hc0, bottom=("single", 4, BORDER_GRAY))
    set_cell_borders(hc1, bottom=("single", 4, BORDER_GRAY))
    set_cell_margins(hc0, top=0, bottom=50, left=0, right=60)
    set_cell_margins(hc1, top=0, bottom=50, left=60, right=0)

    p_hl = hc0.paragraphs[0]
    p_hl.paragraph_format.space_after = Pt(0)
    r_hl = p_hl.add_run(title)
    r_hl.font.name = "Liberation Sans"
    r_hl.font.size = Pt(8.2)
    r_hl.font.bold = True
    r_hl.font.color.rgb = RGB_SLATE

    p_hr = hc1.paragraphs[0]
    p_hr.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    p_hr.paragraph_format.space_after = Pt(0)
    r_hr = p_hr.add_run("PM & ERP SaaS v1.0.0")
    r_hr.font.name = "Liberation Sans"
    r_hr.font.size = Pt(8.2)
    r_hr.font.color.rgb = RGB_MUTED

    # Remove empty initial header paragraph spacing
    hp._element.getparent().remove(hp._element)

    # Footer (pages 2+)
    footer = sec.footer
    fp = footer.paragraphs[0]
    ftbl = footer.add_table(rows=1, cols=2, width=Mm(USABLE_WIDTH_MM))
    ftbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    ftbl.autofit = False
    remove_table_borders(ftbl)
    fc0, fc1 = ftbl.rows[0].cells[0], ftbl.rows[0].cells[1]
    fc0.width = Mm(USABLE_WIDTH_MM * 0.65)
    fc1.width = Mm(USABLE_WIDTH_MM * 0.35)
    set_cell_borders(fc0, top=("single", 4, BORDER_GRAY))
    set_cell_borders(fc1, top=("single", 4, BORDER_GRAY))
    set_cell_margins(fc0, top=60, bottom=0, left=0, right=60)
    set_cell_margins(fc1, top=60, bottom=0, left=60, right=0)

    p_fl = fc0.paragraphs[0]
    p_fl.paragraph_format.space_after = Pt(0)
    r_fl = p_fl.add_run("Free Style Code Technologies  |  Technical Documentation")
    r_fl.font.name = "Liberation Sans"
    r_fl.font.size = Pt(8.2)
    r_fl.font.color.rgb = RGB_MUTED

    p_fr = fc1.paragraphs[0]
    p_fr.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    p_fr.paragraph_format.space_after = Pt(0)
    r_pg1 = p_fr.add_run("Page ")
    r_pg1.font.name = "Liberation Sans"
    r_pg1.font.size = Pt(8.2)
    r_pg1.font.color.rgb = RGB_MUTED
    add_field(p_fr, "PAGE", font_size=8.2, color=RGB_MUTED)
    r_pg2 = p_fr.add_run(" of ")
    r_pg2.font.name = "Liberation Sans"
    r_pg2.font.size = Pt(8.2)
    r_pg2.font.color.rgb = RGB_MUTED
    add_field(p_fr, "NUMPAGES", font_size=8.2, color=RGB_MUTED)

    fp._element.getparent().remove(fp._element)


def add_callout(doc: Document, lines: List[str]):
    raw = " ".join(l.strip() for l in lines).strip()
    kind = "NOTE"
    body = raw
    m = re.match(r"^\*\*(NOTE|IMPORTANT|SECURITY|WARNING|CAUTION):?\*\*\s*(.*)$", raw, re.IGNORECASE)
    if m:
        kind = m.group(1).upper()
        body = m.group(2)
    border_col, bg_col = CALLOUT_STYLES.get(kind, ("2B6CB0", "EBF4FF"))

    tbl = doc.add_table(rows=1, cols=1)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    cell = tbl.cell(0, 0)
    cell.width = Mm(USABLE_WIDTH_MM)
    set_cell_shading(cell, bg_col)
    set_cell_margins(cell, top=95, bottom=95, left=160, right=140)
    set_cell_borders(
        cell,
        top=("single", 4, BORDER_LIGHT),
        bottom=("single", 4, BORDER_LIGHT),
        right=("single", 4, BORDER_LIGHT),
        left=("single", 24, border_col),
    )
    set_row_cant_split(tbl.rows[0])

    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.18
    rl = p.add_run(f"{kind}: ")
    rl.font.name = "Liberation Sans"
    rl.font.size = Pt(9.0)
    rl.font.bold = True
    rl.font.color.rgb = RGBColor.from_string(border_col)
    add_formatted_runs(p, body, base_size=9.0, base_color=RGB_DARK)

    # Small gap after box
    sp = doc.add_paragraph()
    sp.paragraph_format.space_before = Pt(0)
    sp.paragraph_format.space_after = Pt(4)


def add_code_block(doc: Document, lang: str, lines: List[str]):
    tbl = doc.add_table(rows=1, cols=1)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    cell = tbl.cell(0, 0)
    cell.width = Mm(USABLE_WIDTH_MM)
    set_cell_shading(cell, CODE_BG)
    set_cell_margins(cell, top=85, bottom=85, left=130, right=110)
    set_cell_borders(
        cell,
        top=("single", 4, BORDER_GRAY),
        bottom=("single", 4, BORDER_GRAY),
        right=("single", 4, BORDER_GRAY),
        left=("single", 18, SLATE),
    )
    if len(lines) <= 24:
        set_row_cant_split(tbl.rows[0])

    first_p = cell.paragraphs[0]
    first_p.paragraph_format.space_before = Pt(0)
    first_p.paragraph_format.space_after = Pt(0)
    first_p.paragraph_format.line_spacing = 1.08

    if lang:
        rl = first_p.add_run(lang.upper())
        rl.font.name = "Liberation Sans"
        rl.font.size = Pt(7.2)
        rl.font.bold = True
        rl.font.color.rgb = RGB_MUTED
        first_p.paragraph_format.space_after = Pt(3)
        p_code = cell.add_paragraph()
        p_code.paragraph_format.space_before = Pt(0)
        p_code.paragraph_format.space_after = Pt(0)
        p_code.paragraph_format.line_spacing = 1.08
    else:
        p_code = first_p

    code_text = "\n".join(lines)
    rc = p_code.add_run(code_text)
    rc.font.name = "DejaVu Sans Mono"
    rc.font.size = Pt(7.8)
    rc.font.color.rgb = RGB_DARK

    sp = doc.add_paragraph()
    sp.paragraph_format.space_before = Pt(0)
    sp.paragraph_format.space_after = Pt(4)


def add_md_table(doc: Document, headers: List[str], rows: List[List[str]]):
    ncols = len(headers)
    widths = compute_col_widths(headers, rows)
    tbl = doc.add_table(rows=len(rows) + 1, cols=ncols)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.autofit = False
    set_table_borders(tbl, color=BORDER_GRAY, sz=4)

    # Header row
    hrow = tbl.rows[0]
    set_row_header(hrow)
    set_row_cant_split(hrow)
    for ci, htext in enumerate(headers):
        cell = hrow.cells[ci]
        cell.width = Mm(widths[ci])
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        set_cell_shading(cell, NAVY)
        set_cell_margins(cell, top=70, bottom=70, left=80, right=80)
        p = cell.paragraphs[0]
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.1
        add_formatted_runs(p, htext, base_size=8.3, base_color=RGB_WHITE, base_bold=True)

    # Data rows
    font_sz = 8.0 if ncols >= 5 else 8.4
    for ri, rdata in enumerate(rows):
        row = tbl.rows[ri + 1]
        set_row_cant_split(row)
        bg = "FFFFFF" if ri % 2 == 0 else TINT_ROW
        for ci in range(ncols):
            val = rdata[ci] if ci < len(rdata) else ""
            cell = row.cells[ci]
            cell.width = Mm(widths[ci])
            cell.vertical_alignment = WD_ALIGN_VERTICAL.TOP
            set_cell_shading(cell, bg)
            set_cell_margins(cell, top=55, bottom=55, left=80, right=80)
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.12
            add_formatted_runs(p, val, base_size=font_sz, base_color=RGB_DARK)

    sp = doc.add_paragraph()
    sp.paragraph_format.space_before = Pt(0)
    sp.paragraph_format.space_after = Pt(5)


def add_diagram(doc: Document, diagrams_dir: str, name: str, caption: str):
    png_path = os.path.join(diagrams_dir, f"{name}.png")
    if not os.path.exists(png_path):
        print(f"WARNING: diagram PNG not found: {png_path}", file=sys.stderr)
        return
    p_img = doc.add_paragraph()
    p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_img.paragraph_format.space_before = Pt(6)
    p_img.paragraph_format.space_after = Pt(3)
    p_img.paragraph_format.keep_with_next = True
    run = p_img.add_run()
    run.add_picture(png_path, width=Mm(USABLE_WIDTH_MM - 2.0))

    if caption:
        p_cap = doc.add_paragraph()
        p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_cap.paragraph_format.space_before = Pt(0)
        p_cap.paragraph_format.space_after = Pt(8)
        rc = p_cap.add_run(caption)
        rc.font.name = "Liberation Sans"
        rc.font.size = Pt(8.5)
        rc.italic = True
        rc.font.color.rgb = RGB_MUTED


def build_docx(md_path: str, out_path: str, diagrams_dir: str, meta: dict):
    with open(md_path, "r", encoding="utf-8") as f:
        raw_lines = f.read().splitlines()

    # Collect headings for TOC overview (skip top-level `# ` document title)
    sections: List[Tuple[int, str]] = []
    in_code = False
    for line in raw_lines:
        if line.strip().startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        if line.startswith("## "):
            sections.append((1, line[3:].strip()))
        elif line.startswith("### "):
            sections.append((2, line[4:].strip()))

    doc = Document()
    enable_update_fields_on_open(doc)

    # Page geometry: A4
    sec = doc.sections[0]
    sec.page_width = Mm(210)
    sec.page_height = Mm(297)
    sec.top_margin = Mm(20)
    sec.bottom_margin = Mm(20)
    sec.left_margin = Mm(18)
    sec.right_margin = Mm(18)
    sec.header_distance = Mm(10)
    sec.footer_distance = Mm(10)

    # Configure base styles
    normal = doc.styles["Normal"]
    normal.font.name = "Liberation Sans"
    normal.font.size = Pt(9.5)
    normal.font.color.rgb = RGB_DARK

    for hname, sz, col in [
        ("Heading 1", 15.5, RGB_NAVY),
        ("Heading 2", 12.0, RGB_SLATE),
        ("Heading 3", 10.5, RGB_STEEL),
    ]:
        st = doc.styles[hname]
        st.font.name = "Liberation Sans"
        st.font.size = Pt(sz)
        st.font.bold = True
        st.font.color.rgb = col

    configure_headers_and_footers(doc, meta["header_title"])
    add_cover_page(doc, meta)
    add_toc_page(doc, sections)

    # Parse Markdown body
    i = 0
    n = len(raw_lines)
    first_h1 = True

    while i < n:
        line = raw_lines[i]
        stripped = line.strip()

        # Skip blank lines
        if not stripped:
            i += 1
            continue

        # Skip top-level # Document Title (already on cover)
        if line.startswith("# ") and not line.startswith("## "):
            i += 1
            continue

        # Horizontal rules
        if stripped in ("---", "***", "___"):
            i += 1
            continue

        # Diagram directive: <!-- DIAGRAM:name|Caption -->
        dm = re.match(r"^<!--\s*DIAGRAM:([a-zA-Z0-9_-]+)\|(.*?)\s*-->$", stripped)
        if dm:
            add_diagram(doc, diagrams_dir, dm.group(1), dm.group(2).strip())
            i += 1
            continue

        # Ignore other HTML comments
        if stripped.startswith("<!--") and stripped.endswith("-->"):
            i += 1
            continue

        # Fenced code block
        if stripped.startswith("```"):
            lang = stripped[3:].strip()
            code_lines = []
            i += 1
            while i < n and not raw_lines[i].strip().startswith("```"):
                code_lines.append(raw_lines[i])
                i += 1
            if i < n:
                i += 1  # consume closing ```
            add_code_block(doc, lang, code_lines)
            continue

        # Headings
        if line.startswith("## "):
            if not first_h1:
                doc.add_page_break()
            first_h1 = False
            p = doc.add_heading(level=1)
            p.paragraph_format.space_before = Pt(4)
            p.paragraph_format.space_after = Pt(8)
            p.paragraph_format.keep_with_next = True
            set_paragraph_bottom_border(p, color=SLATE, sz=10)
            r = p.add_run(line[3:].strip().replace("`", ""))
            r.font.name = "Liberation Sans"
            r.font.size = Pt(15.5)
            r.font.bold = True
            r.font.color.rgb = RGB_NAVY
            i += 1
            continue

        if line.startswith("### "):
            p = doc.add_heading(level=2)
            p.paragraph_format.space_before = Pt(12)
            p.paragraph_format.space_after = Pt(4)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(line[4:].strip().replace("`", ""))
            r.font.name = "Liberation Sans"
            r.font.size = Pt(12.0)
            r.font.bold = True
            r.font.color.rgb = RGB_SLATE
            i += 1
            continue

        if line.startswith("#### "):
            p = doc.add_heading(level=3)
            p.paragraph_format.space_before = Pt(9)
            p.paragraph_format.space_after = Pt(3)
            p.paragraph_format.keep_with_next = True
            add_formatted_runs(p, line[5:].strip(), base_size=10.3, base_color=RGB_STEEL, base_bold=True)
            i += 1
            continue

        # Callout / blockquote
        if stripped.startswith(">"):
            bq_lines = []
            while i < n and raw_lines[i].strip().startswith(">"):
                bq_lines.append(re.sub(r"^>\s?", "", raw_lines[i].strip()))
                i += 1
            add_callout(doc, bq_lines)
            continue

        # Pipe table
        if "|" in line and i + 1 < n and is_separator_row(raw_lines[i + 1]):
            headers = split_md_table_row(line)
            i += 2
            rows = []
            while i < n and "|" in raw_lines[i] and raw_lines[i].strip() != "":
                rows.append(split_md_table_row(raw_lines[i]))
                i += 1
            add_md_table(doc, headers, rows)
            continue

        # Bullet list (supports 0 or 2+ spaces indent)
        bm = re.match(r"^(\s*)[-*]\s+(.*)$", line)
        if bm:
            indent_spaces = len(bm.group(1))
            text = bm.group(2).strip()
            level = 1 if indent_spaces >= 2 else 0
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Mm(6 + level * 6)
            p.paragraph_format.first_line_indent = Mm(-3.5)
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(2.5)
            p.paragraph_format.line_spacing = 1.15
            bullet_char = "-  " if level > 0 else "\u2022  "
            rb = p.add_run(bullet_char)
            rb.font.name = "Liberation Sans"
            rb.font.size = Pt(9.2)
            rb.font.bold = True
            rb.font.color.rgb = RGB_STEEL
            add_formatted_runs(p, text, base_size=9.2, base_color=RGB_DARK)
            i += 1
            continue

        # Numbered list
        nm = re.match(r"^(\s*)(\d+)\.\s+(.*)$", line)
        if nm:
            indent_spaces = len(nm.group(1))
            num = nm.group(2)
            text = nm.group(3).strip()
            level = 1 if indent_spaces >= 2 else 0
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Mm(7 + level * 6)
            p.paragraph_format.first_line_indent = Mm(-4.5)
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(2.5)
            p.paragraph_format.line_spacing = 1.15
            rn = p.add_run(f"{num}. ")
            rn.font.name = "Liberation Sans"
            rn.font.size = Pt(9.2)
            rn.font.bold = True
            rn.font.color.rgb = RGB_SLATE
            add_formatted_runs(p, text, base_size=9.2, base_color=RGB_DARK)
            i += 1
            continue

        # Regular paragraph (merge consecutive plain text lines)
        para_lines = [stripped]
        i += 1
        while i < n:
            nxt = raw_lines[i]
            ns = nxt.strip()
            if (
                not ns
                or ns.startswith("#")
                or ns.startswith("```")
                or ns.startswith(">")
                or ns.startswith("<!--")
                or ns in ("---", "***", "___")
                or re.match(r"^\s*[-*]\s+", nxt)
                or re.match(r"^\s*\d+\.\s+", nxt)
                or ("|" in nxt and i + 1 < n and is_separator_row(raw_lines[i + 1]))
            ):
                break
            para_lines.append(ns)
            i += 1
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(5)
        p.paragraph_format.line_spacing = 1.18
        add_formatted_runs(p, " ".join(para_lines), base_size=9.5, base_color=RGB_DARK)

    doc.save(out_path)
    print(f"Generated DOCX: {out_path} ({os.path.getsize(out_path):,} bytes)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--md", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--diagrams", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--subtitle", required=True)
    parser.add_argument("--header-title", required=True)
    parser.add_argument("--classification", required=True)
    parser.add_argument("--audience", required=True)
    parser.add_argument("--summary", required=True)
    parser.add_argument("--scope-note", required=True)
    args = parser.parse_args()

    meta = {
        "title": args.title,
        "subtitle": args.subtitle,
        "header_title": args.header_title,
        "classification": args.classification,
        "org": "Free Style Code Technologies",
        "audience": args.audience,
        "summary": args.summary,
        "scope_note": args.scope_note,
    }
    build_docx(args.md, args.out, args.diagrams, meta)


if __name__ == "__main__":
    main()
