// Prints the CHANGELOG.md section of one version as plain text, for the GitHub
// release body. The in-app update prompt shows that body as it is, so Markdown
// markers are removed.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const CHANGELOG = join(dirname(fileURLToPath(import.meta.url)), '..', 'CHANGELOG.md')
const INSTALL_NOTE =
  'Instalación: descarga MT3K-Launcher-Setup-*.exe. El instalador no está firmado, así que ' +
  'Windows SmartScreen avisa una vez (Más información > Ejecutar de todas formas). ' +
  'Puedes comprobar la descarga con SHA256SUMS.txt.'

export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/)
  const start = lines.indexOf(`## ${version}`)
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith('## '))
  const body = (end < 0 ? rest : rest.slice(0, end))
    .filter((line) => !line.startsWith('Base: '))
    .map((line) =>
      line
        .replace(/^#{3,}\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*(?!\.)([^*\s](?:[^*]*[^*\s])?)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))+\)/g, '$1')
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!body) throw new Error(`The CHANGELOG.md section for ${version} is empty`)
  return `${body}\n\n${INSTALL_NOTE}\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = (process.argv[2] ?? '').replace(/^v/, '')
  if (!version) {
    console.error('usage: node scripts/release-notes.mjs <version> [output file]')
    process.exit(2)
  }
  const notes = releaseNotes(readFileSync(CHANGELOG, 'utf8'), version)
  // Written by Node so the text stays UTF-8 whatever the shell's code page is.
  if (process.argv[3]) writeFileSync(process.argv[3], notes, 'utf8')
  else process.stdout.write(notes)
}
