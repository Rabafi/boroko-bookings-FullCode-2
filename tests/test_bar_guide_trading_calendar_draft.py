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
SCRIPT = REPO / "docs/bar-manual/build/build_trading_calendar_draft_2026_12_23.py"
spec = importlib.util.spec_from_file_location("bar_calendar_draft", SCRIPT)
draft = importlib.util.module_from_spec(spec)
spec.loader.exec_module(draft)


class CalendarGuideDraftTests(unittest.TestCase):
    def test_guidance_and_capture_provenance(self):
        for kind in ("manual", "quick"):
            _, text = draft.local_text(kind)
            for phrase in ("Outlet trading calendar", "Preview calendar", "Save reviewed calendar"):
                self.assertIn(phrase, text)
        rows = draft.capture_rows(draft.till.CAPTURE_MANIFEST)
        self.assertEqual([row["id"] for row, _ in rows], ["S53", "S54", "S55", "S56", "S57", "S58"])
        _, manual = draft.local_text("manual")
        self.assertIn("last verified installation", manual)
        self.assertIn("Licence", rows[-2][0]["title"])
        self.assertIn("Payment", rows[-1][0]["title"])
        self.assertIn("Back and Escape", manual)
        self.assertEqual(hashlib.sha256(rows[-1][1].read_bytes()).hexdigest(), rows[-1][0]["sha256"])

    def test_draft_preserves_approved_guides(self):
        draft.till.base.DRAFT_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=draft.till.base.DRAFT_ROOT) as temp:
            output = Path(temp) / "review"
            before = draft.till.approved_state()
            subprocess.run([sys.executable, "-B", str(SCRIPT), "--output-dir", str(output)],
                           cwd=REPO, check=True, capture_output=True, text=True, timeout=120)
            qa = json.loads((output / "draft-qa.json").read_text(encoding="utf-8"))
            self.assertTrue(qa["approvedArtifactsUnchanged"])
            self.assertEqual(before, draft.till.approved_state())
            for kind, doc in qa["documents"].items():
                reader = PdfReader(output / doc["file"])
                pages = [page.extract_text() for page in reader.pages]
                self.assertTrue(all("DRAFT" in page and "UNAPPROVED" in page for page in pages))
                text = " ".join(" ".join(pages).split())
                self.assertIn("Outlet trading calendar", text)
                if kind == "manual":
                    self.assertIn("S56", text)
                    self.assertIn("S57", text)
                    self.assertIn("S58", text)


if __name__ == "__main__":
    unittest.main()
