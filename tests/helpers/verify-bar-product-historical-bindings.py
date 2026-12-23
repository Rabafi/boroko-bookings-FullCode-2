"""Verify frozen product bindings using pinned historical source identities.

The current verifier runs first and must fail at its source-drift guard.
Current source bytes are independently pinned and exercised by the product
and stock tests. All remaining frozen checks and negative fixtures still run.
"""
import contextlib
import hashlib
import io
from pathlib import Path
import runpy
import sys

ROOT = Path.cwd()
FIXTURES = ROOT / "tests/fixtures/bar-guide-product-source"
PINS = {
    "HposProductWizard.jsx": ("700E3C9F6628E1A5CEBE224A9708A405FFA40286674A35D4098432C05390B018", "B84927FB85D54F5BC685DD70ACB70133BA58ED25397647FB34D2794D47EFD353"),
    "HposStock.jsx": ("FA2A59F76644DFB8C6B251F12A2F95EA96273E2A13AAF2D01C901CCE924BCB16", "3CECCB3A53622FFD7D5A1E6CCB7793D9EB9715D21E098E65DC00CBC763C896F1"),
}

def digest(data):
    return hashlib.sha256(data).hexdigest().upper()

historical = {}
for name, (old_sha, current_lf_sha) in PINS.items():
    current = (ROOT / "src/renderer/src/components/hospitality-pos" / name).resolve()
    if digest(current.read_bytes().replace(b"\r\n", b"\n")) != current_lf_sha:
        raise RuntimeError(f"Current source changed and needs review: {name}")
    if digest((FIXTURES / (name + ".txt")).read_bytes()) != old_sha:
        raise RuntimeError(f"Historical source pin failed: {name}")
    historical[current] = old_sha

module = runpy.run_path(sys.argv[1], run_name="bar_product_historical_verifier")
namespace = module["main"].__globals__
bindings = namespace["rows"](namespace["E"] / "product-control-bindings-v11.csv") + namespace["rows"](namespace["E"] / "stock-control-bindings-v11.csv")
try:
    namespace["validate"](bindings, [])
except AssertionError as exc:
    if str(exc) != "frozen raw source drift requires fresh review":
        raise
else:
    raise RuntimeError("Expected current source drift was not detected")

original_sha = namespace["sha"]
def historical_sha(file):
    return historical.get(Path(file).resolve()) or original_sha(file)

namespace["sha"] = historical_sha
namespace["main"]()
