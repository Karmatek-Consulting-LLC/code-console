// Shell helpers shared by the terminal and background-session code.

/** Single-quotes a value for the shell. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The environment for a terminal: the user's own, minus anything left over from whatever launched this app. */
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (k === 'CLAUDECODE' || /^CLAUDE_(CODE|JOB|BG|AGENT|SESSION)_/.test(k) || k.startsWith('ELECTRON_')) continue
    // Package-manager settings from however this app was launched; they confuse nvm and friends.
    if (/^npm_/i.test(k) || k === 'INIT_CWD' || k === 'NODE_ENV') continue
    out[k] = v
  }
  return { ...out, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'code-console' }
}
