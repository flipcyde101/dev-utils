import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])$/iu;
const WINDOWS_INVALID_CHARS = /[<>:"|?*\x00-\x1f]/u;

function stripWin32Trailing(segment) {
  return segment.replace(/[. ]+$/u, '');
}

export function analyze(input) {
  requireRecord(input);
  const paths = requireArray(input.paths, 'paths', 10_000).map((item, idx) => {
    const value = requireText(item, `paths[${idx}]`, 4096);
    if (!value) throw new InputError(`paths[${idx}] must not be empty.`);
    return value;
  });

  const issues = [];
  const flaggedPathSet = new Set();
  const markIssue = issue => {
    issues.push(issue);
    for (const p of issue.paths) flaggedPathSet.add(p);
  };

  const exactCounts = new Map();
  for (const p of paths) {
    exactCounts.set(p, (exactCounts.get(p) ?? 0) + 1);
  }
  for (const [p, count] of exactCounts.entries()) {
    if (count > 1) {
      markIssue({
        kind: 'exact-duplicate',
        paths: [p],
        detail: `Exact path '${p}' is listed ${count} times.`,
      });
    }
  }

  // Map canonical parent -> Map<canonicalSegment, Map<rawSegment, Set<originalPath>>>
  const directoryBuckets = new Map();

  for (const rawPath of exactCounts.keys()) {
    const segments = rawPath.split(/[\\/]+/);
    if (segments.some(seg => seg.length === 0)) {
      markIssue({
        kind: 'empty-segment',
        paths: [rawPath],
        detail: `Path '${rawPath}' has a leading, trailing, or repeated slash.`,
      });
      continue;
    }

    let parentCanonical = '';
    for (const seg of segments) {
      if (seg === '.' || seg === '..') {
        markIssue({
          kind: 'relative-traversal-segment',
          segment: seg,
          paths: [rawPath],
          detail: `Segment '${seg}' in '${rawPath}' uses dot traversal.`,
        });
      } else {
        if (WINDOWS_INVALID_CHARS.test(seg)) {
          markIssue({
            kind: 'windows-invalid-character',
            segment: seg,
            paths: [rawPath],
            detail: `Segment '${seg}' contains characters disallowed on Windows.`,
          });
        }

        const trimmed = stripWin32Trailing(seg);
        if (trimmed !== seg) {
          markIssue({
            kind: 'trailing-dot-or-space',
            segment: seg,
            paths: [rawPath],
            detail: `Segment '${seg}' ends with a dot or space stripped by Windows.`,
          });
        }

        const stem = (trimmed || seg).split('.')[0].trim();
        if (WINDOWS_RESERVED.test(stem)) {
          markIssue({
            kind: 'windows-reserved-name',
            segment: seg,
            paths: [rawPath],
            detail: `Segment '${seg}' uses Windows reserved device name '${stem.toUpperCase()}'.`,
          });
        }
      }

      const nfc = seg.normalize('NFC');
      const winCanonical = stripWin32Trailing(nfc).toLowerCase();
      let parentMap = directoryBuckets.get(parentCanonical);
      if (!parentMap) {
        parentMap = new Map();
        directoryBuckets.set(parentCanonical, parentMap);
      }
      let variantMap = parentMap.get(winCanonical);
      if (!variantMap) {
        variantMap = new Map();
        parentMap.set(winCanonical, variantMap);
      }
      let pathSet = variantMap.get(seg);
      if (!pathSet) {
        pathSet = new Set();
        variantMap.set(seg, pathSet);
      }
      pathSet.add(rawPath);

      parentCanonical = parentCanonical ? `${parentCanonical}/${winCanonical}` : winCanonical;
    }
  }

  for (const [parent, parentMap] of directoryBuckets.entries()) {
    for (const [, variantMap] of parentMap.entries()) {
      if (variantMap.size <= 1) continue;
      const variants = [...variantMap.keys()];
      const involvedPaths = [...new Set([...variantMap.values()].flatMap(set => [...set]))];

      const nfcSet = new Set(variants.map(v => v.normalize('NFC')));
      const strippedNfcSet = new Set(variants.map(v => stripWin32Trailing(v.normalize('NFC'))));

      if (nfcSet.size < variants.length) {
        markIssue({
          kind: 'unicode-normalization-collision',
          parent: parent || '.',
          variants,
          paths: involvedPaths,
          detail: `Segments in '${parent || '.'}' differ by Unicode normalization form (NFC vs NFD).`,
        });
      }

      if (strippedNfcSet.size < nfcSet.size) {
        markIssue({
          kind: 'trailing-dot-collision',
          parent: parent || '.',
          variants,
          paths: involvedPaths,
          detail: `Segments in '${parent || '.'}' collide when Windows strips trailing dots or spaces.`,
        });
      }

      if (strippedNfcSet.size > 1) {
        markIssue({
          kind: 'case-collision',
          parent: parent || '.',
          variants,
          paths: involvedPaths,
          detail: `Segments in '${parent || '.'}' collide on case-insensitive filesystems.`,
        });
      }
    }
  }

  const cleanPaths = paths.filter(p => !flaggedPathSet.has(p));

  return {
    summary: issues.length === 0
      ? `Checked ${paths.length} path(s): portable across case-insensitive, Unicode-normalized, and Windows filesystems.`
      : `Checked ${paths.length} path(s): flagged ${issues.length} portability issue(s) affecting ${flaggedPathSet.size} path(s).`,
    portable: issues.length === 0,
    checkedCount: paths.length,
    issues,
    cleanPaths,
  };
}
