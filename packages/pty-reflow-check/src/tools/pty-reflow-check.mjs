import { FixtureInputError } from '../contract.mjs';
export const description = 'Compare terminal output before and after a width change using a documented deterministic cell and wrap model.';
export const usage = 'Supply widthBefore, widthAfter, before capture, additionalRunnerBytes (empty capture when none) and afterRows; captures use text or hex.';

// Deterministic cell/wrap model (documented contract):
// - Output is a list of logical lines; the cursor is an offset into the last logical line.
// - Cells: printable ASCII (U+0020 to U+007E) and U+00A0 to U+024F (excluding U+00AD) are width 1.
//   Any other code point has no known display width and makes the result unknown.
// - A logical line of n cells renders as max(1, ceil(n / width)) rows; rows after the first are
//   soft wraps (wrapped: true). Exactly width cells fill one row without an extra row.
// - LF starts a new logical line at offset 0 (LF implies CR). CR moves to the start of the current
//   physical row at the width in force when the byte is processed. BS moves back one cell
//   (not past 0). TAB advances to the next multiple of 8 and fills with spaces.
// - Documented harmless codes stripped without effect: SGR sequences (ESC [ digits and ; then m)
//   and BEL (U+0007). Every other control character or escape sequence is unsupported.
// - Rows are compared with trailing spaces trimmed and trailing blank hard rows removed.
// - Old output is reflowed to widthAfter without new bytes; additionalRunnerBytes are then applied
//   at widthAfter. A missing additionalRunnerBytes capture is unknown, an empty capture means none.

const ROOT_KEYS = new Set(['schemaVersion', 'widthBefore', 'widthAfter', 'before', 'additionalRunnerBytes', 'afterRows']);
const CAPTURE_KEYS = new Set(['text', 'hex']);
const ROW_KEYS = new Set(['text', 'wrapped']);
const MAX_WIDTH = 500;
const MAX_CAPTURE_CHARS = 65536;
const MAX_ROWS = 1000;
const TAB_STOP = 8;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`${path}.${key}: unexpected field.`);
  }
}

function requireWidth(value, path) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_WIDTH) {
    throw new FixtureInputError(`${path}: expected an integer from 1 to ${MAX_WIDTH}.`);
  }
  return value;
}

function cellWidthKnown(cp) {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0x24f && cp !== 0xad);
}

function hex4(cp) {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

// Returns {text} or {undecodable: true}. Structural problems throw TypeError.
function readCapture(value, path) {
  if (!isPlainObject(value)) throw new FixtureInputError(`${path}: expected an object with text or hex.`);
  assertAllowedKeys(value, CAPTURE_KEYS, path);
  const hasText = value.text !== undefined;
  const hasHex = value.hex !== undefined;
  if (hasText === hasHex) throw new FixtureInputError(`${path}: supply exactly one of text or hex.`);
  if (hasText) {
    if (typeof value.text !== 'string' || value.text.length > MAX_CAPTURE_CHARS) {
      throw new FixtureInputError(`${path}.text: expected a string of at most ${MAX_CAPTURE_CHARS} characters.`);
    }
    return { text: value.text };
  }
  if (typeof value.hex !== 'string' || value.hex.length > MAX_CAPTURE_CHARS * 2 || !/^(?:[0-9a-fA-F]{2})*$/.test(value.hex)) {
    throw new FixtureInputError(`${path}.hex: expected an even-length hexadecimal string.`);
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value.hex, 'hex')) };
  } catch {
    return { undecodable: true };
  }
}

function readRows(value, path, width) {
  if (!Array.isArray(value) || value.length > MAX_ROWS) {
    throw new FixtureInputError(`${path}: expected an array of at most ${MAX_ROWS} rows.`);
  }
  let widthUnknown = null;
  const rows = value.map((row, index) => {
    const rowPath = `${path}[${index}]`;
    let text;
    let wrapped = false;
    if (typeof row === 'string') {
      text = row;
    } else if (isPlainObject(row)) {
      assertAllowedKeys(row, ROW_KEYS, rowPath);
      text = row.text;
      if (row.wrapped !== undefined) {
        if (typeof row.wrapped !== 'boolean') throw new FixtureInputError(`${rowPath}.wrapped: expected a boolean.`);
        wrapped = row.wrapped;
      }
    } else {
      throw new FixtureInputError(`${rowPath}: expected a string or an object.`);
    }
    if (typeof text !== 'string') throw new FixtureInputError(`${rowPath}.text: expected a string.`);
    const chars = Array.from(text);
    if (chars.length > width) throw new FixtureInputError(`${rowPath}.text: row is wider than widthAfter.`);
    for (const ch of chars) {
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) {
        throw new FixtureInputError(`${rowPath}.text: control characters are not allowed in rows.`);
      }
      if (!cellWidthKnown(cp) && !widthUnknown) widthUnknown = { path: rowPath, cp };
    }
    return { text: text.replace(/ +$/, ''), wrapped };
  });
  return { rows, widthUnknown };
}

// Applies text to the model. Returns null on success or an unknown finding.
function applyOutput(model, text, width, path) {
  const chars = Array.from(text);
  let i = 0;
  while (i < chars.length) {
    const cp = chars[i].codePointAt(0);
    if (cp === 0x1b) {
      if (chars[i + 1] === '[') {
        let j = i + 2;
        while (j < chars.length && /[0-9;]/.test(chars[j])) j += 1;
        if (chars[j] === 'm') {
          model.stripped.sgr += 1;
          i = j + 1;
          continue;
        }
      }
      return {
        code: 'UNSUPPORTED_CONTROL_SEQUENCE',
        path,
        message: `Escape sequence at character ${i} is not a documented harmless code; interpretation is unsupported.`
      };
    }
    if (cp === 0x07) {
      model.stripped.bel += 1;
    } else if (cp === 0x0a) {
      model.lines.push([]);
      model.offset = 0;
    } else if (cp === 0x0d) {
      model.offset = model.offset === 0 ? 0 : Math.floor((model.offset - 1) / width) * width;
    } else if (cp === 0x08) {
      model.offset = Math.max(0, model.offset - 1);
    } else if (cp === 0x09) {
      const target = (Math.floor(model.offset / TAB_STOP) + 1) * TAB_STOP;
      while (model.offset < target) writeCell(model, ' ');
    } else if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) {
      return {
        code: 'UNSUPPORTED_CONTROL_SEQUENCE',
        path,
        message: `Control character ${hex4(cp)} at character ${i} is unsupported.`
      };
    } else if (!cellWidthKnown(cp)) {
      return {
        code: 'UNKNOWN_DISPLAY_WIDTH',
        path,
        message: `Code point ${hex4(cp)} at character ${i} has no known display width.`
      };
    } else {
      writeCell(model, chars[i]);
    }
    i += 1;
  }
  return null;
}

function writeCell(model, ch) {
  const line = model.lines[model.lines.length - 1];
  while (line.length < model.offset) line.push(' ');
  line[model.offset] = ch;
  model.offset += 1;
}

function render(model, width) {
  const rows = [];
  for (const line of model.lines) {
    const count = Math.max(1, Math.ceil(line.length / width));
    for (let k = 0; k < count; k++) {
      rows.push({ text: line.slice(k * width, (k + 1) * width).join('').replace(/ +$/, ''), wrapped: k > 0 });
    }
  }
  while (rows.length > 0 && rows[rows.length - 1].text === '' && !rows[rows.length - 1].wrapped) rows.pop();
  return rows;
}

function trimRows(rows) {
  const out = rows.slice();
  while (out.length > 0 && out[out.length - 1].text === '' && !out[out.length - 1].wrapped) out.pop();
  return out;
}

function firstChange(a, b) {
  const count = Math.max(a.length, b.length);
  for (let row = 0; row < count; row++) {
    if (!a[row] || !b[row]) return { row, column: 0, kind: 'row_count' };
    const length = Math.max(a[row].text.length, b[row].text.length);
    for (let column = 0; column < length; column++) {
      if (a[row].text[column] !== b[row].text[column]) return { row, column, kind: 'cell' };
    }
    if (a[row].wrapped !== b[row].wrapped) return { row, column: 0, kind: 'wrap' };
  }
  return null;
}

function logicalText(rows) {
  return rows.map((row, index) => (index > 0 && !row.wrapped ? '\n' : '') + row.text).join('');
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input: expected an object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion: expected 1.');
  assertAllowedKeys(input, ROOT_KEYS, 'input');
  const widthBefore = requireWidth(input.widthBefore, 'widthBefore');
  const widthAfter = requireWidth(input.widthAfter, 'widthAfter');
  const before = readCapture(input.before, 'before');
  const additional = input.additionalRunnerBytes === undefined
    ? null
    : readCapture(input.additionalRunnerBytes, 'additionalRunnerBytes');
  const observed = input.afterRows === undefined ? null : readRows(input.afterRows, 'afterRows', widthAfter);

  const failFindings = [];
  const unknownFindings = [];
  const details = {
    widthBefore,
    widthAfter,
    newRunnerBytes: additional === null ? null : Array.from(additional.text ?? '').length > 0 || additional.undecodable === true,
    modelVersion: 1,
    stripped: { sgr: 0, bel: 0 },
    firstChange: null,
    reflowOnly: false
  };

  if (before.undecodable) {
    unknownFindings.push({ code: 'UNDECODABLE_BYTES', path: 'before.hex', message: 'Bytes are not valid UTF-8; interpretation is unsupported.' });
  }
  if (additional && additional.undecodable) {
    unknownFindings.push({ code: 'UNDECODABLE_BYTES', path: 'additionalRunnerBytes.hex', message: 'Bytes are not valid UTF-8; interpretation is unsupported.' });
  }
  if (additional === null) {
    unknownFindings.push({
      code: 'MISSING_RUNNER_BYTES',
      path: 'additionalRunnerBytes',
      message: 'No additionalRunnerBytes capture was supplied; supply an empty capture when the runner emitted nothing.'
    });
  }
  if (observed === null) {
    unknownFindings.push({ code: 'MISSING_AFTER_CAPTURE', path: 'afterRows', message: 'No capture after the width change was supplied.' });
  } else if (observed.widthUnknown) {
    unknownFindings.push({
      code: 'UNKNOWN_DISPLAY_WIDTH',
      path: observed.widthUnknown.path + '.text',
      message: `Code point ${hex4(observed.widthUnknown.cp)} has no known display width.`
    });
  }

  const model = { lines: [[]], offset: 0, stripped: details.stripped };
  let interpretable = !before.undecodable && !(additional && additional.undecodable);
  if (interpretable) {
    const problem = applyOutput(model, before.text, widthBefore, before.text === undefined ? 'before' : 'before.text');
    if (problem) {
      unknownFindings.push(problem);
      interpretable = false;
    }
  }
  let beforeRows = null;
  let expectedRows = null;
  if (interpretable) {
    beforeRows = render(model, widthBefore);
    if (additional) {
      const problem = applyOutput(model, additional.text, widthAfter, 'additionalRunnerBytes.text');
      if (problem) {
        unknownFindings.push(problem);
        interpretable = false;
      }
    }
  }
  if (interpretable) {
    expectedRows = render(model, widthAfter);
    const reflowRows = additional && details.newRunnerBytes ? null : expectedRows;
    if (reflowRows && widthBefore !== widthAfter) details.firstChange = firstChange(beforeRows, reflowRows);
    if (additional && !details.newRunnerBytes && observed && !observed.widthUnknown) {
      details.reflowOnly = firstChange(trimRows(observed.rows), expectedRows) === null && widthBefore !== widthAfter;
    }
  }

  if (interpretable && observed && !observed.widthUnknown && additional) {
    const actualRows = trimRows(observed.rows);
    const diff = firstChange(expectedRows, actualRows);
    if (diff) {
      details.firstChange = diff;
      const where = `row ${diff.row}, column ${diff.column}`;
      let code = 'AFTER_CAPTURE_MISMATCH';
      let message = `After capture differs from the model at ${where} (${diff.kind}).`;
      if (!details.newRunnerBytes) {
        if (logicalText(actualRows) === logicalText(beforeRows)) {
          code = 'REFLOW_WRAP_MISMATCH';
          message = `Old output content is intact but wrapping differs from a reflow at ${where} (${diff.kind}).`;
        } else {
          code = 'OUTPUT_CHANGED_WITHOUT_RUNNER_BYTES';
          message = `After capture changed old output at ${where} (${diff.kind}) with no new runner bytes.`;
        }
      }
      failFindings.push({ code, path: `afterRows[${diff.row}]`, message });
    }
  }

  const findings = [...failFindings, ...unknownFindings];
  const status = failFindings.length > 0 ? 'fail' : unknownFindings.length > 0 ? 'unknown' : 'pass';
  return { status, findings, details };
}
