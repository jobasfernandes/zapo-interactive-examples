import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

import {
    createSqliteStore,
    openSqliteConnection,
    type WaSqliteConnection,
    type WaSqliteStoreResult
} from '@zapo-js/store-sqlite'
import {
    ConsoleLogger,
    createStore,
    delay,
    fetchLatestWaWebVersion,
    toUserJid,
    WA_VERSION,
    WaClient,
    type WaStore
} from 'zapo-js'

import { installHostedPrivacyMode } from './biz-privacy.js'
import type { Config } from './config.js'
import { installNativeFlowRewrite } from './native-flow-name.js'
import { installSoundStickerStanza } from './sound-sticker.js'

const require = createRequire(import.meta.url)
const qrcode = require('qrcode-terminal') as { generate: (text: string, opts: { small: boolean }) => void }

const MAX_RECONNECT_ATTEMPTS = 10

export type Runtime = {
    client: WaClient
    store: WaStore
    sqlite: WaSqliteStoreResult
    /** Same connection the stores use; for read-only queries the store API does not offer. */
    connection: WaSqliteConnection
    sessionId: string
    armNativeFlow: (messageId: string, attrs: Record<string, string>) => void
    /** Names the media type of the message with this id, which zapo leaves empty for a sound sticker; the returned function disarms it. See lib/sound-sticker.ts. */
    armSoundSticker: (messageId: string) => () => void
}

/**
 * The version the library ships goes stale between releases and the server then closes the socket with
 * `failure_client_too_old` (405). The client calls this on every connect, so reconnects pick up the live one.
 */
export async function resolveWaVersion(): Promise<string> {
    try {
        return (await fetchLatestWaWebVersion()).version
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        console.warn(`[connection] could not fetch the latest WhatsApp Web version (${reason}); using ${WA_VERSION}`)
        return WA_VERSION
    }
}

export async function createRuntime(config: Config): Promise<Runtime> {
    const authPath = resolve(process.cwd(), config.authPath)
    await mkdir(dirname(authPath), { recursive: true })
    const connection = await openSqliteConnection({ path: authPath, driver: 'auto', sessionId: config.sessionId })
    const sqlite = createSqliteStore({ connection })
    const store = createStore({
        backends: { sqlite },
        providers: {
            auth: 'sqlite',
            signal: 'sqlite',
            preKey: 'sqlite',
            session: 'sqlite',
            identity: 'sqlite',
            senderKey: 'sqlite',
            appState: 'sqlite',
            privacyToken: 'sqlite',
            messages: 'sqlite',
            threads: 'sqlite',
            contacts: 'sqlite'
        }
    })
    const client = new WaClient(
        { store, sessionId: config.sessionId, version: resolveWaVersion },
        new ConsoleLogger(config.logLevel)
    )
    const armNativeFlow = installNativeFlowRewrite(client)
    const armSoundSticker = installSoundStickerStanza(client)
    if (config.metaHostedBanner) installHostedPrivacyMode(client)
    return { client, store, sqlite, connection, sessionId: config.sessionId, armNativeFlow, armSoundSticker }
}

/** Connects (showing the pairing QR when needed) and resolves on the first open connection. */
export function connectAndWait(runtime: Runtime): Promise<void> {
    const { client } = runtime
    let attempt = 0
    let opened = false

    return new Promise((resolveOpen, rejectOpen) => {
        async function reconnect(): Promise<void> {
            if (attempt >= MAX_RECONNECT_ATTEMPTS) {
                const error = new Error(`giving up after ${attempt} reconnect attempts`)
                if (!opened) rejectOpen(error)
                else console.error(`[connection] ${error.message}`)
                return
            }
            const waitMs = Math.min(30_000, 1_000 * 2 ** attempt)
            attempt += 1
            console.log(`[connection] reconnect ${attempt} in ${waitMs}ms`)
            await delay(waitMs)
            client.connect().catch(() => void reconnect())
        }

        client.on('auth_qr', ({ qr, ttlMs }) => {
            console.log(`\n[pairing] scan within ${Math.round(ttlMs / 1000)}s (WhatsApp > Linked devices):\n`)
            qrcode.generate(qr, { small: true })
        })
        client.on('connection', (event) => {
            if (event.status === 'open') {
                attempt = 0
                if (!opened) {
                    opened = true
                    resolveOpen()
                }
                return
            }
            if (event.isLogout) {
                const error = new Error('device unlinked; delete the session file in AUTH_PATH and pair again')
                if (!opened) rejectOpen(error)
                else console.error(`[connection] ${error.message}`)
                return
            }
            console.log(`[connection] closed: ${event.reason} (code=${event.code})`)
            // Our own disconnect() (CLI exit, shutdown) must not bring the socket back.
            if (event.reason === 'client_disconnected') return
            // Another process connected with the same session (e.g. `npm start` and `npm run send`
            // together): reconnecting would make both kick each other out forever.
            if (event.reason === 'stream_error_replaced') {
                const error = new Error('another process is using this session (same AUTH_PATH and SESSION_ID); stop it first')
                if (!opened) rejectOpen(error)
                else console.error(`[connection] ${error.message}`)
                return
            }
            void reconnect()
        })
        client.connect().catch(rejectOpen)
    })
}

/** The paired account's own user jids, without the `:device` suffix. */
export function ownJids(runtime: Runtime): { pn?: string; lid?: string } {
    const credentials = runtime.client.getCredentials()
    return {
        pn: credentials?.meJid ? toUserJid(credentials.meJid) : undefined,
        lid: credentials?.meLid ? toUserJid(credentials.meLid) : undefined
    }
}
