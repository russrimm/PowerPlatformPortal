// Generates THIRD-PARTY-NOTICES.md from the package manager's own license listing.
//
//   pnpm licenses list --prod --json | node scripts/generate-third-party-notices.mjs > THIRD-PARTY-NOTICES.md
//
// No dependencies: it only reads the JSON that pnpm prints on stdin. The output is
// deterministic (no dates, no local paths), so a re-run on an unchanged lockfile and
// platform produces no diff. Run it after any change to production dependencies.

import { readFileSync } from 'node:fs'

/**
 * Licenses that pnpm reports as "Unknown" or in a form that needs a human note.
 * Each entry records where the answer came from. Keep it short and remove an entry
 * when a package upgrade makes it obsolete.
 */
const NOTES = {
  buffers: {
    license: 'Not verified',
    note: 'The package declares no license and its README has no license section. The upstream repository link (github.com/substack/node-buffers) no longer resolves, so the license could not be confirmed. Pulled in by exceljs > unzipper > binary.',
  },
  semaphore: {
    license: 'MIT (per upstream README and bower.json)',
    note: 'package.json declares no license; the upstream README (github.com/abrkn/semaphore.js) states MIT and bower.json says "license": "MIT". Pulled in by @azure/cosmos.',
  },
  khroma: {
    license: 'MIT (per upstream license file)',
    note: 'package.json declares no license; the upstream repository (github.com/fabiospampinato/khroma) ships an MIT license file. Pulled in by mermaid.',
  },
  duck: {
    license: 'BSD-2-Clause (per upstream)',
    note: 'The registry metadata says "BSD"; the upstream repository (github.com/mwilliamson/duck.js) declares BSD-2-Clause in package.json and ships the 2-clause text. Pulled in by mammoth > lop.',
  },
  gsap: {
    license: "GSAP Standard 'no charge' license (not an OSI license)",
    note: 'Terms: https://gsap.com/standard-license. Review them before redistributing a build that includes this package.',
  },
  jszip: {
    license: 'MIT OR GPL-3.0-or-later (dual licensed)',
    note: 'Used here under the MIT option.',
  },
  dompurify: {
    license: 'MPL-2.0 OR Apache-2.0 (dual licensed)',
    note: 'Used here under the Apache-2.0 option.',
  },
  'caniuse-lite': {
    license: 'CC-BY-4.0',
    note: 'Browser support data, not code. Attribution: Alexis Deveria and contributors, via the Can I use database.',
  },
  pako: {
    license: 'MIT AND Zlib',
    note: 'Two versions are installed.',
  },
}

const prefixNotes = [
  [/^@img\/sharp-(?!libvips)/, 'Optional, platform-specific image-processing binary. It bundles libvips under LGPL-3.0-or-later; the set of platform packages present differs by operating system and CPU.'],
  [/^@img\/sharp-libvips-/, 'Optional, platform-specific libvips shared library (LGPL-3.0-or-later).'],
]

const raw = readFileSync(0, 'utf8')
if (!raw.trim()) {
  console.error('No input. Pipe the output of: pnpm licenses list --prod --json')
  process.exit(1)
}
const byLicense = JSON.parse(raw)

const packages = []
for (const [license, entries] of Object.entries(byLicense)) {
  for (const entry of entries) {
    packages.push({
      name: entry.name,
      versions: [...entry.versions].sort(),
      license,
      homepage: entry.homepage ?? '',
    })
  }
}
packages.sort((a, b) => a.name.localeCompare(b.name, 'en'))

const counts = new Map()
for (const pkg of packages) counts.set(pkg.license, (counts.get(pkg.license) ?? 0) + 1)
const licenseOrder = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))

const cell = value => String(value).replaceAll('|', '\\|').replace(/\s+/g, ' ').trim()
const lines = []
const out = text => lines.push(text)

out('# Third-party notices')
out('')
out('This portal is built on open-source packages. This file lists the **production** dependencies resolved from `pnpm-lock.yaml`, with the license each package declares. It is an inventory, not legal advice. The authoritative license text for each package is the one shipped inside that package. The project\'s own code is under the [MIT License](LICENSE).')
out('')
out('Brand and icon assets are covered separately in [docs/ASSETS-AND-TRADEMARKS.md](docs/ASSETS-AND-TRADEMARKS.md): the repository ships no third-party brand or icon files, and `public/` holds one original icon.')
out('')
out('## Regenerate')
out('')
out('```powershell')
out('pnpm licenses list --prod --json | node scripts/generate-third-party-notices.mjs > THIRD-PARTY-NOTICES.md')
out('```')
out('')
out('Run it after any change to production dependencies. The output has no dates or local paths. Platform-specific optional packages (for example the `@img/sharp-*` binaries) appear only for the operating system that generated the list.')
out('')
out('Not covered: development-only dependencies, and the separate dependency set of the optional Managed Apps worker build (`tools/managed-apps/build/package-lock.json`).')
out('')
out('## Summary')
out('')
out(`${packages.length} production packages.`)
out('')
out('| License (as declared) | Packages |')
out('| --- | ---: |')
for (const [license, count] of licenseOrder) out(`| ${cell(license)} | ${count} |`)
out('')
out('## Packages that need a note')
out('')
out('These declare no license, an unusual one, or a choice between licenses.')
out('')
out('| Package | Version | License | Note |')
out('| --- | --- | --- | --- |')
const noted = packages.filter(pkg => NOTES[pkg.name] || prefixNotes.some(([pattern]) => pattern.test(pkg.name)))
for (const pkg of noted) {
  const explicit = NOTES[pkg.name]
  const prefix = prefixNotes.find(([pattern]) => pattern.test(pkg.name))
  const license = explicit?.license ?? pkg.license
  const note = explicit?.note ?? prefix[1]
  out(`| ${cell(pkg.name)} | ${cell(pkg.versions.join(', '))} | ${cell(license)} | ${cell(note)} |`)
}
out('')
out('## All production packages')
out('')
out('| Package | Version | License | Homepage |')
out('| --- | --- | --- | --- |')
for (const pkg of packages) {
  out(`| ${cell(pkg.name)} | ${cell(pkg.versions.join(', '))} | ${cell(pkg.license)} | ${pkg.homepage ? cell(pkg.homepage) : ''} |`)
}
out('')

process.stdout.write(lines.join('\n'))
