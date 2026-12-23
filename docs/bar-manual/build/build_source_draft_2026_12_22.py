"""Build unapproved, local-only review PDFs from the Bar manuscripts.

The local review baseline excludes superseded cloud workflows. Current local
manuscript sections are appended for editorial review. Nothing is promoted.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
from pathlib import Path
import re
import tempfile
from xml.sax.saxutils import escape

import reportlab
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"
DRAFT_ROOT = ROOT.parents[1] / ".tmp" / "bar-guide-source-draft-2026-12-22"
BASELINE = BUILD / "review-candidate-2026-12-22"
MANUAL_ANCHOR = "## Local Bar · owner recovery guidance"
QUICK_ANCHOR = "## Local Bar · interrupted tab addition"
NAMES = {"manual": "Tsa-Bonno-Bar-Customer-Manual-DRAFT.pdf", "quick": "Tsa-Bonno-Bar-Quick-Start-DRAFT.pdf"}


def checked_output(path: Path) -> Path:
    """Only permit outputs beneath the dedicated draft directory, including via symlinks."""
    resolved = Path(path).resolve()
    allowed = ROOT.parents[1].resolve() / ".tmp" / DRAFT_ROOT.name
    if not resolved.is_relative_to(allowed):
        raise ValueError(f"Draft output must be inside {allowed}")
    return resolved


def output_file(directory: Path, kind: str) -> Path:
    directory = checked_output(directory)
    path = directory / NAMES[kind]
    if path.is_symlink() or path.resolve().parent != directory:
        raise ValueError("Draft output cannot be a redirected file")
    return path


def current_local_text(kind: str) -> tuple[str, str]:
    name = "manuscript.md" if kind == "manual" else "quick-start-manuscript.md"
    baseline = "local-manual-review.md" if kind == "manual" else "local-quick-review.md"
    anchor = MANUAL_ANCHOR if kind == "manual" else QUICK_ANCHOR
    source = (ROOT / name).read_text(encoding="utf-8-sig")
    if source.count(anchor) != 1:
        raise ValueError(f"Expected exactly one {anchor!r} in {name}")
    return (BASELINE / baseline).read_text(encoding="utf-8-sig"), source[source.index(anchor):]


def setup_styles():
    font_dir = Path(reportlab.__file__).parent / "fonts"
    for name, file in (("DraftVera", "Vera.ttf"), ("DraftVeraBold", "VeraBd.ttf"),
                       ("DraftVeraItalic", "VeraIt.ttf"), ("DraftVeraBI", "VeraBI.ttf")):
        pdfmetrics.registerFont(TTFont(name, str(font_dir / file)))
    pdfmetrics.registerFontFamily("DraftVera", normal="DraftVera", bold="DraftVeraBold",
                                  italic="DraftVeraItalic", boldItalic="DraftVeraBI")
    ink = colors.HexColor("#26363c")
    accent = colors.HexColor("#18665d")
    return {
        "title": ParagraphStyle("title", fontName="DraftVeraBold", fontSize=24, leading=31, textColor=ink, spaceAfter=14),
        "h1": ParagraphStyle("h1", fontName="DraftVeraBold", fontSize=16, leading=21, textColor=accent, spaceBefore=14, spaceAfter=7, keepWithNext=True),
        "h2": ParagraphStyle("h2", fontName="DraftVeraBold", fontSize=12, leading=16, textColor=ink, spaceBefore=10, spaceAfter=5, keepWithNext=True),
        "body": ParagraphStyle("body", fontName="DraftVera", fontSize=10, leading=15, textColor=ink, spaceAfter=8, splitLongWords=True),
        "quick": ParagraphStyle("quick", fontName="DraftVera", fontSize=11.5, leading=17, textColor=ink, spaceAfter=8, splitLongWords=True),
        "small": ParagraphStyle("small", fontName="DraftVera", fontSize=8.5, leading=12, textColor=ink, spaceAfter=7),
        "bullet": ParagraphStyle("bullet", fontName="DraftVera", fontSize=10, leading=15, leftIndent=13, firstLineIndent=-9, textColor=ink, spaceAfter=5),
    }


def inline(text: str) -> str:
    text = escape(text.strip().replace("\u2011", "-").replace("→", " to "))
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    return re.sub(r"`([^`]+)`", r"\1", text)


def paragraph(text, style):
    return Paragraph(inline(text), style)


def blocks(text, styles, quick=False):
    result, pending = [], []

    def flush():
        if pending:
            result.append(paragraph(" ".join(pending), styles["quick" if quick else "body"]))
            pending.clear()

    for line in text.splitlines():
        line = line.strip()
        heading = re.match(r"^(#{1,3})\s+(.+)$", line)
        if heading:
            flush()
            if len(heading[1]) > 1:
                result.append(paragraph(heading[2], styles["h1" if len(heading[1]) == 2 else "h2"]))
        elif not line:
            flush()
        elif line.startswith("- "):
            flush()
            result.append(paragraph("• " + line[2:], styles["bullet"]))
        else:
            pending.append(line)
    flush()
    return result


class DraftDoc(SimpleDocTemplate):
    def __init__(self, path, title, digest):
        super().__init__(str(path), pagesize=(210 * mm, 297 * mm), leftMargin=21 * mm,
                         rightMargin=21 * mm, topMargin=23 * mm, bottomMargin=22 * mm,
                         title=title + " — DRAFT", author="Tsa Bonno", invariant=1,
                         subject="Unapproved source review draft; source SHA-256 " + digest)
        self.index = 0

    def beforeDocument(self):
        self.index = 0

    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph) and flowable.style.name in ("h1", "h2"):
            self.index += 1
            key = f"heading-{self.index}"
            self.canv.bookmarkPage(key)
            # Flat bookmarks remain valid when manuscript heading levels vary.
            self.canv.addOutlineEntry(flowable.getPlainText(), key, level=0)

    def footer(self, canvas, doc):
        width, height = doc.pagesize
        canvas.saveState()
        canvas.setFillColor(colors.HexColor("#18665d"))
        canvas.setFont("DraftVeraBold", 8)
        canvas.drawString(21 * mm, height - 13 * mm, "TSA BONNO  /  BAR")
        canvas.drawRightString(width - 21 * mm, height - 13 * mm, "DRAFT  /  UNAPPROVED")
        canvas.line(21 * mm, 15 * mm, width - 21 * mm, 15 * mm)
        canvas.setFont("DraftVera", 8)
        canvas.drawString(21 * mm, 10 * mm, "Review against current build before approval")
        canvas.drawRightString(width - 21 * mm, 10 * mm, str(doc.page))
        canvas.restoreState()


def screenshot_appendix(styles):
    result = [paragraph("Candidate screenshot review", styles["h1"]),
              paragraph("Fictional component captures. Verify captions and current-build applicability before approval.", styles["small"])]
    with (ROOT / "screenshots.csv").open(encoding="utf-8-sig", newline="") as stream:
        shots = sorted((row for row in csv.DictReader(stream) if re.fullmatch(r"S(?:3[1-9]|4[0-5])", row["ID"])), key=lambda row: row["ID"])
    for shot in shots:
        path = ROOT / "assets" / "screenshots" / "annotated" / shot["Annotated file"]
        if not path.is_file() and shot["ID"] == "S33":
            # S33 remains in the engineering capture set until guide promotion.
            path = ROOT.parents[1] / "docs/engineering/bar-master-2026-12-22/guide-captures/annotated" / shot["Annotated file"]
        if not path.is_file():
            raise FileNotFoundError(path)
        width, height = ImageReader(str(path)).getSize()
        scale = min(165 * mm / width, 105 * mm / height)
        result.append(KeepTogether([paragraph(shot["ID"] + " · " + shot["Workflow"], styles["h2"]),
                                    Image(str(path), width=width * scale, height=height * scale),
                                    paragraph(shot["Caption"], styles["small"]), Spacer(1, 9)]))
    return result


def followup_capture_appendix(styles):
    """Include unapproved fictional captures for visual review in the draft only."""
    root = ROOT / "assets" / "screenshots" / "annotated"
    captures = (
        ("48-stock-planning-demand-annotated.png", "Plan replenishment", "1 Planning controls. 2 Movement window. 3 Forecast coverage. 4 Target and pack size. Candidate pending approval."),
        ("49-licence-consent-annotated.png", "Licence connection", "1 Licence setup. 2 Information sent. 3 Account action. 4 Consent. Candidate pending approval."),
        ("50-local-slow-movers-annotated.png", "Local Slow movers", "1 Review window. 2 Refresh review. 3 Evidence limits and recorded quantities. Candidate pending approval."),
        ("51-replacement-escrow-warning-annotated.png", "Replacement recovery warning", "1 Preserve the candidate and saved request. 2 Import is unavailable; contact support. Candidate pending approval."),
        ("52-bar-card-keyboard-focus-annotated.png", "Bar product card keyboard focus", "1 Visible focus. 2 Wrapped product name. 3 Favourite control. Candidate pending approval."),
    )
    result = [PageBreak(), paragraph("Follow-up screenshot review", styles["h1"])]
    for filename, title, caption in captures:
        path = root / filename
        if not path.is_file():
            raise FileNotFoundError(path)
        width, height = ImageReader(str(path)).getSize()
        scale = min(165 * mm / width, 105 * mm / height)
        result.append(KeepTogether([paragraph(title, styles["h2"]),
                                    Image(str(path), width=width * scale, height=height * scale),
                                    paragraph(caption, styles["small"]), Spacer(1, 9)]))
    return result


def build(kind: str, directory: Path = DRAFT_ROOT) -> Path:
    path = output_file(directory, kind)
    baseline, current = current_local_text(kind)
    digest = hashlib.sha256((baseline + "\n" + current).encode()).hexdigest()
    styles = setup_styles()
    title = "Customer Manual" if kind == "manual" else "Quick Start"
    story = [paragraph("Tsa Bonno Bar", styles["title"]), paragraph(title, styles["title"]),
             paragraph("DRAFT · Unapproved source review", styles["h1"]),
             paragraph("This draft combines the local-only review baseline with current manuscript additions. "
                       "Review wording, scope, pagination and illustrations before approval.", styles["body"]),
             paragraph("Source digest: " + digest, styles["small"]), Spacer(1, 12)]
    story.extend(blocks(baseline, styles, quick=kind == "quick"))
    story.append(paragraph("Current manuscript additions", styles["h1"]))
    story.extend(blocks(current, styles, quick=kind == "quick"))
    if kind == "manual":
        story.extend(screenshot_appendix(styles))
        story.extend(followup_capture_appendix(styles))
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".pdf", delete=False) as stream:
        temporary = Path(stream.name)
    try:
        doc = DraftDoc(temporary, title, digest)
        doc.build(story, onFirstPage=doc.footer, onLaterPages=doc.footer)
        # Recheck the destination immediately before replacement.
        if output_file(directory, kind) != path:
            raise ValueError("Draft output changed during generation")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=DRAFT_ROOT)
    args = parser.parse_args()
    for guide in ("manual", "quick"):
        print(build(guide, args.output_dir))
