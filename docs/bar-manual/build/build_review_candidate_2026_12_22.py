"""Build unapproved offline review PDFs without touching the approved guide pair.

Requires locally installed ReportLab and pypdf. Screenshots are historic evidence
and require fresh capture and human review before any release approval.
"""
from pathlib import Path
from xml.sax.saxutils import escape
import csv
import re

import reportlab
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, PageBreak,
                                Image, KeepTogether, Table, TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(__file__).resolve().parent / "review-candidate-2026-12-22" / "pdf"
OUT.mkdir(parents=True, exist_ok=True)
REVIEW_SOURCE = OUT.parent
FONT_DIR = Path(reportlab.__file__).parent / "fonts"
for name, filename in (("Vera", "Vera.ttf"), ("Vera-Bold", "VeraBd.ttf"),
                       ("Vera-Italic", "VeraIt.ttf"), ("Vera-BoldItalic", "VeraBI.ttf")):
    pdfmetrics.registerFont(TTFont(name, str(FONT_DIR / filename)))
pdfmetrics.registerFontFamily("Vera", normal="Vera", bold="Vera-Bold",
                              italic="Vera-Italic", boldItalic="Vera-BoldItalic")
INK = colors.HexColor("#24333a")
ACCENT = colors.HexColor("#196b62")
MUTED = colors.HexColor("#53646d")
STYLES = {
    "title": ParagraphStyle("title", fontName="Vera-Bold", fontSize=25, leading=32, textColor=INK, spaceAfter=12),
    "h1": ParagraphStyle("h1", fontName="Vera-Bold", fontSize=16, leading=21, textColor=ACCENT, spaceBefore=15, spaceAfter=8, keepWithNext=True),
    "h2": ParagraphStyle("h2", fontName="Vera-Bold", fontSize=11, leading=15, textColor=INK, spaceBefore=10, spaceAfter=5, keepWithNext=True),
    "body": ParagraphStyle("body", fontName="Vera", fontSize=9.2, leading=14, textColor=INK, spaceAfter=7, splitLongWords=True),
    "small": ParagraphStyle("small", fontName="Vera", fontSize=8, leading=11, textColor=MUTED, spaceAfter=6),
    "bullet": ParagraphStyle("bullet", fontName="Vera", fontSize=9.2, leading=14, leftIndent=12, firstLineIndent=-9, textColor=INK, spaceAfter=4),
    "quickbody": ParagraphStyle("quickbody", fontName="Vera", fontSize=12, leading=18, textColor=INK, spaceAfter=10, splitLongWords=True),
    "quickhead": ParagraphStyle("quickhead", fontName="Vera-Bold", fontSize=14, leading=19, textColor=INK, spaceBefore=12, spaceAfter=6, keepWithNext=True),
    "toc": ParagraphStyle("toc", fontName="Vera", fontSize=10, leading=16, leftIndent=10, textColor=INK),
}

def inline(text):
    text = escape(text.strip().replace("\u2011", "-"))
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text

def para(text, style="body"):
    return Paragraph(inline(text), STYLES[style])

def markdown_blocks(text):
    blocks = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("### "):
            blocks.append(para(line[4:], "h2"))
        elif line.startswith("## "):
            blocks.append(para(line[3:], "h1"))
        elif line.startswith("- "):
            blocks.append(para("• " + line[2:], "bullet"))
        elif not line.startswith("# "):
            blocks.append(para(line))
    return blocks

class GuideDoc(SimpleDocTemplate):
    def __init__(self, path, label):
        super().__init__(str(path), pagesize=(210 * mm, 297 * mm),
                         leftMargin=21 * mm, rightMargin=21 * mm,
                         topMargin=23 * mm, bottomMargin=22 * mm,
                         title=label + " — unapproved review candidate",
                         author="Tsa Bonno", subject="Unapproved offline review candidate", invariant=1)
        self.label = label
        self.heading_index = 0

    def beforeDocument(self):
        self.heading_index = 0

    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph) and flowable.style.name == "h1":
            self.heading_index += 1
            key = "section-%d" % self.heading_index
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(flowable.getPlainText(), key, level=0)
            self.notify("TOCEntry", (0, flowable.getPlainText(), self.page, key))

    def page_footer(self, canvas, doc):
        w, h = doc.pagesize
        canvas.saveState()
        canvas.setStrokeColor(ACCENT)
        canvas.line(21 * mm, h - 15 * mm, w - 21 * mm, h - 15 * mm)
        canvas.setFont("Vera", 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(21 * mm, h - 12 * mm, "TSA BONNO  /  BAR")
        canvas.drawRightString(w - 21 * mm, h - 12 * mm, "REVIEW CANDIDATE  •  22 DEC 2026")
        canvas.line(21 * mm, 15 * mm, w - 21 * mm, 15 * mm)
        canvas.drawString(21 * mm, 10 * mm, "Unapproved • verify against current Bar build")
        canvas.drawRightString(w - 21 * mm, 10 * mm, str(doc.page))
        canvas.restoreState()

def sections(text):
    matches = list(re.finditer(r"(?m)^#{2,3} (.+)\s*$", text))
    return {m.group(1).strip(): text[m.end():matches[i+1].start() if i+1 < len(matches) else len(text)].strip()
            for i, m in enumerate(matches)}

def manual():
    source = (ROOT / "manuscript.md").read_text(encoding="utf-8")
    # The old general manuscript includes cloud-mode and peer-sync workflows.
    # Start with the separately reviewed local-only text and append only the
    # subsequent local Bar guidance. The canonical source remains unchanged.
    first = (REVIEW_SOURCE / "local-manual-review.md").read_text(encoding="utf-8")
    tail = source[source.index("## Local Bar · owner recovery guidance"):]
    tail = tail.replace("Activation needs verified fencing and reconciliation.",
                        "The replacement stays isolated until authorised checks confirm the old computer cannot trade and the records are reconciled.")
    story = [para("Tsa Bonno Bar", "title"), para("Customer Manual", "title"),
             para("Offline review candidate · 22 December 2026", "h2"),
             para("This candidate has not been approved. Review all instructions and screenshots against the current application before release.", "small"),
             Spacer(1, 12), para("Contents", "h1")]
    toc = TableOfContents()
    toc.levelStyles = [STYLES["toc"]]
    story.extend([toc, PageBreak()])
    story.extend(markdown_blocks(first + "\n\n" + tail))
    story.extend([PageBreak(), para("Historic illustration review", "h1"),
                  para("These fictional screenshots were captured for version 1.5.7. They are provided for layout review and must be checked against the current build before approval.", "small")])
    with (ROOT / "screenshots.csv").open(encoding="utf-8-sig", newline="") as f:
        shots = list(csv.DictReader(f))
    for shot in shots[:11]:
        path = ROOT / "assets" / "screenshots" / "annotated" / shot["Annotated file"]
        if not path.is_file():
            raise FileNotFoundError(path)
        w, h = ImageReader(str(path)).getSize()
        scale = min(165 * mm / w, 104 * mm / h)
        story.append(KeepTogether([Image(str(path), width=w * scale, height=h * scale),
                                 para(shot["ID"] + " · " + shot["Caption"], "small"), Spacer(1, 10)]))
    path = OUT / "Tsa-Bonno-Bar-Customer-Manual-CANDIDATE.pdf"
    doc = GuideDoc(path, "Customer Manual")
    doc.multiBuild(story, onFirstPage=doc.page_footer, onLaterPages=doc.page_footer)
    return path

def quick():
    source = (REVIEW_SOURCE / "local-quick-review.md").read_text(encoding="utf-8")
    s = sections(source)
    groups = [
        ("Opening", ["Opening"]),
        ("Saved receipt printing", ["Saved receipt printing"]),
        ("Product and stock review", ["Product and stock review"]),
        ("Urgent recovery", ["Urgent recovery"]),
        ("Recovery and owner briefing", ["Lost Main Server PC", "Owner sales briefing"]),
    ]
    story = []
    for index, (title, keys) in enumerate(groups):
        if index:
            story.append(PageBreak())
        story.extend([para("Tsa Bonno Bar · Quick Start", "title"),
                      para(f"{index + 1} · {title}", "h1"),
                      para("Unapproved review candidate · 22 December 2026", "small")])
        for key in keys:
            if key not in s:
                raise ValueError("Missing source section: " + key)
            story.extend([para(re.sub(r"^Page \d+ — ", "", key), "quickhead")])
            for line in s[key].splitlines():
                if line.strip():
                    story.append(para(line.strip(), "quickbody"))
    path = OUT / "Tsa-Bonno-Bar-Quick-Start-CANDIDATE.pdf"
    doc = GuideDoc(path, "Quick Start")
    doc.build(story, onFirstPage=doc.page_footer, onLaterPages=doc.page_footer)
    return path

if __name__ == "__main__":
    for path in (manual(), quick()):
        reader = PdfReader(path)
        print(path.name, "pages", len(reader.pages), "encrypted", reader.is_encrypted,
              "outlines", len(reader.outline), "bytes", path.stat().st_size)
        if reader.is_encrypted or not reader.pages or not reader.pages[0].extract_text():
            raise RuntimeError("Candidate PDF failed structural checks")
