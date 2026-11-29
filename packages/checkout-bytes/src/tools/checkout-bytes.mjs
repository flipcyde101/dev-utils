import { FixtureInputError } from '../contract.mjs';
// Tool 09: checkout-bytes (prguard companion)
// Compares supplied pinned Git blob bytes with supplied checkout bytes for explicit selected
// repo-relative paths. Bytes arrive inline as bounded UTF-8 or base64 and are never read from disk.
// The path contract mirrors prguard src/git.js: repo-relative, forward-slash paths exactly as
// `git diff --name-status` prints them with core.quotepath=false and as used in `<ref>:<path>`
// for `git cat-file`. A missing blob or checkout is a null result there and unknown here.
// Only the explicit Git text/eol attributes supplied with provenance may explain a CRLF-only difference.
import { createHash } from 'node:crypto';

export const name = 'checkout-bytes';
export const description =
  'Compare pinned Git blob bytes with checkout bytes per explicit repo-relative path, with SHA-256 digests and captured text/eol attribute provenance.';
export const usage =
  'Supply schemaVersion 1 JSON with files [{path, blob: {encoding, data, oid?}, checkout: {encoding, data}, attributes: {text, eol, provenance}}]; bytes are inline utf8 or base64 and no path is read.';

const TOP_KEYS = ['schemaVersion', 'files', 'maxBytes'];
const FILE_KEYS = ['path', 'blob', 'checkout', 'attributes'];
const BLOB_KEYS = ['present', 'encoding', 'data', 'oid'];
const CHECKOUT_KEYS = ['present', 'encoding', 'data'];
const ATTR_KEYS = ['text', 'eol', 'provenance'];
const TEXT_VALUES = ['set', 'unset', 'unspecified', 'auto'];
const EOL_VALUES = ['lf', 'crlf', 'unspecified'];
const MAX_FILES = 32;
const DEFAULT_MAX_BYTES = 65536;
const HARD_MAX_BYTES = 262144;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const OID_RE = /^[0-9a-f]{40}$/;
const PROVENANCE_RE = /^[\x20-\x7e]{1,120}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function allowKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new FixtureInputError(`${label} contains an unsupported field.`);
  }
}

export function validateRepoPath(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240) {
    throw new FixtureInputError(`${label} must be a repo-relative path string.`);
  }
  if (/[\x00-\x1f\x7f\\:*?"<>|]/.test(value) || value.startsWith('/') || value.endsWith('/')) {
    throw new FixtureInputError(`${label} must be a repo-relative path with forward slashes.`);
  }
  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === '.git' ||
        segment.endsWith('.') || segment.endsWith(' ')) {
      throw new FixtureInputError(`${label} must be a normalized repo-relative path.`);
    }
  }
  return value;
}

function decode(raw, label, maxBytes) {
  if (typeof raw.data !== 'string') throw new FixtureInputError(`${label}.data must be a string.`);
  if (raw.data.length > HARD_MAX_BYTES * 4) throw new FixtureInputError(`${label}.data exceeds the byte bound.`);
  let bytes;
  if (raw.encoding === 'utf8') {
    if (!raw.data.isWellFormed()) throw new FixtureInputError(`${label}.data must be well-formed UTF-8 text.`);
    bytes = Buffer.from(raw.data, 'utf8');
  } else if (raw.encoding === 'base64') {
    if (!BASE64_RE.test(raw.data)) throw new FixtureInputError(`${label}.data must be canonical base64.`);
    bytes = Buffer.from(raw.data, 'base64');
  } else {
    throw new FixtureInputError(`${label}.encoding must be utf8 or base64.`);
  }
  if (bytes.length > maxBytes) throw new FixtureInputError(`${label} exceeds the maxBytes bound.`);
  return bytes;
}

// null: not captured. {present:false}: verified absent. otherwise decoded bytes.
function parseSide(raw, label, keys, maxBytes) {
  if (raw === undefined || raw === null) return { state: 'not_captured' };
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or null.`);
  allowKeys(raw, keys, label);
  if (raw.present !== undefined && typeof raw.present !== 'boolean') throw new FixtureInputError(`${label}.present must be a boolean.`);
  if (raw.present === false) return { state: 'absent' };
  const bytes = decode(raw, label, maxBytes);
  let oid = null;
  if (raw.oid !== undefined) {
    if (typeof raw.oid !== 'string' || !OID_RE.test(raw.oid)) throw new FixtureInputError(`${label}.oid must be 40 lowercase hex characters.`);
    oid = raw.oid;
  }
  return { state: 'captured', bytes, oid };
}

function parseAttributes(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or null.`);
  allowKeys(raw, ATTR_KEYS, label);
  if (!TEXT_VALUES.includes(raw.text)) throw new FixtureInputError(`${label}.text must be set, unset, unspecified or auto.`);
  if (!EOL_VALUES.includes(raw.eol)) throw new FixtureInputError(`${label}.eol must be lf, crlf or unspecified.`);
  let provenance = null;
  if (raw.provenance !== undefined && raw.provenance !== null) {
    if (typeof raw.provenance !== 'string' || !PROVENANCE_RE.test(raw.provenance)) {
      throw new FixtureInputError(`${label}.provenance must be a short printable string.`);
    }
    provenance = raw.provenance;
  }
  return { text: raw.text, eol: raw.eol, provenance };
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const gitBlobOid = (bytes) =>
  createHash('sha1').update(`blob ${bytes.length}\0`, 'latin1').update(bytes).digest('hex');

function lineEndings(bytes) {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0d) {
      if (bytes[i + 1] === 0x0a) { crlf += 1; i += 1; } else cr += 1;
    } else if (bytes[i] === 0x0a) lf += 1;
  }
  return { crlf, lf, cr };
}

function crlfToLf(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue;
    out.push(bytes[i]);
  }
  return Buffer.from(out);
}

function lfToCrlf(bytes) {
  const out = [];
  for (const byte of bytes) {
    if (byte === 0x0a) out.push(0x0d);
    out.push(byte);
  }
  return Buffer.from(out);
}

const hasNul = (bytes) => bytes.includes(0);

export function evaluate(input) {
  if (!isObj(input)) throw new FixtureInputError('input must be an object.');
  allowKeys(input, TOP_KEYS, 'input');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');
  let maxBytes = DEFAULT_MAX_BYTES;
  if (input.maxBytes !== undefined) {
    if (!Number.isInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > HARD_MAX_BYTES) {
      throw new FixtureInputError('maxBytes must be an integer between 1 and 262144.');
    }
    maxBytes = input.maxBytes;
  }
  if (!Array.isArray(input.files) || input.files.length === 0 || input.files.length > MAX_FILES) {
    throw new FixtureInputError('files must be an array of 1 to 32 entries.');
  }

  const seen = new Set();
  const parsed = input.files.map((raw, i) => {
    const label = `files[${i}]`;
    if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object.`);
    allowKeys(raw, FILE_KEYS, label);
    const path = validateRepoPath(raw.path, `${label}.path`);
    const folded = path.toLowerCase();
    if (seen.has(folded)) throw new FixtureInputError('files must not repeat a path.');
    seen.add(folded);
    return {
      index: i,
      path,
      blob: parseSide(raw.blob, `${label}.blob`, BLOB_KEYS, maxBytes),
      checkout: parseSide(raw.checkout, `${label}.checkout`, CHECKOUT_KEYS, maxBytes),
      attributes: parseAttributes(raw.attributes, `${label}.attributes`)
    };
  });

  const findings = [];
  const FAIL_CODES = new Set([
    'BLOB_ABSENT', 'CHECKOUT_ABSENT', 'BLOB_PIN_MISMATCH', 'CONTENT_CHANGED',
    'BINARY_BYTES_CHANGED', 'CHECKOUT_EOL_UNEXPECTED'
  ]);
  const fileDetails = parsed.map((file) => {
    const base = `files[${file.index}]`;
    const add = (code, side, message) => findings.push({ code, path: `${base}.${side}`, message });
    const detail = {
      path: file.path,
      blob: sideDetail(file.blob),
      checkout: sideDetail(file.checkout),
      attributes: file.attributes,
      classification: 'incomplete',
      normalizedDigestsEqual: null
    };

    if (file.blob.state === 'absent') add('BLOB_ABSENT', 'blob', 'The pinned revision has no blob at this path.');
    if (file.checkout.state === 'absent') add('CHECKOUT_ABSENT', 'checkout', 'The checkout has no file at this path.');
    if (file.blob.state === 'not_captured') add('BLOB_NOT_CAPTURED', 'blob', 'Pinned blob bytes were not supplied.');
    if (file.checkout.state === 'not_captured') add('CHECKOUT_NOT_CAPTURED', 'checkout', 'Checkout bytes were not supplied.');
    if (file.blob.state !== 'captured' || file.checkout.state !== 'captured') {
      detail.classification = file.blob.state === 'absent' || file.checkout.state === 'absent' ? 'absent' : 'not_captured';
      return detail;
    }

    const blob = file.blob.bytes;
    const checkout = file.checkout.bytes;
    let pinVerified = false;
    if (file.blob.oid !== null) {
      pinVerified = gitBlobOid(blob) === file.blob.oid;
      if (!pinVerified) add('BLOB_PIN_MISMATCH', 'blob', 'The supplied blob bytes do not hash to the pinned Git object id.');
    }
    detail.blob.pinVerified = pinVerified;

    if (sha256(blob) === sha256(checkout)) {
      detail.classification = 'identical';
      detail.normalizedDigestsEqual = true;
      if (file.blob.oid === null) add('BLOB_PIN_ABSENT', 'blob', 'Bytes are identical but the blob has no pinned Git object id to verify.');
      return detail;
    }

    const normalizedEqual = sha256(crlfToLf(blob)) === sha256(crlfToLf(checkout));
    detail.normalizedDigestsEqual = normalizedEqual;
    const binaryLike = hasNul(blob) || hasNul(checkout) || (file.attributes !== null && file.attributes.text === 'unset');

    if (!normalizedEqual) {
      detail.classification = binaryLike ? 'binary_content_changed' : 'content_changed';
      add(binaryLike ? 'BINARY_BYTES_CHANGED' : 'CONTENT_CHANGED', 'checkout',
        'Checkout bytes differ from the pinned blob beyond line endings.');
      return detail;
    }
    if (binaryLike) {
      detail.classification = 'binary_bytes_changed';
      add('BINARY_BYTES_CHANGED', 'checkout', 'Bytes differ only by CRLF but the file is binary or has text unset, so no normalization applies.');
      return detail;
    }
    if (file.attributes === null) {
      detail.classification = 'eol_only_unexplained';
      add('EOL_ATTRIBUTES_ABSENT', 'attributes', 'Only line endings differ and no Git text/eol attributes were captured to explain them.');
      return detail;
    }
    if (file.attributes.text === 'unspecified' || file.attributes.eol === 'unspecified' || file.attributes.provenance === null) {
      detail.classification = 'eol_only_unexplained';
      add('EOL_POLICY_UNDETERMINED', 'attributes',
        'Only line endings differ and the captured attributes leave text, eol or provenance unspecified.');
      return detail;
    }
    if (lineEndings(blob).crlf + lineEndings(blob).cr > 0) {
      detail.classification = 'eol_not_explained';
      add('CHECKOUT_EOL_UNEXPECTED', 'checkout', 'The pinned blob already holds carriage returns, so the attributes cannot explain the checkout.');
      return detail;
    }
    const wanted = file.attributes.eol === 'crlf' ? lfToCrlf(blob) : blob;
    if (sha256(wanted) === sha256(checkout)) {
      detail.classification = 'eol_conversion_explained';
      // An explained conversion is only as good as the blob it converts: it needs a verified pin.
      if (!pinVerified) {
        add('BLOB_PIN_ABSENT', 'blob', 'The CRLF conversion is explained by the attributes but the blob has no verified pinned Git object id.');
      }
      return detail;
    }
    detail.classification = 'eol_not_explained';
    add('CHECKOUT_EOL_UNEXPECTED', 'checkout', 'Checkout line endings differ from the conversion the captured attributes require.');
    return detail;
  });

  const hasFail = findings.some((f) => FAIL_CODES.has(f.code));
  const status = hasFail ? 'fail' : findings.length ? 'unknown' : 'pass';
  return {
    status,
    findings,
    details: {
      digestAlgorithm: 'sha256',
      maxBytes,
      files: fileDetails,
      counts: {
        files: fileDetails.length,
        identical: fileDetails.filter((f) => f.classification === 'identical').length,
        eolExplained: fileDetails.filter((f) => f.classification === 'eol_conversion_explained' && f.blob.pinVerified === true).length
      }
    }
  };

  function sideDetail(side) {
    if (side.state !== 'captured') return { state: side.state };
    return {
      state: 'captured',
      bytes: side.bytes.length,
      sha256: sha256(side.bytes),
      lineEndings: lineEndings(side.bytes),
      containsNul: hasNul(side.bytes),
      ...(side.oid === null ? {} : { gitBlobOid: side.oid })
    };
  }
}
