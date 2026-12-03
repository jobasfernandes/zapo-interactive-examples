/**
 * The test bot: `npm start`, pair with the QR on first run, then send `/menu`, `/poll`
 * or `/help` from an allowed chat. Every example is sent back to the chat the command
 * came from; a vote on a `/poll` runs its example the same way, and `/ai <question>` is
 * answered by Meta AI.
 * `/schedule <when> <text>` schedules a message in the chat, or the photo or video it captions.
 * See README.md for the access rules.
 */
import type { WaIncomingAddonEvent, WaIncomingMessageEvent, WaSendMessageOptions } from 'zapo-js'

import { groupStatusExample } from '../examples/group-status.js'
import { EXAMPLES } from '../examples/index.js'
import { buildMenu, buildPollMenu, HELP_TEXT } from '../examples/menu.js'
import { replyToOrder } from '../examples/order.js'
import { runSchedule } from '../examples/schedule.js'
import type { ExampleContext, SendContent } from '../examples/types.js'
import { connectAndWait, createRuntime, ownJids } from '../lib/client.js'
import { loadConfig } from '../lib/config.js'
import { createLogger, formatResponse } from '../lib/log.js'
import { readIncomingImage } from '../lib/incoming-image.js'
import { readIncomingMedia } from '../lib/scheduled-media.js'
import { createMetaAi, forgetBotSession } from '../lib/meta-ai.js'
import { answerWithAi } from './ai-reply.js'
import { chatContext, decide, decideVote, groupStatusFailureReply, isStale, responseReply } from './handle.js'

const config = loadConfig()
const runtime = await createRuntime(config)
const { log } = createLogger('bot')
const sentByBot = new Set<string>()
const metaAi = createMetaAi(runtime.client, {
    systemPrompt: config.aiSystemPrompt,
    resetSession: () => forgetBotSession(runtime.store, runtime.sessionId),
    onResetError: (error) => log(`ERROR AI session reset: ${error instanceof Error ? error.message : String(error)}`)
})

async function reply(chatJid: string, content: SendContent, quote?: WaIncomingMessageEvent): Promise<void> {
    const result = await runtime.client.message.send(chatJid, content, quote ? { quote } : undefined)
    sentByBot.add(result.id)
}

/** Like `reply`, for flows that need send options (quote, edit, label) and the id of what was sent. */
async function send(chatJid: string, text: string, options: WaSendMessageOptions): Promise<string> {
    const result = await runtime.client.message.send(chatJid, text, options)
    sentByBot.add(result.id)
    return result.id
}

async function handleVote(event: WaIncomingAddonEvent): Promise<void> {
    const ctx = chatContext(event.key, ownJids(runtime))
    const action = decideVote(event, ctx, config, sentByBot)
    if (action.kind === 'ignore') return
    log(`${action.kind.toUpperCase()} chat=${ctx.chatJid} from=${ctx.fromMe ? 'owner' : (ctx.senderPn ?? ctx.senderLid)} poll=${event.targetMessageId}`)
    // Not allowed: logged above (check ALLOWED_NUMBERS / ALLOWED_GROUPS), never answered.
    if (action.kind === 'denied') return
    const ids = await action.example.send({ runtime, config, chatJid: ctx.chatJid, log }, [])
    ids.forEach((id) => sentByBot.add(id))
}

async function handle(event: WaIncomingMessageEvent, startedAtSeconds: number): Promise<void> {
    if (isStale(event, startedAtSeconds)) return
    const ctx = chatContext(event.key, ownJids(runtime))
    const action = decide(event, ctx, config, sentByBot)
    if (action.kind === 'ignore') return
    log(`${action.kind.toUpperCase()} chat=${ctx.chatJid} from=${ctx.fromMe ? 'owner' : (ctx.senderPn ?? ctx.senderLid)}`)
    // Not allowed: logged above (check ALLOWED_NUMBERS / ALLOWED_GROUPS), never answered.
    if (action.kind === 'denied') return

    const exampleContext: ExampleContext = { runtime, config, chatJid: ctx.chatJid, log }
    switch (action.kind) {
        case 'menu':
            return reply(ctx.chatJid, buildMenu(EXAMPLES))
        case 'poll':
            return reply(ctx.chatJid, buildPollMenu(EXAMPLES))
        case 'ai':
            return answerWithAi(
                { send: (text, options) => send(ctx.chatJid, text, options), ask: (question, image) => metaAi.ask(ctx.chatJid, question, image), log },
                { question: action.question, quote: event, isGroup: ctx.isGroup, loadImage: action.withImage ? () => readIncomingImage(event) : undefined }
            )
        case 'help':
            return reply(ctx.chatJid, HELP_TEXT(EXAMPLES))
        case 'groups': {
            const groups = await runtime.client.group.queryAllGroups()
            const lines = groups.map((group) => `• ${group.subject}: ${group.jid}`)
            return reply(ctx.chatJid, lines.length > 0 ? lines.join('\n') : 'This account is in no groups.')
        }
        case 'example': {
            const ids = await action.example.send(exampleContext, action.args)
            ids.forEach((id) => sentByBot.add(id))
            return
        }
        case 'order': {
            const ids = await replyToOrder(exampleContext, action.order, { id: event.key.id ?? '', remoteJid: ctx.chatJid })
            ids.forEach((id) => sentByBot.add(id))
            return
        }
        case 'response':
            log(formatResponse(ctx.chatJid, event.key.participant, action.name, action.paramsJson))
            return action.echo ? reply(ctx.chatJid, responseReply(action.name, action.paramsJson), event) : undefined
        case 'reply':
            return reply(ctx.chatJid, action.text)
        case 'schedule': {
            const loadMedia = action.withMedia ? () => readIncomingMedia(event) : undefined
            const result = await runSchedule(exampleContext, action.input, new Date(), loadMedia)
            if (result.id) sentByBot.add(result.id)
            return reply(ctx.chatJid, result.reply)
        }
        case 'group-status': {
            // The status lands in another chat, so the one that asked always gets an answer.
            try {
                const ids = await groupStatusExample.send({ ...exampleContext, chatJid: action.groupJid }, [])
                ids.forEach((id) => sentByBot.add(id))
                return reply(ctx.chatJid, `Group status posted to ${action.groupJid}.`)
            } catch (error) {
                log(`ERROR group-status ${action.groupJid}: ${error instanceof Error ? error.message : String(error)}`)
                return reply(ctx.chatJid, groupStatusFailureReply(action.groupJid, error))
            }
        }
    }
}

const startedAtSeconds = Math.floor(Date.now() / 1000)
runtime.client.on('message', (event) => {
    handle(event, startedAtSeconds).catch((error: unknown) => {
        log(`ERROR handling ${event.key.id}: ${error instanceof Error ? error.message : String(error)}`)
    })
})

runtime.client.on('message_addon', (event) => {
    handleVote(event).catch((error: unknown) => {
        log(`ERROR handling vote ${event.key.id}: ${error instanceof Error ? error.message : String(error)}`)
    })
})

process.on('SIGINT', () => {
    void runtime.client
        .disconnect()
        .catch(() => undefined)
        .then(() => process.exit(0))
})

await connectAndWait(runtime)
const banner = config.metaHostedBanner ? ', META_HOSTED_BANNER on' : ''
log(`ready: send /menu or /help (allowed numbers: ${config.allowedNumbers.length}, allowed groups: ${config.allowedGroups.length}${banner})`)
