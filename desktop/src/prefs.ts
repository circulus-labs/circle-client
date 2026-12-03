// Display preferences kept on this device (like the panel open last time); storage may be unavailable.
import { useSyncExternalStore } from 'react'

const VERBOSE_KEY = 'circle.verbose'
const listeners = new Set<() => void>()

function readVerbose(): boolean {
  try {
    return localStorage.getItem(VERBOSE_KEY) === '1'
  } catch {
    return false
  }
}

let verbose = readVerbose()

/**
 * 详细模式: every tool call as a row in the conversation. Off by default: the island names the
 * step the agent is on, which is enough to follow along.
 */
export function useVerbose(): boolean {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => verbose,
  )
}

export function setVerbose(on: boolean): void {
  verbose = on
  try {
    localStorage.setItem(VERBOSE_KEY, on ? '1' : '0')
  } catch {
    // only for this session; harmless
  }
  listeners.forEach(l => l())
}
