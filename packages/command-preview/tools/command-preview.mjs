import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const SUPPORTED_SHELLS = new Set(['powershell', 'pwsh', 'sh', 'bash', 'zsh', 'posix', 'cmd']);

function isWindowsShell(shell, cwd) {
  return shell === 'powershell' || shell === 'pwsh' || shell === 'cmd' || /^[A-Za-z]:([\\/]|$)/.test(cwd) || cwd.startsWith('\\\\');
}

function normalizeLexical(rawPath, baseCwd, windowsStyle) {
  const slashPath = windowsStyle ? rawPath.replace(/\\/g, '/') : rawPath;
  let combined;
  if (windowsStyle) {
    if (/^[A-Za-z]:(\/|$)/.test(slashPath)) {
      combined = slashPath.length === 2 ? slashPath + '/' : slashPath;
    } else if (slashPath.startsWith('//')) {
      combined = slashPath;
    } else if (slashPath.startsWith('/') && /^[A-Za-z]:/.test(baseCwd)) {
      combined = baseCwd.slice(0, 2) + slashPath;
    } else {
      combined = (baseCwd.endsWith('/') ? baseCwd : baseCwd + '/') + slashPath;
    }
  } else {
    combined = slashPath.startsWith('/')
      ? slashPath
      : (baseCwd.endsWith('/') ? baseCwd : baseCwd + '/') + slashPath;
  }

  let prefix = '';
  let rest = combined;
  if (windowsStyle && /^[A-Za-z]:/.test(combined)) {
    prefix = combined.slice(0, 2);
    rest = combined.slice(2);
    if (rest.startsWith('/')) {
      prefix += '/';
      rest = rest.slice(1);
    }
  } else if (combined.startsWith('//')) {
    const parts = combined.slice(2).split('/');
    const host = parts.shift() ?? '';
    const share = parts.shift() ?? '';
    prefix = '//' + host + (share ? '/' + share + '/' : '/');
    rest = parts.join('/');
  } else if (combined.startsWith('/')) {
    prefix = '/';
    rest = combined.slice(1);
  }

  const stack = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!prefix) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }

  if (!prefix) return stack.length ? stack.join('/') : '.';
  return prefix.endsWith('/') ? prefix + stack.join('/') : prefix + (stack.length ? '/' + stack.join('/') : '');
}

function normalizeCwd(rawCwd, windowsStyle) {
  const slash = windowsStyle ? rawCwd.replace(/\\/g, '/') : rawCwd;
  if (windowsStyle && /^[A-Za-z]:$/.test(slash)) return slash + '/';
  return normalizeLexical('.', slash, windowsStyle);
}

function scanCommand(command, shell) {
  const tokens = [];
  const unsupported = [];
  const isPs = shell === 'powershell' || shell === 'pwsh';
  const isCmd = shell === 'cmd';
  let i = 0;

  while (i < command.length) {
    const ch = command[i];
    if (ch === '\r' || ch === '\n') {
      unsupported.push({ kind: 'multiline', token: '\\n', index: i, detail: 'Multiline command separators are not analyzed.' });
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '|') {
      const op = command[i + 1] === '|' ? '||' : '|';
      unsupported.push({ kind: op === '|' ? 'pipe' : 'chaining', token: op, index: i, detail: 'Pipes and conditional chains are not analyzed.' });
      i += op.length;
      continue;
    }
    if (ch === ';') {
      unsupported.push({ kind: 'chaining', token: ';', index: i, detail: 'Command chaining is not analyzed.' });
      i += 1;
      continue;
    }
    if (ch === '&') {
      const op = command[i + 1] === '&' ? '&&' : '&';
      unsupported.push({ kind: isPs && op === '&' ? 'call-operator' : 'chaining', token: op, index: i, detail: 'Call, background, and chain operators are not analyzed.' });
      i += op.length;
      continue;
    }
    if (ch === '<' || ch === '>' || (/^[12*]>/.test(command.slice(i, i + 2)))) {
      const redirMatch = /^(?:[12*]?>>|[12*]?>&[12]|[12*]?[<>]|<<)/.exec(command.slice(i));
      const op = redirMatch ? redirMatch[0] : ch;
      unsupported.push({ kind: 'redirection', token: op, index: i, detail: 'Input and output redirections are not analyzed.' });
      i += op.length;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      unsupported.push({ kind: 'grouping', token: ch, index: i, detail: 'Subshells, script blocks, and brace expansions are not analyzed.' });
      i += 1;
      continue;
    }

    const start = i;
    let value = '';
    let quoted = false;
    let hasGlob = false;
    let hasUnquoted = false;

    while (i < command.length) {
      const cur = command[i];
      if (/\s/.test(cur) || cur === '|' || cur === ';' || cur === '&' || cur === '<' || cur === '>' || cur === '(' || cur === ')' || cur === '{' || cur === '}') {
        break;
      }

      if (cur === "'" && !isCmd) {
        quoted = true;
        i += 1;
        let closed = false;
        while (i < command.length) {
          if (command[i] === "'") {
            if (isPs && command[i + 1] === "'") {
              value += "'";
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          value += command[i];
          i += 1;
        }
        if (!closed) {
          unsupported.push({ kind: 'unclosed-quote', token: "'", index: start, detail: 'Single-quoted token is not closed.' });
        }
        continue;
      }

      if (cur === '"') {
        quoted = true;
        i += 1;
        let closed = false;
        while (i < command.length) {
          const qc = command[i];
          if (qc === '"') {
            if ((isPs || isCmd) && command[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          if (isPs && qc === '`') {
            if (i + 1 < command.length) {
              value += command[i + 1];
              i += 2;
              continue;
            }
            unsupported.push({ kind: 'escape', token: '`', index: i, detail: 'Trailing PowerShell escape character.' });
            i += 1;
            continue;
          }
          if (!isPs && !isCmd && qc === '\\') {
            if (i + 1 < command.length && ['"', '\\', '$', '`'].includes(command[i + 1])) {
              value += command[i + 1];
              i += 2;
              continue;
            }
          }
          if (!isCmd && qc === '$') {
            unsupported.push({ kind: 'substitution', token: '$', index: i, detail: 'Variable or subexpression substitution inside double quotes.' });
          }
          if (!isPs && !isCmd && qc === '`') {
            unsupported.push({ kind: 'substitution', token: '`', index: i, detail: 'Command substitution inside double quotes.' });
          }
          if (isCmd && qc === '%') {
            unsupported.push({ kind: 'substitution', token: '%', index: i, detail: 'CMD environment substitution inside double quotes.' });
          }
          if (isPs && (qc === '*' || qc === '?')) {
            hasGlob = true;
          }
          value += qc;
          i += 1;
        }
        if (!closed) {
          unsupported.push({ kind: 'unclosed-quote', token: '"', index: start, detail: 'Double-quoted token is not closed.' });
        }
        continue;
      }

      hasUnquoted = true;
      if (cur === '$' && !isCmd) {
        unsupported.push({ kind: 'substitution', token: '$', index: i, detail: 'Shell variable or subexpression substitution.' });
      } else if (cur === '`') {
        unsupported.push({ kind: isPs ? 'escape' : 'substitution', token: '`', index: i, detail: isPs ? 'Unquoted PowerShell backtick sequence.' : 'Backtick command substitution.' });
      } else if (isCmd && (cur === '%' || cur === '^')) {
        unsupported.push({ kind: 'substitution', token: cur, index: i, detail: 'CMD variable or caret escape sequence.' });
      } else if (!isPs && !isCmd && cur === '\\') {
        if (i + 1 < command.length) {
          value += command[i + 1];
          i += 2;
          continue;
        }
        unsupported.push({ kind: 'escape', token: '\\', index: i, detail: 'Trailing escape slash.' });
        i += 1;
        continue;
      } else if (cur === '~' && value.length === 0 && !quoted) {
        unsupported.push({ kind: 'home-expansion', token: '~', index: i, detail: 'Home directory expansion requires live environment.' });
      } else if (cur === '[' || cur === ']') {
        unsupported.push({ kind: 'unsupported-glob', token: cur, index: i, detail: 'Bracket character classes or PowerShell type literals are outside simple glob scope.' });
      } else if (cur === '*' || cur === '?') {
        if (cur === '*' && command[i + 1] === '*') {
          unsupported.push({ kind: 'unsupported-glob', token: '**', index: i, detail: 'Recursive globstar is outside simple single-segment glob scope.' });
          value += '**';
          i += 2;
          continue;
        }
        hasGlob = true;
      }

      value += cur;
      i += 1;
    }

    const raw = command.slice(start, i);
    tokens.push({ raw, value, quoted, hasGlob, hasUnquoted });
  }

  return { tokens, unsupported };
}

function compileSimpleGlob(pattern, caseInsensitive) {
  let regexSource = '^';
  for (const ch of pattern) {
    if (ch === '*') regexSource += '[^/]*';
    else if (ch === '?') regexSource += '[^/]';
    else regexSource += ch.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }
  regexSource += '$';
  return new RegExp(regexSource, caseInsensitive ? 'i' : '');
}

export function analyze(input) {
  requireRecord(input);
  const command = requireText(input.command, 'command', 65_536);
  if (!command.trim()) throw new InputError('command must not be empty.');
  const rawShell = requireText(input.shell, 'shell', 64).trim().toLowerCase();
  if (!rawShell) throw new InputError('shell must not be empty.');
  const rawCwd = requireText(input.cwd, 'cwd', 4096).trim();
  if (!rawCwd) throw new InputError('cwd must not be empty.');
  const candidatePaths = requireArray(input.candidatePaths, 'candidatePaths', 4096).map((item, idx) => {
    const text = requireText(item, `candidatePaths[${idx}]`, 4096);
    if (!text.trim() || text.includes('\0')) throw new InputError(`candidatePaths[${idx}] must be a valid path string.`);
    return text;
  });

  const windowsStyle = isWindowsShell(rawShell, rawCwd);
  const cwd = normalizeCwd(rawCwd, windowsStyle);

  if (!SUPPORTED_SHELLS.has(rawShell)) {
    return {
      summary: `Unknown command preview: shell '${rawShell}' is outside the supported subset; command was not executed.`,
      status: 'unknown',
      executed: false,
      shell: rawShell,
      cwd,
      executable: null,
      arguments: [],
      resolvedPaths: [],
      unsupportedConstructs: [{ kind: 'unsupported-shell', token: rawShell, index: 0, detail: 'Supported shells are powershell, pwsh, sh, bash, zsh, posix, and cmd.' }],
    };
  }

  const { tokens, unsupported } = scanCommand(command, rawShell);
  if (unsupported.length > 0 || tokens.length === 0) {
    const reasons = [...new Set(unsupported.map(item => item.kind))];
    return {
      summary: `Unknown command preview: unsupported ${reasons.join(', ') || 'empty command'} detected; command was not executed.`,
      status: 'unknown',
      executed: false,
      shell: rawShell,
      cwd,
      executable: null,
      arguments: [],
      resolvedPaths: [],
      unsupportedConstructs: unsupported,
    };
  }

  const normalizedCandidates = candidatePaths.map(raw => {
    const resolved = normalizeLexical(raw, cwd, windowsStyle);
    return {
      raw,
      resolved,
      key: windowsStyle ? resolved.toLowerCase() : resolved,
    };
  });

  const [head, ...rest] = tokens;
  const executable = {
    raw: head.raw,
    value: head.value,
    quoted: head.quoted,
  };

  const resolvedSet = new Set();
  const parsedArgs = rest.map((tok, index) => {
    const isFlag = !tok.quoted && tok.value.startsWith('-') && tok.value.length > 1 && !tok.hasGlob;
    if (isFlag) {
      return {
        index,
        raw: tok.raw,
        value: tok.value,
        quoted: tok.quoted,
        kind: 'flag',
        resolvedPath: null,
        matchedCandidates: [],
      };
    }

    if (tok.hasGlob) {
      const resolvedPattern = normalizeLexical(tok.value, cwd, windowsStyle);
      if (resolvedPattern.includes('**')) {
        return {
          index,
          raw: tok.raw,
          value: tok.value,
          quoted: tok.quoted,
          kind: 'unsupported-glob',
          resolvedPath: resolvedPattern,
          matchedCandidates: [],
        };
      }
      const matcher = compileSimpleGlob(resolvedPattern, windowsStyle);
      const matches = normalizedCandidates.filter(cand => matcher.test(cand.resolved));
      for (const match of matches) resolvedSet.add(match.resolved);
      return {
        index,
        raw: tok.raw,
        value: tok.value,
        quoted: tok.quoted,
        kind: 'glob',
        resolvedPath: resolvedPattern,
        matchedCandidates: matches.map(m => m.raw),
      };
    }

    const resolvedPath = normalizeLexical(tok.value, cwd, windowsStyle);
    const lookupKey = windowsStyle ? resolvedPath.toLowerCase() : resolvedPath;
    const matches = normalizedCandidates.filter(cand => cand.key === lookupKey);
    resolvedSet.add(resolvedPath);
    return {
      index,
      raw: tok.raw,
      value: tok.value,
      quoted: tok.quoted,
      kind: 'literal',
      resolvedPath,
      matchedCandidates: matches.map(m => m.raw),
    };
  });

  if (parsedArgs.some(arg => arg.kind === 'unsupported-glob')) {
    return {
      summary: 'Unknown command preview: recursive globstar after normalization is outside simple glob scope; command was not executed.',
      status: 'unknown',
      executed: false,
      shell: rawShell,
      cwd,
      executable: null,
      arguments: [],
      resolvedPaths: [],
      unsupportedConstructs: [{ kind: 'unsupported-glob', token: '**', index: 0, detail: 'Simple globs only match within a single path segment.' }],
    };
  }

  const resolvedPaths = [...resolvedSet];
  return {
    summary: `Previewed '${executable.value}' (${rawShell}) without execution: ${parsedArgs.length} argument(s), ${resolvedPaths.length} resolved target path(s).`,
    status: 'previewed',
    executed: false,
    shell: rawShell,
    cwd,
    executable,
    arguments: parsedArgs,
    resolvedPaths,
    unsupportedConstructs: [],
  };
}
