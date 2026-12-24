"""Offline checks for the unapproved Shared Till and readiness guide draft."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from pypdf import PdfReader

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "docs/bar-manual/build/build_till_readiness_draft_2026_12_23.py"
spec = importlib.util.spec_from_file_location("bar_till_readiness_draft", SCRIPT)
draft = importlib.util.module_from_spec(spec)
spec.loader.exec_module(draft)


class TillReadinessDraftTests(unittest.TestCase):
    def test_sources_and_capture_provenance(self):
        for kind in ("manual", "quick"):
            _, text = draft.local_text(kind)
            for phrase in ("Backspace removes the last digit", "**Unknown**", "Chart of accounts"):
                self.assertIn(phrase, text)
        captures = draft.capture_rows(draft.CAPTURE_MANIFEST)
        self.assertEqual([row["id"] for row, _ in captures], ["S53", "S54", "S55"])
        for row, path in captures:
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), row["sha256"])

    def test_guards_reject_unrelated_output_and_bad_capture(self):
        with self.assertRaises(ValueError):
            draft.base.checked_output(REPO / "output/pdf")
        draft.base.DRAFT_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=draft.base.DRAFT_ROOT) as temp:
            root = Path(temp)
            manifest = root / "capture.json"
            row = {"id": "S53", "file": "capture.png", "sha256": "0" * 64,
                   "title": "Fixture", "caption": "Fictional capture"}
            (root / "capture.png").write_bytes(b"\x89PNG\r\n\x1a\nfixture")
            manifest.write_text(json.dumps({"captures": [row]}), encoding="utf-8")
            with self.assertRaises(ValueError):
                draft.capture_rows(manifest)

    def test_build_marks_every_page_and_preserves_approved_manifest(self):
        draft.base.DRAFT_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=draft.base.DRAFT_ROOT) as temp:
            output = Path(temp) / "draft"
            before = draft.approved_state()
            subprocess.run([sys.executable, "-B", str(SCRIPT), "--output-dir", str(output)],
                           cwd=REPO, check=True, capture_output=True, text=True, timeout=90)
            qa = json.loads((output / "draft-qa.json").read_text(encoding="utf-8"))
            self.assertTrue(qa["approvedArtifactsUnchanged"])
            self.assertEqual(before, draft.approved_state())
            for kind, doc in qa["documents"].items():
                with self.subTest(kind=kind):
                    reader = PdfReader(output / doc["file"])
                    self.assertFalse(reader.is_encrypted)
                    self.assertTrue(reader.outline)
                    pages = [page.extract_text() for page in reader.pages]
                    self.assertTrue(all("DRAFT" in page and "UNAPPROVED" in page for page in pages))
                    text = " ".join(" ".join(pages).split())
                    self.assertIn("Backspace removes the last digit", text)
                    self.assertIn("Chart of accounts", text)
                    if kind == "manual":
                        for ident in ("S53", "S54", "S55"):
                            self.assertIn(ident, text)


if __name__ == "__main__":
    unittest.main()
