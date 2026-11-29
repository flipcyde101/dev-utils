import { FixtureInputError } from '../contract.mjs';
// Tool 07: oci-platform-proof
// Compares requested OS/architecture/variant against an explicit selected OCI
// index descriptor, OCI image config, and an exported artifact marker or
// bounded ELF header decoded directly from supplied bytes (64-byte max, no path I/O).
//
// Schema (schemaVersion: 1):
//   requestedPlatform: {os, architecture, variant?}
//   indexDescriptor: {digest, mediaType?, platform: {os, architecture, variant?}} | null
//   imageConfig: {digest?, baseStage: 'scratch'|'non-scratch', os, architecture, variant?, rootfsLayerCount?} | null
//   artifact: null
//     | {kind: 'marker', os, architecture, variant?, format?}
//     | {kind: 'elf', elfHeaderHex? | elfHeaderBase64? | elfHeaderBytes?} (<= 64 bytes)

export const id = '07';
export const name = 'oci-platform-proof';
export const description = 'Compare requested OCI platform, selected index descriptor, image config, and bounded artifact architecture evidence.';

const MAX_ELF_HEADER_BYTES = 64;
const MIN_ELF_HEADER_BYTES = 20;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_RAW_KEYS = new Set([
  'rawlog', 'rawlogs', 'stdout', 'stderr', 'transcript', 'secret', 'secrets',
  'token', 'password', 'credentials', 'apikey', 'privatekey', 'cookie'
]);
const FORBIDDEN_PATH_KEYS = new Set([
  'filepath', 'path', 'elfpath', 'artifactpath', 'layerpath', 'tarpath', 'imagepath', 'rootfspath', 'registryurl'
]);
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
];
const LIVE_TARGET_RE = /^(?:https?|oci|docker):\/\//i;
const ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|etc|var|opt|root|tmp|proc|sys)\b)/;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// Standard ELF e_machine values mapped to OCI architectures.
const ELF_MACHINES = new Map([
  [62, { architecture: 'amd64', requiredClass: 2, allowedVariants: [null, 'v1', 'v2', 'v3', 'v4'] }],
  [183, { architecture: 'arm64', requiredClass: 2, allowedVariants: [null, 'v8'] }],
  [3, { architecture: '386', requiredClass: 1, allowedVariants: [null] }],
  [40, { architecture: 'arm', requiredClass: 1, allowedVariants: [null, 'v5', 'v6', 'v7'] }],
  [243, { architecture: 'riscv64', requiredClass: 2, allowedVariants: [null] }],
  [22, { architecture: 's390x', requiredClass: 2, allowedVariants: [null] }],
  [21, { architecture: 'ppc64', requiredClass: 2, allowedVariants: [null] }]
]);

const ELF_OSABI_COMPAT = new Map([
  [0, ['linux', 'freebsd', 'netbsd', 'openbsd', 'solaris']], // ELFOSABI_NONE / SYSV (standard static Linux/Go binaries)
  [3, ['linux']],                                            // ELFOSABI_LINUX
  [9, ['freebsd']],                                          // ELFOSABI_FREEBSD
  [2, ['netbsd']],                                           // ELFOSABI_NETBSD
  [12, ['openbsd']]                                          // ELFOSABI_OPENBSD
]);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanObjectTree(value, path, depth = 0) {
  if (depth > 10) throw new FixtureInputError(`${path} exceeds maximum nesting depth`);
  if (typeof value === 'string') {
    if (value.length > 2048 || CONTROL_RE.test(value)) {
      throw new FixtureInputError(`${path} must be a bounded printable string`);
    }
    if (SECRET_PATTERNS.some((re) => re.test(value)) || LIVE_TARGET_RE.test(value) || ABS_PATH_RE.test(value)) {
      throw new FixtureInputError(`${path} contains forbidden credential, live target, or file path`);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 256) throw new FixtureInputError(`${path} exceeds maximum array length`);
    for (let i = 0; i < value.length; i += 1) {
      scanObjectTree(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    if (!isPlainObject(value)) throw new FixtureInputError(`${path} must be a plain object`);
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 32) throw new FixtureInputError(`${path} has too many fields`);
    for (const key of keys) {
      if (DANGEROUS_KEYS.has(key)) throw new FixtureInputError(`${path}.${key} is not permitted`);
      const lower = key.toLowerCase();
      if (FORBIDDEN_RAW_KEYS.has(lower)) {
        throw new FixtureInputError(`${path}.${key} contains forbidden raw or credential field`);
      }
      if (FORBIDDEN_PATH_KEYS.has(lower)) {
        throw new FixtureInputError(`${path}.${key} is forbidden; file path dereference is not allowed`);
      }
      scanObjectTree(value[key], `${path}.${key}`, depth + 1);
    }
  }
}

function parsePlatform(value, path) {
  if (!isPlainObject(value)) throw new FixtureInputError(`${path} must be a platform object`);
  if (typeof value.os !== 'string' || !TOKEN_RE.test(value.os)) {
    throw new FixtureInputError(`${path}.os must be a lowercase OCI OS identifier`);
  }
  if (typeof value.architecture !== 'string' || !TOKEN_RE.test(value.architecture)) {
    throw new FixtureInputError(`${path}.architecture must be a lowercase OCI architecture identifier`);
  }
  let variant = null;
  if (value.variant !== undefined && value.variant !== null) {
    if (typeof value.variant !== 'string' || !TOKEN_RE.test(value.variant)) {
      throw new FixtureInputError(`${path}.variant must be a lowercase OCI variant string or null`);
    }
    variant = value.variant;
  }
  return { os: value.os, architecture: value.architecture, variant };
}

function requireDigest(value, path) {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) {
    throw new FixtureInputError(`${path} must be a sha256:<64 lowercase hex> digest`);
  }
  return value;
}

function extractBoundedBytes(artifact, path) {
  const encodings = ['elfHeaderHex', 'elfHeaderBase64', 'elfHeaderBytes'].filter(
    (key) => artifact[key] !== undefined
  );
  if (encodings.length !== 1) {
    throw new FixtureInputError(`${path} must supply exactly one of elfHeaderHex, elfHeaderBase64, or elfHeaderBytes`);
  }
  const key = encodings[0];
  let buf;
  if (key === 'elfHeaderHex') {
    const hex = artifact.elfHeaderHex;
    if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new FixtureInputError(`${path}.elfHeaderHex must be an even-length hexadecimal string`);
    }
    if (hex.length > MAX_ELF_HEADER_BYTES * 2) {
      throw new FixtureInputError(`${path}.elfHeaderHex exceeds 64 byte maximum`);
    }
    buf = Buffer.from(hex, 'hex');
  } else if (key === 'elfHeaderBase64') {
    const b64 = artifact.elfHeaderBase64;
    if (typeof b64 !== 'string' || b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
      throw new FixtureInputError(`${path}.elfHeaderBase64 must be a valid base64 string`);
    }
    buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > MAX_ELF_HEADER_BYTES) {
      throw new FixtureInputError(`${path}.elfHeaderBase64 must decode to 1..64 bytes`);
    }
  } else {
    const arr = artifact.elfHeaderBytes;
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new FixtureInputError(`${path}.elfHeaderBytes must be a non-empty byte array`);
    }
    if (arr.length > MAX_ELF_HEADER_BYTES) {
      throw new FixtureInputError(`${path}.elfHeaderBytes exceeds 64 byte maximum`);
    }
    for (let i = 0; i < arr.length; i += 1) {
      if (!Number.isInteger(arr[i]) || arr[i] < 0 || arr[i] > 255) {
        throw new FixtureInputError(`${path}.elfHeaderBytes[${i}] must be an integer 0..255`);
      }
    }
    buf = Buffer.from(arr);
  }
  return { bytes: buf, sourceField: `${path}.${key}` };
}

/**
 * Decode a bounded ELF header (up to 64 bytes) from a Buffer or Uint8Array without I/O.
 */
export function decodeElfHeader(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new FixtureInputError('ELF header bytes must be a Uint8Array or Buffer');
  }
  if (bytes.length > MAX_ELF_HEADER_BYTES) {
    throw new FixtureInputError('ELF header exceeds 64 byte maximum');
  }
  if (bytes.length < MIN_ELF_HEADER_BYTES) {
    return { valid: false, reason: 'ELF header requires at least 20 bytes to read e_machine.' };
  }
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    return { valid: false, reason: 'Supplied header bytes do not start with ELF magic 0x7f454c46.' };
  }
  const eiClass = bytes[4];
  if (eiClass !== 1 && eiClass !== 2) {
    return { valid: false, reason: 'ELF EI_CLASS must be 1 (32-bit) or 2 (64-bit).' };
  }
  const eiData = bytes[5];
  if (eiData !== 1 && eiData !== 2) {
    return { valid: false, reason: 'ELF EI_DATA must be 1 (little-endian) or 2 (big-endian).' };
  }
  const eiVersion = bytes[6];
  if (eiVersion !== 1) {
    return { valid: false, reason: 'ELF EI_VERSION must be 1.' };
  }
  const eiOsAbi = bytes[7];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = eiData === 1;
  const eType = view.getUint16(16, littleEndian);
  const eMachine = view.getUint16(18, littleEndian);

  const spec = ELF_MACHINES.get(eMachine);
  if (!spec) {
    return { valid: false, reason: `Unsupported ELF e_machine code ${eMachine}.` };
  }
  if (spec.requiredClass !== eiClass) {
    return { valid: false, reason: `ELF class ${eiClass} conflicts with e_machine ${eMachine}.` };
  }

  let architecture = spec.architecture;
  if (eMachine === 21 && littleEndian) {
    architecture = 'ppc64le';
  }

  return {
    valid: true,
    bits: eiClass === 2 ? 64 : 32,
    endianness: littleEndian ? 'little' : 'big',
    osAbiCode: eiOsAbi,
    compatibleOs: ELF_OSABI_COMPAT.get(eiOsAbi) ?? null,
    eType,
    eMachine,
    architecture,
    allowedVariants: spec.allowedVariants,
    byteLength: bytes.length
  };
}

function variantsMatch(requestedVariant, observedVariant, arch) {
  if (requestedVariant === observedVariant) return true;
  // In OCI Image Spec, arm64 without explicit variant and arm64/v8 are canonically equivalent
  // only when neither side claims a conflicting variant such as v7; keep explicit v8 vs null strict
  // when requestedPlatform explicitly asked for a variant and descriptor/config omitted it.
  if (requestedVariant === null && observedVariant === 'v8' && arch === 'arm64') return true;
  return false;
}

function compareDeclaredPlatform(requested, observed, code, path, surfaceLabel, findings) {
  const mismatches = [];
  if (observed.os !== requested.os) {
    mismatches.push(`os ${observed.os} != ${requested.os}`);
  }
  if (observed.architecture !== requested.architecture) {
    mismatches.push(`architecture ${observed.architecture} != ${requested.architecture}`);
  }
  if (!variantsMatch(requested.variant, observed.variant, requested.architecture)) {
    mismatches.push(`variant ${observed.variant ?? 'none'} != ${requested.variant ?? 'none'}`);
  }
  if (mismatches.length > 0) {
    findings.push({
      code,
      path,
      message: `${surfaceLabel} disagrees with requested platform (${mismatches.join(', ')}).`
    });
    return false;
  }
  return true;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input must be a plain object');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1');
  scanObjectTree(input, 'input');

  const requestedPlatform = parsePlatform(input.requestedPlatform, 'requestedPlatform');

  let indexDescriptor = null;
  if (input.indexDescriptor !== undefined && input.indexDescriptor !== null) {
    if (!isPlainObject(input.indexDescriptor)) {
      throw new FixtureInputError('indexDescriptor must be an object or null');
    }
    const digest = requireDigest(input.indexDescriptor.digest, 'indexDescriptor.digest');
    const mediaType = input.indexDescriptor.mediaType === undefined
      ? null
      : String(input.indexDescriptor.mediaType);
    const platform = parsePlatform(input.indexDescriptor.platform, 'indexDescriptor.platform');
    indexDescriptor = { digest, mediaType, platform };
  } else if (input.indexDescriptor === undefined) {
    throw new FixtureInputError('indexDescriptor must be explicitly provided (object or null)');
  }

  let imageConfig = null;
  if (input.imageConfig !== undefined && input.imageConfig !== null) {
    if (!isPlainObject(input.imageConfig)) {
      throw new FixtureInputError('imageConfig must be an object or null');
    }
    const baseStage = input.imageConfig.baseStage;
    if (baseStage !== 'scratch' && baseStage !== 'non-scratch') {
      throw new FixtureInputError('imageConfig.baseStage must be scratch or non-scratch');
    }
    const digest = input.imageConfig.digest === undefined
      ? null
      : requireDigest(input.imageConfig.digest, 'imageConfig.digest');
    const platform = parsePlatform(input.imageConfig, 'imageConfig');
    let rootfsLayerCount = null;
    if (input.imageConfig.rootfsLayerCount !== undefined) {
      if (!Number.isInteger(input.imageConfig.rootfsLayerCount) || input.imageConfig.rootfsLayerCount < 0) {
        throw new FixtureInputError('imageConfig.rootfsLayerCount must be a nonnegative integer');
      }
      rootfsLayerCount = input.imageConfig.rootfsLayerCount;
    }
    imageConfig = { digest, baseStage, platform, rootfsLayerCount };
  } else if (input.imageConfig === undefined) {
    throw new FixtureInputError('imageConfig must be explicitly provided (object or null)');
  }

  if (input.artifact === undefined) {
    throw new FixtureInputError('artifact must be explicitly provided (object or null)');
  }

  let artifactKind = null;
  let markerPlatform = null;
  let elfInput = null;
  if (input.artifact !== null) {
    if (!isPlainObject(input.artifact)) throw new FixtureInputError('artifact must be an object or null');
    if (input.artifact.kind === 'marker') {
      artifactKind = 'marker';
      markerPlatform = parsePlatform(input.artifact, 'artifact');
    } else if (input.artifact.kind === 'elf') {
      artifactKind = 'elf';
      elfInput = extractBoundedBytes(input.artifact, 'artifact');
    } else {
      throw new FixtureInputError('artifact.kind must be marker or elf');
    }
  }

  const findings = [];
  let hasDefiniteFailure = false;
  let hasUnknown = false;

  if (indexDescriptor === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_INDEX_DESCRIPTOR',
      path: 'indexDescriptor',
      message: 'Selected OCI index descriptor was not supplied.'
    });
  } else if (!compareDeclaredPlatform(
    requestedPlatform,
    indexDescriptor.platform,
    'INDEX_PLATFORM_MISMATCH',
    'indexDescriptor.platform',
    'Selected OCI index descriptor',
    findings
  )) {
    hasDefiniteFailure = true;
  }

  if (imageConfig === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_IMAGE_CONFIG',
      path: 'imageConfig',
      message: 'OCI image configuration metadata was not supplied.'
    });
  } else if (!compareDeclaredPlatform(
    requestedPlatform,
    imageConfig.platform,
    'CONFIG_PLATFORM_MISMATCH',
    'imageConfig',
    `OCI image config (${imageConfig.baseStage})`,
    findings
  )) {
    hasDefiniteFailure = true;
  }

  let artifactSummary = null;
  if (artifactKind === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_ARTIFACT_EVIDENCE',
      path: 'artifact',
      message: 'Exported artifact marker or bounded ELF header bytes were not supplied.'
    });
  } else if (artifactKind === 'marker') {
    artifactSummary = {
      kind: 'marker',
      os: markerPlatform.os,
      architecture: markerPlatform.architecture,
      variant: markerPlatform.variant
    };
    if (!compareDeclaredPlatform(
      requestedPlatform,
      markerPlatform,
      'ARTIFACT_PLATFORM_MISMATCH',
      'artifact',
      'Exported artifact marker',
      findings
    )) {
      hasDefiniteFailure = true;
    }
  } else {
    const decoded = decodeElfHeader(elfInput.bytes);
    if (!decoded.valid) {
      hasDefiniteFailure = true;
      artifactSummary = { kind: 'elf', valid: false };
      findings.push({
        code: 'INVALID_ELF_HEADER',
        path: elfInput.sourceField,
        message: decoded.reason
      });
    } else {
      artifactSummary = {
        kind: 'elf',
        valid: true,
        bits: decoded.bits,
        endianness: decoded.endianness,
        architecture: decoded.architecture,
        osAbiCode: decoded.osAbiCode,
        byteLength: decoded.byteLength
      };
      const mismatches = [];
      if (decoded.architecture !== requestedPlatform.architecture) {
        mismatches.push(`architecture ${decoded.architecture} (${decoded.bits}-bit) != ${requestedPlatform.architecture}`);
      }
      if (!decoded.compatibleOs || !decoded.compatibleOs.includes(requestedPlatform.os)) {
        mismatches.push(`ELF OSABI ${decoded.osAbiCode} incompatible with ${requestedPlatform.os}`);
      }
      if (decoded.architecture === requestedPlatform.architecture &&
          !decoded.allowedVariants.includes(requestedPlatform.variant)) {
        mismatches.push(`variant ${requestedPlatform.variant} incompatible with ELF ${decoded.architecture}`);
      }
      if (mismatches.length > 0) {
        hasDefiniteFailure = true;
        findings.push({
          code: 'ARTIFACT_PLATFORM_MISMATCH',
          path: elfInput.sourceField,
          message: `Decoded ELF header disagrees with requested platform (${mismatches.join(', ')}).`
        });
      }
    }
  }

  const status = hasDefiniteFailure ? 'fail' : hasUnknown ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      evidenceScope: 'supplied-fixture-only',
      registryValidated: false,
      buildExecuted: false,
      baseStage: imageConfig ? imageConfig.baseStage : null,
      requestedPlatform,
      descriptorPlatform: indexDescriptor ? indexDescriptor.platform : null,
      configPlatform: imageConfig ? imageConfig.platform : null,
      artifact: artifactSummary
    }
  };
}
