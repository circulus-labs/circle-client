// iOS: keep the page inside the area the on-screen keyboard leaves visible.
//
// The keyboard shrinks only the visual viewport; the layout viewport (what `height: 100%` on
// html/body follows) stays full height. So the page kept its full height and WebKit scrolled the
// whole document up to reveal the focused field, taking the top of the conversation and the
// floating status controls off screen, while the composer still sat above the space kept for the
// tab bar, which the keyboard now covers.
//
// While the keyboard is up this sets `body[data-keyboard]` and `--keyboard-viewport` (the visible
// height); app.css sizes the page to it and lets the composer sit on the keyboard. The document is
// held at the top, as it is everywhere else (the page itself never scrolls; see style.css).
//
// A hardware keyboard on its own does not count: no on-screen keyboard comes up, the visual
// viewport keeps its size, and the tab bar stays in view, so its space stays reserved.

/** More of the screen covered than this is the on-screen keyboard, not a toolbar or rounding. */
const KEYBOARD_MIN_HEIGHT = 120

export function fitToKeyboard(): void {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  let frame = 0
  const update = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const visible = Math.round(viewport.height)
      const up = root.clientHeight - visible > KEYBOARD_MIN_HEIGHT
      document.body.toggleAttribute('data-keyboard', up)
      if (up) document.body.style.setProperty('--keyboard-viewport', `${visible}px`)
      else document.body.style.removeProperty('--keyboard-viewport')
      if (window.scrollY !== 0) window.scrollTo(0, 0)
    })
  }
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  update()
}
