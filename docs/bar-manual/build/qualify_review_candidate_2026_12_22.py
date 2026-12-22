"""Check and render the unapproved offline Bar guide candidates."""
from pathlib import Path
import hashlib
import json

from PIL import Image, ImageDraw
from pypdf import PdfReader
import pypdfium2 as pdfium

ROOT = Path(__file__).resolve().parent / "review-candidate-2026-12-22"
PDF = ROOT / "pdf"
QA = ROOT / "qa"
QA.mkdir(parents=True, exist_ok=True)

def qualify(path, expected_pages=None):
    reader = PdfReader(path)
    assert not reader.is_encrypted
    if expected_pages:
        assert len(reader.pages) == expected_pages
    texts = [page.extract_text() or "" for page in reader.pages]
    assert all(len(text.strip()) > 40 for text in texts), "Empty page"
    assert all("Unapproved" in text for text in texts), "Missing candidate marking"
    assert all(abs(float(p.mediabox.width) - 595.28) < 1 and
               abs(float(p.mediabox.height) - 841.89) < 1 for p in reader.pages), "Unexpected page size"
    destinations = [reader.get_destination_page_number(entry) for entry in reader.outline if not isinstance(entry, list)]
    assert destinations and all(0 <= n < len(reader.pages) for n in destinations)
    doc = pdfium.PdfDocument(path)
    thumbs = []
    for page in doc:
        image = page.render(scale=0.42).to_pil().convert("RGB")
        thumbs.append(image)
    doc.close()
    width, height = thumbs[0].size
    cols = min(4, len(thumbs))
    sheet = Image.new("RGB", (cols * (width + 16), ((len(thumbs) + cols - 1) // cols) * (height + 29)), "#dce3e5")
    draw = ImageDraw.Draw(sheet)
    for i, image in enumerate(thumbs):
        x, y = (i % cols) * (width + 16) + 8, (i // cols) * (height + 29) + 8
        sheet.paste(image, (x, y))
        draw.text((x + 3, y + height + 3), str(i + 1), fill="#24333a")
    sheet.save(QA / (path.stem + "-contact.png"))
    text = "\n".join(texts)
    assert "stock" in text.lower() and "receipt" in text.lower() and "recovery" in text.lower()
    for stale in ("new cloud bar", "cloud business", "send in order when the connection returns",
                  "last known stock", "other tills on this network", "queues on the device"):
        assert stale not in text.lower(), "Stale cloud-mode instruction: " + stale
    return {"file": path.name, "pages": len(reader.pages), "outlines": len(destinations),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "searchable": True, "rendered_all_pages": True, "approved": False}

if __name__ == "__main__":
    results = [qualify(PDF / "Tsa-Bonno-Bar-Customer-Manual-CANDIDATE.pdf"),
               qualify(PDF / "Tsa-Bonno-Bar-Quick-Start-CANDIDATE.pdf", 5)]
    (QA / "structural-check.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(results, indent=2))
