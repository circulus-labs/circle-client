// Scanning a pairing QR code in the browser, for the web app on phones and tablets: the same
// `scanner` the Tauri app gets from its barcode plugin. Welcome.tsx draws its overlay (the frame,
// 取消) over a transparent page while scanning (body.scanning); the camera picture goes underneath
// as a full-screen <video>, the way the native camera sits under the webview.
//
// The browser's own BarcodeDetector decodes where there is one (Chrome on Android); Safari has
// none, so jsQR does it there, loaded only when scanning starts.

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> }
type DetectorClass = { new (options: { formats: string[] }): Detector; getSupportedFormats?(): Promise<string[]> }

/** How often a frame is decoded: often enough to feel instant, without keeping a core busy. */
const INTERVAL_MS = 120
/** Frames are decoded at most this wide: a QR code that fills the frame needs far fewer pixels. */
const DECODE_WIDTH = 720

const CANCELLED = '已取消'

async function decoder(): Promise<(video: HTMLVideoElement) => Promise<string | undefined>> {
  const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector
  const formats: string[] = (await Native?.getSupportedFormats?.().catch(() => [])) ?? []
  if (Native && formats.includes('qr_code')) {
    const detector = new Native({ formats: ['qr_code'] })
    return async video => (await detector.detect(video))[0]?.rawValue
  }
  const { default: jsQR } = await import('jsqr')
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  return async video => {
    const scale = Math.min(1, DECODE_WIDTH / video.videoWidth)
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    if (!canvas.width || !canvas.height) return undefined
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data || undefined
  }
}

function cameraError(error: unknown): Error {
  const name = (error as { name?: string }).name
  if (name === 'NotAllowedError' || name === 'SecurityError') return new Error('没有相机权限：在浏览器的网站设置里允许使用相机，或者粘贴配对码。')
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('这台设备没有能用的相机，请粘贴配对码。')
  if (name === 'NotReadableError') return new Error('相机正被别的 app 占用，关掉它再试，或者粘贴配对码。')
  return error instanceof Error ? error : new Error(String(error))
}

/** A scanner for this browser, or undefined where scanning makes no sense (no camera API, a desktop). */
export function webScanner(touch: boolean): { scan(): Promise<string>; cancel(): Promise<void> } | undefined {
  if (!touch || !globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) return undefined
  let stop: ((reason?: Error) => void) | undefined

  return {
    scan: () =>
      new Promise<string>((resolve, reject) => {
        stop?.(new Error(CANCELLED))
        let stream: MediaStream | undefined
        let timer = 0
        const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true })
        video.className = 'scan-video'
        video.setAttribute('playsinline', '')
        const finish = (reason?: Error, text?: string) => {
          if (stop !== finish) return
          stop = undefined
          clearTimeout(timer)
          stream?.getTracks().forEach(track => track.stop())
          video.remove()
          if (reason) reject(reason)
          else resolve(text!)
        }
        stop = finish
        void (async () => {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
            if (stop !== finish) return void stream.getTracks().forEach(track => track.stop())
            video.srcObject = stream
            document.body.append(video)
            await video.play()
            const decode = await decoder()
            const tick = async () => {
              if (stop !== finish) return
              try {
                const text = video.readyState >= 2 ? await decode(video) : undefined
                if (text) return finish(undefined, text)
              } catch {
                // A frame that cannot be read (the camera still starting): try the next one.
              }
              timer = window.setTimeout(() => void tick(), INTERVAL_MS)
            }
            void tick()
          } catch (error) {
            finish(cameraError(error))
          }
        })()
      }),
    cancel: async () => stop?.(new Error(CANCELLED)),
  }
}
