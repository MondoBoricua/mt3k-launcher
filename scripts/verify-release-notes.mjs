import assert from 'node:assert/strict'
import { releaseNotes } from './release-notes.mjs'

const version = '0.1.4-mt3k.2'
const changelog = [
  '## 0.1.4-mt3k.25',
  'Otra versión',
  '## ' + version,
  'Base: anterior',
  '### Cambios',
  '**Descarga** *.exe y *.zip para *Windows*.',
  '[Guía](https://example.org/wiki/Windows_(PC)) y [ayuda](https://example.org).',
  '## 0.1.4-mt3k.1',
  'Anterior'
].join('\r\n')
const notes = releaseNotes(changelog, version)
assert.equal(notes.split('\n\n')[0], 'Cambios\nDescarga *.exe y *.zip para Windows.\nGuía y ayuda.')
assert.match(notes, /\n\nInstalación: .*SHA256SUMS.txt\.\n$/)
assert.throws(() => releaseNotes(changelog, '0.1.4-mt3k.3'), /no section/)
assert.throws(() => releaseNotes('## A\nBase: B\n\n## B\nAlgo', 'A'), /is empty/)
console.log('Release notes: wildcards, links, emphasis, CRLF, exact version, missing and empty sections passed')
