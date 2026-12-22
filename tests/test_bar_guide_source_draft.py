"""Local-only checks for the draft guide generator. Run with Python 3.12."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

from pypdf import PdfReader

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "docs/bar-manual/build/build_source_draft_2026_12_22.py"
spec = importlib.util.spec_from_file_location("bar_source_draft", SCRIPT)
draft = importlib.util.module_from_spec(spec)
spec.loader.exec_module(draft)


class SourceDraftTests(unittest.TestCase):
    def test_refuses_approved_and_unrelated_locations(self):
        for directory in (REPO, draft.ROOT, REPO / "output/pdf", draft.ROOT / "output/pdf", draft.BUILD,
                          draft.DRAFT_ROOT.parent, draft.DRAFT_ROOT / "../elsewhere"):
            with self.subTest(directory=directory), self.assertRaises(ValueError):
                draft.output_file(directory, "manual")
        self.assertEqual(draft.output_file(draft.DRAFT_ROOT, "quick").name, draft.NAMES["quick"])

    def test_current_manuscripts_and_draft_pdfs(self):
        draft.DRAFT_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=draft.DRAFT_ROOT) as directory:
            for kind in ("manual", "quick"):
                with self.subTest(kind=kind):
                    path = draft.build(kind, Path(directory))
                    reader = PdfReader(path)
                    self.assertFalse(reader.is_encrypted)
                    self.assertTrue(reader.outline)
                    self.assertIn("DRAFT", reader.metadata.title)
                    texts = [page.extract_text() for page in reader.pages]
                    self.assertTrue(all("DRAFT" in text and "UNAPPROVED" in text for text in texts))
                    content = " ".join(" ".join(texts).split())
                    self.assertIn("Source digest", content)
                    self.assertIn("owner sales briefing", content.lower())
                    if kind == "manual":
                        self.assertIn("prospective reversal dated today", content)
                        self.assertIn("S44", content)


if __name__ == "__main__":
    unittest.main()
