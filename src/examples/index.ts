import { buttonsExample } from './buttons.js'
import { carouselExample } from './carousel.js'
import { catalogLinkExample, catalogMessageExample } from './catalog-solo.js'
import { catalogExample } from './catalog.js'
import { formExample } from './form.js'
import { groupStatusExample } from './group-status.js'
import { chargeExample, pixExample } from './pix.js'
import { productExample } from './product.js'
import { scheduleExample } from './schedule.js'
import { soundStickerExample } from './sound-sticker.js'
import type { Example } from './types.js'
import { webviewExample } from './webview.js'

// Order matters: the menu lists the examples that need a catalog last.
export const EXAMPLES: readonly Example[] = [
    buttonsExample,
    carouselExample,
    formExample,
    webviewExample,
    pixExample,
    chargeExample,
    productExample,
    catalogExample,
    catalogLinkExample,
    catalogMessageExample
]

/**
 * Every command the send CLI runs. The group status, the sound sticker and the scheduled message stay out
 * of the menu: the list is at WhatsApp's 10-row cap, and the group status and the schedule need arguments.
 */
export const COMMANDS: readonly Example[] = [...EXAMPLES, groupStatusExample, soundStickerExample, scheduleExample]

export function findExample(command: string): Example | undefined {
    return COMMANDS.find((example) => example.command === command.toLowerCase())
}
