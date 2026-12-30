// node-pty ships a prebuilt helper that some package managers unpack without its
// execute bit, which makes every terminal fail to start. Restore it.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

try {
  const root = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  for (const dir of fs.readdirSync(path.join(root, 'prebuilds'))) {
    const helper = path.join(root, 'prebuilds', dir, 'spawn-helper')
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
  }
} catch {
  // node-pty is not installed yet, or has no prebuilds on this platform.
}
