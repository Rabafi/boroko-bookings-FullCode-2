"""Unapproved draft-only Shared Till and Ready to trade review builder."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True

REPO = Path(__file__).resolve().parents[3]
BASE = REPO / "docs/bar-manual/build/build_source_draft_2026_12_22.py"
CAPTURE_MANIFEST = REPO / "docs/bar-manual/assets/screenshots/shared-till-readiness-capture-20261223-v2.json"
spec = importlib.util.spec_from_file_location("bar_draft_base", BASE)
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
ORIGINAL_TEXT = base.current_local_text
ORIGINAL_APPENDIX = base.followup_capture_appendix
ORIGINAL_STYLES = base.setup_styles


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def approved_state():
    paths = [base.ROOT / "document-manifest.json"]
    for filename in ("Tsa-Bonno-Bar-Customer-Manual.pdf", "Tsa-Bonno-Bar-Quick-Start.pdf"):
        paths.extend([REPO / "output/pdf" / filename, base.ROOT / "output/pdf" / filename])
    return {str(p.relative_to(REPO)): sha(p) if p.is_file() else None for p in paths}


def draft_styles():
    styles = ORIGINAL_STYLES()
    # Preserve the quick-start type size while avoiding a nearly empty final page.
    styles["quick"].leading = 15.5
    styles["quick"].spaceAfter = 6.5
    return styles


def local_text(kind):
    baseline, current = ORIGINAL_TEXT(kind)
    filename = "manuscript.md" if kind == "manual" else "quick-start-manuscript.md"
    source = (base.ROOT / filename).read_text(encoding="utf-8-sig")
    if kind == "manual":
        start, end = "If the Till asks, choose Unlock Till", " A wrong Staff PIN"
    else:
        start, end = "At **Who is taking this order?**", "\n"
    if start not in source or end not in source[source.index(start):]:
        raise ValueError(f"Missing Shared Till guidance in {filename}")
    part = source[source.index(start):].split(end, 1)[0]
    if "**Unknown**" not in current or "Chart of accounts" not in current:
        raise ValueError(f"Missing Ready to trade guidance in {filename}")
    return baseline, "## Shared Till keyboard guidance\n\n" + part + "\n\n" + current


def capture_rows(manifest):
    manifest = Path(manifest).resolve(strict=True)
    data = json.loads(manifest.read_text(encoding="utf-8"))
    rows = data.get("captures")
    if "results" in data:
        for relative, digest in data.get("source_sha256", {}).items():
            source = (REPO / relative).resolve(strict=True)
            if not source.is_relative_to(REPO) or sha(source) != digest:
                raise ValueError("Capture source no longer matches the reviewed build")
        for relative, digest in data.get("source_sha256_lf", {}).items():
            source = (REPO / relative).resolve(strict=True)
            normalized = source.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if not source.is_relative_to(REPO) or hashlib.sha256(normalized).hexdigest() != digest:
                raise ValueError("Capture source no longer matches the reviewed build")
        descriptions = {
            "shared-till-keyboard": ("S53", "Shared Till keyboard", "1 Select a clocked-in staff member. 2 Use Tab or Shift+Tab and enter the private PIN or use the keypad. 3 Unlock Till confirms the selected staff member."),
            "ready-to-trade-unknown": ("S54", "Ready to trade — unknown", "1 Unknown means the local service has not confirmed the gate. 2 Review service health, then refresh readiness."),
            "ready-to-trade-blocked": ("S55", "Ready to trade — blocked", "1 The confirmed empty catalogue blocks trading. 2 Add the first product, then refresh readiness."),
            "53-shared-till-keyboard": ("S53", "Shared Till keyboard", "1 Select a clocked-in staff member. 2 Use Tab or Shift+Tab and enter the private PIN or use the keypad. 3 Unlock Till confirms the selected staff member."),
            "54-ready-to-trade-unknown": ("S54", "Ready to trade — unknown", "1 Unknown means the local service has not confirmed the gate. 2 Review service health, then refresh readiness."),
            "55-ready-to-trade-blocked": ("S55", "Ready to trade — blocked", "1 The confirmed empty catalogue blocks trading. 2 Add the first product, then refresh readiness."),
            "53-shared-till-keyboard-v2": ("S53", "Shared Till keyboard", "1 Select a clocked-in staff member. 2 Use Tab or Shift+Tab and enter the private PIN or use the keypad. 3 Unlock Till confirms the selected staff member."),
            "54-ready-to-trade-unknown-v2": ("S54", "Ready to trade — unknown", "1 Unknown means the local service has not confirmed the gate. 2 Review service health, then refresh readiness."),
            "55-ready-to-trade-blocked-v2": ("S55", "Ready to trade — blocked", "1 The confirmed empty catalogue blocks trading. 2 Add the first product, then refresh readiness."),
        }
        rows = []
        for entry in data["results"]:
            ident, title, caption = descriptions[entry["name"]]
            for key in ("raw", "annotated"):
                file = (manifest.parent / entry[key]).resolve(strict=True)
                if not file.is_relative_to(manifest.parent) or sha(file) != entry[key + "_sha256"]:
                    raise ValueError("Raw or annotated capture does not match its evidence")
            rows.append({"id": ident, "title": title, "caption": caption,
                         "file": Path(entry["annotated"]).as_posix(), "sha256": entry["annotated_sha256"]})
    if not isinstance(rows, list) or not rows or len(rows) > 3:
        raise ValueError("Expected one to three reviewed synthetic capture entries")
    result, ids = [], set()
    for row in rows:
        if row["id"] not in ("S53", "S54", "S55") or row["id"] in ids:
            raise ValueError("Invalid or duplicate capture ID")
        ids.add(row["id"])
        file = (manifest.parent / row["file"]).resolve(strict=True)
        if not file.is_relative_to(manifest.parent) or file.suffix.lower() != ".png" or file.stat().st_size > 8 * 1024 * 1024:
            raise ValueError("Capture must be a bounded PNG beside the manifest")
        if sha(file) != row["sha256"] or file.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError("Capture digest or PNG signature mismatch")
        if not all(isinstance(row.get(k), str) and 0 < len(row[k]) <= 250 for k in ("title", "caption")):
            raise ValueError("Capture requires bounded title and caption")
        result.append((row, file))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--capture-manifest", type=Path, default=CAPTURE_MANIFEST)
    args = parser.parse_args()
    directory = base.checked_output(args.output_dir)
    if directory.exists():
        raise ValueError("Use a new review directory; existing drafts are never overwritten")
    captures = capture_rows(args.capture_manifest) if args.capture_manifest else []
    base.current_local_text = local_text
    base.setup_styles = draft_styles
    if captures:
        from reportlab.platypus import Image, KeepTogether, PageBreak, Spacer
        from reportlab.lib.units import mm
        from reportlab.lib.utils import ImageReader
        def appendix(styles):
            result = ORIGINAL_APPENDIX(styles)
            result.extend([PageBreak(), base.paragraph("Shared Till and readiness screenshot review", styles["h1"])])
            for row, file in captures:
                width, height = ImageReader(str(file)).getSize()
                scale = min(165 * mm / width, 208 * mm / height)
                if row != captures[0][0]:
                    result.append(PageBreak())
                result.append(KeepTogether([base.paragraph(row["id"] + " · " + row["title"], styles["h2"]),
                    Image(str(file), width=width * scale, height=height * scale),
                    base.paragraph(row["caption"] + " Candidate pending approval.", styles["small"]), Spacer(1, 9)]))
            return result
        base.followup_capture_appendix = appendix
    approved_before = approved_state()
    directory.mkdir(parents=True, exist_ok=False)
    from pypdf import PdfReader
    evidence = {"scope": "Unapproved draft-only source review", "captureManifestSha256": sha(args.capture_manifest) if args.capture_manifest else None,
                "captures": [{"id": row["id"], "sha256": row["sha256"]} for row, _ in captures], "documents": {}}
    for kind in ("manual", "quick"):
        path = base.build(kind, directory)
        reader = PdfReader(path)
        texts = [page.extract_text() for page in reader.pages]
        joined = " ".join(" ".join(texts).split())
        assert not reader.is_encrypted and reader.outline and "DRAFT" in reader.metadata.title
        assert all("DRAFT" in text and "UNAPPROVED" in text for text in texts)
        for phrase in ("Backspace removes the last digit", "Ready to trade", "Chart of accounts", "Unknown"):
            assert phrase in joined, (kind, phrase)
        evidence["documents"][kind] = {"file": path.name, "sha256": sha(path), "pages": len(reader.pages),
                                       "allPagesMarkedUnapproved": True, "outlinePresent": True}
    evidence["approvedArtifactsUnchanged"] = approved_before == approved_state()
    evidence["approvedArtifactHashes"] = approved_before
    assert evidence["approvedArtifactsUnchanged"], "Approved artifacts changed during draft generation"
    evidence["limits"] = "Text and metadata checks only. Visual pagination and editorial approval remain pending."
    (directory / "draft-qa.json").write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
