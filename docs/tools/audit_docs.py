#!/usr/bin/env python3
"""
Audit generated documentation (.md, .docx, .pdf, README.md) for:
1. Strict zero-emoji compliance across every text run, XML node, and HTML source.
2. DOCX structural integrity (headings, tables, images, headers/footers, updateFields).
3. PDF validity, page counts, and file sizes.
"""

import os
import re
import sys
import zipfile
import docx

TOOLS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(TOOLS, "..", ".."))
DOCS = os.path.join(ROOT, "docs")
BUILD = os.path.join(TOOLS, ".build")  # intermediate HTML written by build.sh

# Comprehensive emoji / pictograph / dingbat / variation selector pattern
EMOJI_RE = re.compile(
    "["
    "\U0001F1E0-\U0001F1FF"  # flags
    "\U0001F300-\U0001F5FF"  # symbols & pictographs
    "\U0001F600-\U0001F64F"  # emoticons
    "\U0001F680-\U0001F6FF"  # transport & map
    "\U0001F700-\U0001F77F"  # alchemical
    "\U0001F780-\U0001F7FF"  # geometric extended
    "\U0001F800-\U0001F8FF"  # arrows C
    "\U0001F900-\U0001F9FF"  # supplemental symbols
    "\U0001FA00-\U0001FAFF"  # chess / symbols ext-A
    "\U00002600-\U000026FF"  # misc symbols
    "\U00002700-\U000027BF"  # dingbats
    "\U0000FE0E-\U0000FE0F"  # variation selectors
    "\U0000200D"             # ZWJ
    "\U000023E9-\U000023FA"  # media symbols
    "\U0000231A-\U0000231B"  # watch/hourglass
    "]"
)

def check_no_emojis(label: str, text: str) -> int:
    matches = EMOJI_RE.findall(text)
    if matches:
        print(f"FAIL [EMOJI] {label}: found {len(matches)} emoji chars: {[hex(ord(c)) for c in set(matches)]}")
        return len(matches)
    print(f"PASS [NO-EMOJI] {label} (length {len(text):,} chars)")
    return 0

def audit_docx(path: str) -> int:
    errs = 0
    d = docx.Document(path)
    sec = d.sections[0]
    headings = [p.text for p in d.paragraphs if p.style and p.style.name.startswith("Heading")]
    print(
        f"DOCX {os.path.basename(path)}: size={os.path.getsize(path):,}B, "
        f"paragraphs={len(d.paragraphs)}, headings={len(headings)}, tables={len(d.tables)}, "
        f"inline_shapes={len(d.inline_shapes)}, diff_first_page={sec.different_first_page_header_footer}"
    )
    if len(d.inline_shapes) < 2:
        print(f"WARN: expected >= 2 embedded diagram images in {path}")
    # Inspect all XML entries inside zip
    all_xml = []
    with zipfile.ZipFile(path, "r") as zf:
        for name in zf.namelist():
            if name.endswith(".xml"):
                data = zf.read(name).decode("utf-8", errors="ignore")
                all_xml.append(data)
                if name == "word/settings.xml":
                    has_uf = "updateFields" in data
                    print(f"  settings.xml updateFields={has_uf}")
    errs += check_no_emojis(os.path.basename(path) + " (all XML)", "\n".join(all_xml))
    return errs

def audit_pdf(path: str) -> int:
    raw = open(path, "rb").read()
    assert raw.startswith(b"%PDF-"), f"{path} is not a valid PDF"
    # Count /Type /Page objects (not /Pages)
    pages = len(re.findall(rb"/Type\s*/Page\b(?!s)", raw))
    print(f"PDF  {os.path.basename(path)}: size={len(raw):,}B, pages={pages}, header={raw[:8].decode('ascii')}")
    if pages < 5:
        print(f"WARN: unexpectedly low page count ({pages}) in {path}")
    return 0

def main():
    total_errs = 0
    for fpath in [
        os.path.join(ROOT, "README.md"),
        os.path.join(DOCS, "API_Documentation.md"),
        os.path.join(DOCS, "System_Manual.md"),
        os.path.join(DOCS, "System_Architecture_and_Design_Blueprint.md"),
        os.path.join(BUILD, "api_doc.html"),
        os.path.join(BUILD, "system_manual.html"),
        os.path.join(BUILD, "blueprint_doc.html"),
    ]:
        with open(fpath, "r", encoding="utf-8") as f:
            total_errs += check_no_emojis(os.path.relpath(fpath, ROOT) if fpath.startswith(ROOT) else os.path.basename(fpath), f.read())

    for fname in ["API_Documentation.docx", "System_Manual.docx", "System_Architecture_and_Design_Blueprint.docx"]:
        total_errs += audit_docx(os.path.join(DOCS, fname))

    for fname in ["API_Documentation.pdf", "System_Manual.pdf", "System_Architecture_and_Design_Blueprint.pdf"]:
        total_errs += audit_pdf(os.path.join(DOCS, fname))

    if total_errs > 0:
        print(f"AUDIT FAILED with {total_errs} issues.")
        sys.exit(1)
    print("ALL AUTOMATED AUDITS PASSED.")

if __name__ == "__main__":
    main()
