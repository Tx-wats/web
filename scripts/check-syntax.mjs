#!/usr/bin/env node
/**
 * Fast syntax and conflict-marker gate.
 *
 * - Fails on leftover merge conflict markers (<<<<<<<, =======, >>>>>>>) in tracked source files.
 * - Parses every tracked .ts / .tsx file with esbuild and prints one line per failure.
 *
 * Exits nonzero if any problem is found.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { extname } from 'node:path';
import { transformSync } from 'esbuild';

const CONFLICT_MARKER_RE = /^(<{7}|={7}|>{7})(\s|$)/;
const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.css',
  '.html',
]);
const PARSE_EXTENSIONS = new Set(['.ts', '.tsx']);

function listTrackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.split('\0').filter(Boolean);
  } catch (err) {
    console.error(`check-syntax: failed to list tracked files: ${err.message}`);
    process.exit(2);
  }
}

function checkConflictMarkers(files) {
  const failures = [];
  for (const file of files) {
    if (!SOURCE_EXTENSIONS.has(extname(file))) continue;
    if (!existsSync(file)) continue;

    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }

    if (!content.includes('<<<<<<<') && !content.includes('=======') && !content.includes('>>>>>>>')) {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (CONFLICT_MARKER_RE.test(lines[i])) {
        failures.push(`${file}:${i + 1}: conflict marker found`);
      }
    }
  }
  return failures;
}

function checkSyntax(files) {
  const failures = [];
  for (const file of files) {
    if (!PARSE_EXTENSIONS.has(extname(file))) continue;
    if (!existsSync(file)) continue;

    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch (err) {
      failures.push(`${file}: unable to read file (${err.message})`);
      continue;
    }

    const loader = extname(file) === '.tsx' ? 'tsx' : 'ts';
    try {
      transformSync(content, {
        loader,
        sourcefile: file,
        format: 'esm',
        logLevel: 'silent',
      });
    } catch (err) {
      const firstError = err?.errors?.[0];
      if (firstError) {
        const loc = firstError.location;
        const where = loc ? `${file}:${loc.line}:${loc.column}` : file;
        failures.push(`${where}: ${firstError.text}`);
      } else {
        const message = String(err?.message ?? err).split('\n')[0];
        failures.push(`${file}: ${message}`);
      }
    }
  }
  return failures;
}

const files = listTrackedFiles();
const failures = [...checkConflictMarkers(files), ...checkSyntax(files)];

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure);
  }
  console.error(`\ncheck-syntax: ${failures.length} problem(s) found.`);
  process.exit(1);
}

console.log('check-syntax: no conflict markers or syntax errors found.');