// Spring animation, parameterised the way Apple describes springs ("Animate with springs",
// WWDC23): a perceptual `duration` (seconds) and a `bounce` (0 = no overshoot, 0.3 = lively).
// With mass 1 that is stiffness (2π / duration)² and damping 4π (1 − bounce) / duration.
//
// A spring keeps its velocity when the target moves mid-flight, so a shape that is still growing
// can turn and shrink without a jolt: CSS transitions restart from rest instead.
import { useLayoutEffect, useRef, type RefObject } from 'react'

export interface Spring {
  duration: number
  bounce: number
}

/** The island's default: quick, with a little overshoot. */
export const ISLAND_SPRING: Spring = { duration: 0.5, bounce: 0.22 }

export interface Box {
  w: number
  h: number
  r: number
}

const KEYS = ['w', 'h', 'r'] as const
const STEP = 1 / 240
const REST = 0.05

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

function apply(el: HTMLElement, box: Box): void {
  el.style.width = `${Math.max(0, box.w)}px`
  el.style.height = `${Math.max(0, box.h)}px`
  el.style.borderRadius = `${Math.max(0, box.r)}px`
}

/**
 * Drives `ref`'s width, height and border radius towards `target` on a spring. The first target
 * is applied at once; later ones animate from wherever the box is, at whatever speed it has.
 * Styles are written directly, so a frame costs no React render.
 */
export function useSpringBox(ref: RefObject<HTMLElement | null>, target: Box | null, spring: Spring = ISLAND_SPRING): void {
  const state = useRef<{ x: Box; v: Box } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !target) return
    if (!state.current || reducedMotion()) {
      state.current = { x: { ...target }, v: { w: 0, h: 0, r: 0 } }
      apply(el, target)
      return
    }
    const stiffness = (2 * Math.PI / spring.duration) ** 2
    const damping = (4 * Math.PI * (1 - spring.bounce)) / spring.duration
    let last = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const s = state.current!
      // A frame's time is when the frame began, which can be before the effect ran: never step
      // backwards. A tab in the background gets no frames; never jump more than two frames' worth.
      const dt = Math.min(Math.max(0, now - last) / 1000, 1 / 30)
      last = Math.max(last, now)
      if (dt === 0) {
        frame = requestAnimationFrame(tick)
        return
      }
      const steps = Math.max(1, Math.ceil(dt / STEP))
      const h = dt / steps
      for (let i = 0; i < steps; i++) {
        for (const key of KEYS) {
          const a = -stiffness * (s.x[key] - target[key]) - damping * s.v[key]
          s.v[key] += a * h
          s.x[key] += s.v[key] * h
        }
      }
      if (KEYS.every(key => Math.abs(s.x[key] - target[key]) < REST && Math.abs(s.v[key]) < REST)) {
        state.current = { x: { ...target }, v: { w: 0, h: 0, r: 0 } }
        apply(el, target)
        return
      }
      apply(el, s.x)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.w, target?.h, target?.r, spring.duration, spring.bounce])
}

/**
 * Runs a spring from 0 to 1 and calls `frame` with the progress each animation frame (it can pass
 * 1 when the spring has bounce). Ends with `frame(1)`. Returns a function that stops it there.
 */
export function runSpring(spring: Spring, frame: (progress: number) => void, done?: () => void): () => void {
  const stiffness = (2 * Math.PI / spring.duration) ** 2
  const damping = (4 * Math.PI * (1 - spring.bounce)) / spring.duration
  let x = 0
  let v = 0
  let last = performance.now()
  let id = 0
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    cancelAnimationFrame(id)
    frame(1)
    done?.()
  }
  const tick = (now: number) => {
    const dt = Math.min(Math.max(0, now - last) / 1000, 1 / 30)
    last = Math.max(last, now)
    const steps = Math.max(1, Math.ceil(dt / STEP))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      v += (-stiffness * (x - 1) - damping * v) * h
      x += v * h
    }
    if (Math.abs(x - 1) < 0.001 && Math.abs(v) < 0.01) return finish()
    frame(x)
    id = requestAnimationFrame(tick)
  }
  frame(0)
  id = requestAnimationFrame(tick)
  return finish
}

export { reducedMotion }
