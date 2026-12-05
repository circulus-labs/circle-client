// The send animation's hand-off. When you press Enter, the composer notes where the first line of
// your text sat on screen; when that message appears in the conversation, it starts from there
// and flies into place (Conversation), so the text seems to leave the box and become the bubble.
export interface Launch {
  text: string
  /** Where the text's first line began, in viewport pixels. */
  x: number
  y: number
  at: number
}

let pending: Launch | null = null

/** Called by the composer just before it clears the box. */
export function markLaunch(input: HTMLTextAreaElement, text: string): void {
  const rect = input.getBoundingClientRect()
  const style = getComputedStyle(input)
  pending = {
    text,
    x: rect.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth),
    y: rect.top + parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth) - input.scrollTop,
    at: performance.now(),
  }
}

/** The launch for a message that just appeared, if it is the one just sent from here. */
export function takeLaunch(text: string): Launch | null {
  const launch = pending
  if (!launch || launch.text !== text || performance.now() - launch.at > 2000) return null
  pending = null
  return launch
}
