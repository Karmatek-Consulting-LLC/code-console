import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { api } from './util.ts'

// One subscription for the whole window, fanned out to whichever terminal owns the id.
const sinks = new Map<string, (data: string) => void>()
api.onPtyData((id, data) => sinks.get(id)?.(data))

const THEME = {
  background: '#161b26', foreground: '#d5dbe6', cursor: '#f0b354', cursorAccent: '#161b26',
  selectionBackground: '#3a4a6b',
  black: '#1c2331', red: '#e8756b', green: '#7fcf8a', yellow: '#f0b354', blue: '#7aa5ee',
  magenta: '#c49be8', cyan: '#56c7b3', white: '#c3cad8',
  brightBlack: '#5d6880', brightRed: '#f19b93', brightGreen: '#a4e0ac', brightYellow: '#f6cb85',
  brightBlue: '#a3c1f5', brightMagenta: '#d9bdf1', brightCyan: '#8adccc', brightWhite: '#f1f4f9',
}

export function TerminalPane({ ptyId, visible, focused, onUse }: { ptyId: string; visible: boolean; focused: boolean; onUse?: () => void }) {
  const used = useRef(onUse)
  used.current = onUse
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  const fit = useRef<FitAddon | null>(null)

  useEffect(() => {
    let disposed = false
    const t = new XTerm({
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 20000,
      allowProposedApi: true,
      theme: THEME,
    })
    const f = new FitAddon()
    t.loadAddon(f)
    term.current = t
    fit.current = f

    // Shift+Enter inserts a newline in Claude's prompt instead of sending it.
    t.attachCustomKeyEventHandler((e) => {
      if (e.key !== 'Enter' || !e.shiftKey) return true
      // One key arrives as keydown, keypress and keyup. All three must be swallowed, or the
      // terminal sends its own plain Enter after ours and the message is submitted.
      if (e.type === 'keydown') api.write(ptyId, '\x1b\r')
      e.preventDefault()
      return false
    })
    t.onData((d) => api.write(ptyId, d))
    // Keystrokes and pastes mean the tab is in use (onData alone also fires for the terminal's automatic replies).
    t.onKey(() => used.current?.())
    const onPaste = () => used.current?.()
    host.current?.addEventListener('paste', onPaste)
    t.onResize(({ cols, rows }) => api.resize(ptyId, cols, rows))

    // Open only once the terminal font is ready, or xterm measures the fallback's cell width.
    void document.fonts.load('13px "JetBrains Mono"').catch(() => {}).then(async () => {
      if (disposed || !host.current) return
      t.open(host.current)
      const past = await api.replay(ptyId)
      if (disposed) return
      if (past) t.write(past)
      sinks.set(ptyId, (d) => t.write(d))
      doFit()
    })

    const doFit = () => {
      const el = host.current
      if (!el || el.offsetWidth < 40 || el.offsetHeight < 40) return
      try { f.fit() } catch {}
    }
    const ro = new ResizeObserver(() => doFit())
    if (host.current) ro.observe(host.current)

    return () => {
      disposed = true
      ro.disconnect()
      host.current?.removeEventListener('paste', onPaste)
      sinks.delete(ptyId)
      t.dispose()
    }
  }, [ptyId])

  useEffect(() => {
    if (!visible) return
    const id = requestAnimationFrame(() => {
      try { fit.current?.fit() } catch {}
      if (focused) term.current?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [visible, focused])

  return <div className="term" ref={host} onMouseDown={() => term.current?.focus()} />
}
