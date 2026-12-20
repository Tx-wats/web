import fs from 'fs'
import path from 'path'

/**
 * Guards against #369: a `txwatch_` storage key string literal introduced
 * outside `lib/storageKeys.ts` (and thus skipped by backup, reset, and
 * documentation, which all enumerate `TXWATCH_KEYS`).
 */
describe('storage key registry', () => {
  const root = path.resolve(__dirname, '../..')
  const scanDirs = ['app', 'lib', 'components', 'hooks']
  const skipFiles = [path.join(root, 'lib', 'storageKeys.ts')]
  const literalPattern = /['"`]txwatch_[a-zA-Z0-9_]*['"`]/g

  function collectFiles(dir: string, out: string[]) {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('__tests__')) continue
        collectFiles(full, out)
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(full)
      }
    }
  }

  it('has no txwatch_ key literals outside lib/storageKeys.ts', () => {
    const files: string[] = []
    for (const dir of scanDirs) collectFiles(path.join(root, dir), files)

    const offenders: string[] = []
    for (const file of files) {
      if (skipFiles.includes(file)) continue
      const content = fs.readFileSync(file, 'utf8')
      const matches = content.match(literalPattern)
      if (matches) {
        offenders.push(`${path.relative(root, file)}: ${matches.join(', ')}`)
      }
    }

    expect(offenders).toEqual([])
  })
})
