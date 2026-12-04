// Enter that an input method used to commit its text (Chinese IME: type letters, Enter to keep
// them as English) must not also send. isComposing alone misses it in WebKit (Safari, the Mac
// app's WKWebView): there compositionend comes first and the keydown after it says
// isComposing=false, with keyCode 229. So also look at keyCode and at how recently a
// composition ended.
let endedAt = -Infinity
if (typeof document !== 'undefined') {
  document.addEventListener('compositionend', () => (endedAt = performance.now()), true)
}

export function imeEnter(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229 || performance.now() - endedAt < 100
}
