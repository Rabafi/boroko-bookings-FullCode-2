"""Create a diagnostic source-drift pin from a freshly generated JSX census.

The output records identity and label/handler matches only. It never approves
semantic bindings or modifies a historical guide, PDF, manifest or source file.
"""
import argparse
import csv
import hashlib
import json
import re
from pathlib import Path

ROOT = Path.cwd()
HISTORIC = 'docs/bar-manual/build/remediation-candidate-2026-10-09-v10/ui-control-census-v9.csv'
BUILDER = 'docs/bar-manual/build/remediation-candidate-2026-10-09-v9/evidence/build_ui_control_census_v9.cjs'
FILES = [
    'src/renderer/src/components/hospitality-pos/HposProductWizard.jsx',
    'src/renderer/src/components/hospitality-pos/HposStock.jsx',
]
# These are candidate correspondences for manual review, never semantic proof.
CHANGED = {
    'UIC-116FF2FB406BED7D': 'UIC-DBF4DCBEFCD56BC7',
    'UIC-8990C047F4CD6AF7': 'UIC-61D92F252232CD7A',
    'UIC-55ADC2391C4E3396': 'UIC-507A44A6BD2E272D',
    'UIC-254D8ACEF6B18030': 'UIC-ED82859F5290369E',
    'UIC-19D07C266C8023C3': 'UIC-B52EFDE8C8439173',
    'UIC-F40944CFDB0493C0': 'UIC-BDE0E3CF65C0F411',
    'UIC-362AE8AD4F22F475': 'UIC-CCAD95EA565C2ED5',
    'UIC-2F1B7839CED6AC86': 'UIC-60410478E9721A1B',
    'UIC-B3D3A4EA03E116F0': 'UIC-512960357E834900',
}

def sha(path):
    return hashlib.sha256((ROOT / path).read_bytes()).hexdigest().upper()

def rows(path):
    with Path(path).open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))

def norm(s):
    return re.sub(r'\s+', ' ', s or '').strip().casefold()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--current-census', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    historical = [r for r in rows(HISTORIC) if r['source_file'] in FILES]
    current = [r for r in rows(args.current_census) if r['source_file'] in FILES]
    assert len(historical) == 84 and len(current) == 106
    current_by_id = {r['action_id']: r for r in current}
    assert len(current_by_id) == len(current)
    for r in current:
        assert sha(r['source_file']) == r['source_sha256'], 'Current census source changed'
    matches = []
    for old in historical:
        exact = [r for r in current if r['source_file'] == old['source_file']
                 and norm(r['control_label']) == norm(old['control_label'])
                 and norm(r['event_props']) == norm(old['event_props'])]
        if len(exact) == 1:
            new = exact[0]
            status = 'unique_label_and_event_only'
            assert old['action_id'] not in CHANGED
        else:
            new = current_by_id[CHANGED[old['action_id']]]
            assert new['source_file'] == old['source_file']
            status = 'changed_requires_semantic_review'
        matches.append({
            'historic_id': old['action_id'], 'current_candidate_id': new['action_id'],
            'source_file': old['source_file'], 'status': status,
            'historic_label': old['control_label'], 'current_label': new['control_label'],
            'historic_event': old['event_props'], 'current_event': new['event_props'],
            'current_source_line': new['source_line'],
        })
    assert sum(r['status'] == 'unique_label_and_event_only' for r in matches) == 75
    assert len({r['current_candidate_id'] for r in matches}) == 84
    result = {
        'scope': 'Diagnostic only. Equal labels and event text do not prove handler effects, current PDF guidance, or approval.',
        'historical_census': {'path': HISTORIC, 'sha256': sha(HISTORIC)},
        'census_builder': {'path': BUILDER, 'sha256': sha(BUILDER),
                           'method': 'Run a disposable copy with only the output root redirected.'},
        'current_census_sha256': sha(args.current_census),
        'source_sha256': {file: sha(file) for file in FILES},
        'current_controls_in_scope': len(current),
        'unique_label_and_event_matches': 75,
        'changed_candidates_requiring_review': 9,
        'matches': matches,
    }
    Path(args.output).write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')

if __name__ == '__main__':
    main()
