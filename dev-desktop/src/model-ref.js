// "provider/model" → dsh route, following the convention in circle-docs/architecture.md
// (reference implementation: circle-agent host/src/model-ref.ts). Kept as a small copy so this
// test client has no cross-repo imports.

export const DEFAULT_PROVIDER = 'deepseek-official'
export const DEFAULT_MODEL_REF = 'deepseek/deepseek-flash'
export const PROVIDER_ALIASES = Object.freeze({ deepseek: 'deepseek-official' })

/** @returns {{ provider: string, model: string }} */
export function parseModelRef(ref) {
  const text = String(ref ?? '').trim()
  if (!text) throw new Error('model reference is empty; expected "provider/model"')
  const slash = text.indexOf('/')
  if (slash < 0) return { provider: DEFAULT_PROVIDER, model: text }
  const provider = text.slice(0, slash).trim()
  const model = text.slice(slash + 1).trim()
  if (!provider || !model) throw new Error(`invalid model reference "${ref}"; expected "provider/model"`)
  return { provider: PROVIDER_ALIASES[provider] ?? provider, model }
}
