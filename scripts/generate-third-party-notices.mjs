#!/usr/bin/env node
/**
 * Generate THIRD_PARTY_NOTICES.md from the direct dependencies in package.json.
 *
 * Run from the repository root after `npm install`:
 *   node scripts/generate-third-party-notices.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const deps = {
  ...(pkg.dependencies ?? {}),
  ...(pkg.devDependencies ?? {}),
};

const names = Object.keys(deps).sort((a, b) => a.localeCompare(b));
const sections = [];
const missing = [];

for (const name of names) {
  const dir = path.join(root, 'node_modules', name);
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    missing.push(`${name} (package.json missing; run npm install)`);
    continue;
  }
  const meta = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const license =
    typeof meta.license === 'string'
      ? meta.license
      : meta.license?.type || (Array.isArray(meta.licenses) ? meta.licenses.map((l) => l.type || l).join(', ') : '') || 'UNKNOWN';
  const repo =
    (typeof meta.repository === 'string' && meta.repository) ||
    meta.repository?.url ||
    meta.homepage ||
    '';
  const cleanRepo = String(repo)
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');

  let licenseFiles = [];
  try {
    licenseFiles = fs
      .readdirSync(dir)
      .filter((file) => /^(LICEN[CS]E|COPYING)/i.test(file))
      .sort();
  } catch {
    licenseFiles = [];
  }

  let body = `### ${name}@${meta.version}\n\n- License: ${license}\n`;
  if (cleanRepo) body += `- Repository: ${cleanRepo}\n`;
  if (licenseFiles.length) {
    const text = fs
      .readFileSync(path.join(dir, licenseFiles[0]), 'utf8')
      .replace(/\r\n/g, '\n')
      .trim();
    body += `\n\`\`\`text\n${text}\n\`\`\`\n`;
  } else {
    body += `\nLicense text not bundled in the package; see the package metadata or repository.\n`;
  }
  sections.push(body);
}

const output = `# Third-party notices

S.M.U.V.E. 2.0 includes the following third-party open-source packages. Each
package remains under its own license. This file is generated from
\`package.json\` and the installed packages; regenerate it with:

\`\`\`bash
node scripts/generate-third-party-notices.mjs
\`\`\`

## Bundled audio samples

Some Studio presets use FluidR3 GM by Frank Wen, pre-rendered by the MIDI.js
Soundfonts project and shared under CC BY 3.0
(https://creativecommons.org/licenses/by/3.0/). Replacement percussion comes
from the CC0 Sample Pi (https://github.com/alex-esc/sample-pi) and Versilian
Community Sample Library (https://github.com/sgossner/VCSL) collections.
Piano velocity layers use the public-domain Splendid Grand Piano via the
danigb/samples mirror (https://github.com/danigb/samples).

## JavaScript packages (direct dependencies)

${sections.join('\n')}
`;

fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), output, 'utf8');
if (missing.length) {
  console.error('Missing packages:\n' + missing.join('\n'));
  process.exit(1);
}
console.log(`Wrote THIRD_PARTY_NOTICES.md (${names.length} packages)`);
