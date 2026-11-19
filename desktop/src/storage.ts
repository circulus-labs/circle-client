// Electron implementations of the core's platform adapters (docs/connection-state.md §3):
//   SecretStore   safeStorage (macOS Keychain / DPAPI / libsecret), one encrypted file per key
//   KeyValueStore userData/<key>.json
//   CacheStore    userData/cache/<key>.json
import { safeStorage } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { KeyValueStore, SecretStore } from '@circle/client-core'

const fileName = (key: string) => `${encodeURIComponent(key)}.json`

async function writeAtomic(path: string, data: string | Buffer, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, data, { mode })
  const { rename } = await import('node:fs/promises')
  await rename(tmp, path)
}

export function jsonStore(dir: string): KeyValueStore {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      try {
        return JSON.parse(await readFile(join(dir, fileName(key)), 'utf8')) as T
      } catch {
        return undefined
      }
    },
    async set<T>(key: string, value: T): Promise<void> {
      await writeAtomic(join(dir, fileName(key)), JSON.stringify(value))
    },
    async delete(key: string): Promise<void> {
      await rm(join(dir, fileName(key)), { force: true })
    },
  }
}

export function secretStore(dir: string, log: (line: string) => void): SecretStore {
  const path = (key: string) => join(dir, `${encodeURIComponent(key)}.bin`)
  let warned = false
  const store: SecretStore = {
    async get(key) {
      let data: Buffer
      try {
        data = await readFile(path(key))
      } catch {
        return undefined
      }
      if (data[0] === 0x00) return data.subarray(1).toString('utf8') // stored without OS encryption
      try {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data.subarray(1))
        // The OS key was rotated or upgraded: store it again under the current one.
        if (shouldReEncrypt) await store.set(key, result)
        return result
      } catch {
        return undefined
      }
    },
    async set(key, value) {
      if (await safeStorage.isAsyncEncryptionAvailable()) {
        await writeAtomic(path(key), Buffer.concat([Buffer.from([0x01]), await safeStorage.encryptStringAsync(value)]))
        return
      }
      if (!warned) log('OS encryption is not available; the device credential is stored unencrypted')
      warned = true
      await writeAtomic(path(key), Buffer.concat([Buffer.from([0x00]), Buffer.from(value, 'utf8')]))
    },
    async delete(key) {
      await rm(path(key), { force: true })
    },
  }
  return store
}
