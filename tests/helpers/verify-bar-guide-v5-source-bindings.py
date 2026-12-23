"""Replay the frozen v5 verifier with two pinned historical source bindings.

The unmodified verifier also runs against the current source. Every other
check must pass in that run. Current mode-specific behavior is checked in
bar-guide-v5-current-bindings.test.mjs.
"""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import runpy
import sys
from unittest.mock import patch

ROOT = Path.cwd()
FIXTURES = ROOT / "tests/fixtures/bar-guide-v5-source"
PINNED = {
    "src/renderer/src/components/restaurant/RestaurantPurchasing.jsx": (
        "RestaurantPurchasing.jsx.txt", "2C35AA2D3DE5A7E6A89D8ABADA4040ED99854C08A6029E317A59582C20DF524D"),
    "src/renderer/src/components/hospitality-pos/HposCashupProofs.jsx": (
        "HposCashupProofs.jsx.txt", "BBD5AD9F53BA24251EDB1D44352E53D10505FFA5898A5B54B000D16BC6E44327"),
}
EXPECTED_DRIFT = {"current receive dialog is location-only", "cash-up evidence types, size, submitted state and view action match source"}
historical = {}
for source, (name, expected) in PINNED.items():
    content = (FIXTURES / name).read_bytes()
    if hashlib.sha256(content).hexdigest().upper() != expected:
        raise RuntimeError(f"Historical source pin failed: {name}")
    historical[(ROOT / source).resolve()] = content

verifier, *args = sys.argv[1:]
original_read = Path.read_text

def read_historical(path, encoding=None, errors=None):
    content = historical.get(path.resolve())
    if content is not None:
        return content.decode(encoding or "utf-8", errors or "strict")
    return original_read(path, encoding=encoding, errors=errors)

def run(historical_mode):
    output = io.StringIO()
    sys.argv = [verifier, *args]
    context = patch.object(Path, "read_text", read_historical) if historical_mode else contextlib.nullcontext()
    with context, contextlib.redirect_stdout(output):
        try:
            runpy.run_path(verifier, run_name="__main__")
            status = 0
        except SystemExit as exc:
            status = exc.code or 0
    return status, json.loads(output.getvalue())

current_status, current = run(False)
errors = {item["check"] for item in current["errors"]}
if errors not in (set(), EXPECTED_DRIFT) or current_status != (1 if errors else 0):
    raise RuntimeError(f"Unexpected current verifier failures: {sorted(errors)}")
status, report = run(True)
if status or not report["pass"] or report["errors"]:
    raise RuntimeError(f"Historical verifier failed: {report['errors']}")
print(json.dumps(report))
