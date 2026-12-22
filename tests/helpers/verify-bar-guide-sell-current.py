"""Run the historical PDF checks against the current, more specific card label.

The frozen verifier remains unchanged. This adapter accepts only the current
label that explicitly identifies typed entries as operator-confirmed.
"""
from pathlib import Path

original = Path.cwd() / 'docs/audits/2026-10-09/bar-v10-continuation/scripts/verify_sell_pdf.py'
source = original.read_text(encoding='utf-8')
old = "'Card approval/reference (optional)'"
new = "'Card approval/reference (optional; typed entries are operator-confirmed)'"
assert source.count(old) == 1, 'Review the historical Sell source check before adapting it.'
source = source.replace(old, new)
exec(compile(source, str(original), 'exec'), {'__name__': '__main__', '__file__': str(original)})
