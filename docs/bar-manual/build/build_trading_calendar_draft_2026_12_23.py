"""Unapproved Bar calendar guide draft, with isolated fictional screenshot."""
from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
REPO = Path(__file__).resolve().parents[3]
base_path = REPO / "docs/bar-manual/build/build_till_readiness_draft_2026_12_23.py"
spec = importlib.util.spec_from_file_location("bar_till_draft", base_path)
till = importlib.util.module_from_spec(spec)
spec.loader.exec_module(till)
ORIGINAL_CAPTURES = till.capture_rows
ORIGINAL_LOCAL_TEXT = till.local_text
ORIGINAL_STYLES = till.draft_styles
CALENDAR_MANIFEST = REPO / "docs/bar-manual/assets/screenshots/trading-calendar-capture-20261223.json"
LICENCE_MANIFEST = REPO / "docs/bar-manual/assets/screenshots/licence-delivery-capture-20261223-v1.json"
PAYMENT_MANIFEST = REPO / "docs/bar-manual/assets/screenshots/payment-recovery-capture-20261223-v1.json"
PRACTICE_MANIFEST = REPO / "docs/bar-manual/assets/screenshots/practice-controls-capture-20261223-v1.json"


def calendar_styles():
    styles = ORIGINAL_STYLES()
    # Keep the short owner calendar guidance with the existing quick-start
    # pages while preserving the 11.5-point body type.
    styles["quick"].leading = 13.5
    styles["quick"].spaceAfter = 3.5
    return styles


def local_text(kind):
    baseline, current = ORIGINAL_LOCAL_TEXT(kind)
    if kind == "manual":
        source = (till.base.ROOT / "manuscript.md").read_text(encoding="utf-8-sig")
        heading = "### Local Bar · outlet trading calendar"
        if source.count(heading) != 1:
            raise ValueError("Missing calendar guidance")
        section = source[source.index(heading):].split("\n## ", 1)[0].strip()
        current += "\n\n" + section
        expense = next((p for p in source.split("\n\n")
                        if p.startswith("With Accounting and report access, expand Posted expenses")), None)
        if not expense:
            raise ValueError("Missing posted expense comparison guidance")
        current += "\n\n## Local Bar · posted expense comparisons\n\n" + expense.strip()
        licence = next((p for p in source.split("\n\n")
                        if p.startswith("After signing in locally as the owner, open **Ready to trade**")), None)
        if not licence:
            raise ValueError("Missing licence delivery status guidance")
        current += "\n\n## Local Bar · licence delivery status\n\n" + licence.strip()
    source = (till.base.ROOT / ("manuscript.md" if kind == "manual" else "quick-start-manuscript.md")).read_text(encoding="utf-8-sig")
    payment = next((p for p in source.split("\n\n")
                    if p.startswith("If payment is in progress" if kind == "manual" else "While payment is running")), None)
    if not payment:
        raise ValueError("Missing payment recovery guidance")
    current += ("\n\n## Local Bar · payment recovery\n\n" if kind == "manual" else "\n\n") + payment.strip()
    practice = next((p for p in source.split("\n\n") if p.startswith("In the separate Practice window")), None)
    if not practice:
        raise ValueError("Missing Practice controls guidance")
    if practice.strip() not in current:
        current += ("\n\n## Local Bar · Practice controls\n\n" if kind == "manual" else "\n\n") + practice.strip()
    if "Outlet trading calendar" not in current or "Preview calendar" not in current:
        raise ValueError("Missing calendar guidance in draft")
    return baseline, current


def capture_rows(manifest):
    rows = ORIGINAL_CAPTURES(manifest)
    source = CALENDAR_MANIFEST.resolve(strict=True)
    data = json.loads(source.read_text(encoding="utf-8"))
    for relative, digest in data["source_sha256_lf"].items():
        file = (REPO / relative).resolve(strict=True)
        if not file.is_relative_to(REPO):
            raise ValueError("Capture source outside repository")
        normalized = file.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if hashlib.sha256(normalized).hexdigest() != digest:
            raise ValueError("Calendar capture source changed")
    entry, = data["results"]
    for key in ("raw", "annotated"):
        file = (source.parent / entry[key]).resolve(strict=True)
        if (not file.is_relative_to(source.parent) or file.suffix.lower() != ".png"
                or file.stat().st_size > 8 * 1024 * 1024
                or file.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n"
                or hashlib.sha256(file.read_bytes()).hexdigest() != entry[key + "_sha256"]):
            raise ValueError("Calendar capture digest or path mismatch")
    row = {"id": "S56", "title": "Outlet trading calendar", "sha256": entry["annotated_sha256"],
           "caption": "1 Effective date, zone and boundary. 2 Planned weekly hours and dated exceptions. 3 Review before saving."}
    calendar = (row, (source.parent / entry["annotated"]).resolve(strict=True))
    licence_source = LICENCE_MANIFEST.resolve(strict=True)
    licence_data = json.loads(licence_source.read_text(encoding="utf-8"))
    for relative, digest in licence_data["source_sha256_lf"].items():
        file = (REPO / relative).resolve(strict=True)
        normalized = file.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if not file.is_relative_to(REPO) or hashlib.sha256(normalized).hexdigest() != digest:
            raise ValueError("Licence capture source changed")
    licence_entry, = licence_data["results"]
    if licence_entry["name"] != "57-licence-delivery-status-v1":
        raise ValueError("Unexpected licence capture")
    for key in ("raw", "annotated"):
        file = (licence_source.parent / licence_entry[key]).resolve(strict=True)
        if (not file.is_relative_to(licence_source.parent) or file.suffix.lower() != ".png"
                or file.stat().st_size > 8 * 1024 * 1024
                or file.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n"
                or hashlib.sha256(file.read_bytes()).hexdigest() != licence_entry[key + "_sha256"]):
            raise ValueError("Licence capture digest or path mismatch")
    licence = ({"id": "S57", "title": "Licence delivery status", "sha256": licence_entry["annotated_sha256"],
                "caption": "1 Last verified installation and latest attempt. 2 Review the connection after a failed attempt. 3 Refresh the existing licence link."},
               (licence_source.parent / licence_entry["annotated"]).resolve(strict=True))
    payment_source = PAYMENT_MANIFEST.resolve(strict=True)
    payment_data = json.loads(payment_source.read_text(encoding="utf-8"))
    for relative, digest in payment_data["source_sha256_lf"].items():
        file = (REPO / relative).resolve(strict=True)
        normalized = file.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if not file.is_relative_to(REPO) or hashlib.sha256(normalized).hexdigest() != digest:
            raise ValueError("Payment capture source changed")
    payment_entry, = payment_data["results"]
    if payment_entry["name"] != "58-payment-recovery-guard":
        raise ValueError("Unexpected payment capture")
    for key in ("raw", "annotated"):
        file = (payment_source.parent / payment_entry[key]).resolve(strict=True)
        if (not file.is_relative_to(payment_source.parent) or file.suffix.lower() != ".png"
                or file.stat().st_size > 8 * 1024 * 1024 or file.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n"
                or hashlib.sha256(file.read_bytes()).hexdigest() != payment_entry[key + "_sha256"]):
            raise ValueError("Payment capture digest or path mismatch")
    payment = ({"id": "S58", "title": "Payment recovery guard", "sha256": payment_entry["annotated_sha256"],
                "caption": "1 Check the original attempt. 2 Re-check Sales or retry the saved operation when offered. 3 Back remains blocked while unresolved."},
               (payment_source.parent / payment_entry["annotated"]).resolve(strict=True))
    practice_source = PRACTICE_MANIFEST.resolve(strict=True)
    practice_data = json.loads(practice_source.read_text(encoding="utf-8"))
    for relative, digest in practice_data["source_sha256_lf"].items():
        file = (REPO / relative).resolve(strict=True)
        normalized = file.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if not file.is_relative_to(REPO) or hashlib.sha256(normalized).hexdigest() != digest:
            raise ValueError("Practice capture source changed")
    practice_entry, = practice_data["results"]
    if practice_entry["name"] != "59-practice-controls":
        raise ValueError("Unexpected Practice capture")
    for key in ("raw", "annotated"):
        file = (practice_source.parent / practice_entry[key]).resolve(strict=True)
        if (not file.is_relative_to(practice_source.parent) or file.suffix.lower() != ".png"
                or file.stat().st_size > 8 * 1024 * 1024 or file.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n"
                or hashlib.sha256(file.read_bytes()).hexdigest() != practice_entry[key + "_sha256"]):
            raise ValueError("Practice capture digest or path mismatch")
    practice = ({"id": "S59", "title": "Practice controls", "sha256": practice_entry["annotated_sha256"],
                 "caption": "1 Practice-only banner and controls. 2 Choose a separate practice owner PIN."},
                (practice_source.parent / practice_entry["annotated"]).resolve(strict=True))
    return [*rows, calendar, licence, payment, practice]


if __name__ == "__main__":
    till.capture_rows = capture_rows
    till.local_text = local_text
    till.draft_styles = calendar_styles
    till.main()

