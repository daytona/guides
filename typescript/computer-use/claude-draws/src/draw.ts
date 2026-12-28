/** Let Claude draw on a sketchpad running in a Daytona sandbox desktop. */

import Anthropic from '@anthropic-ai/sdk'
import type { BetaComputerConfirmContext } from '@anthropic-ai/sdk/helpers/beta/toolsets'
import { DaytonaComputer } from '@daytona/claude-toolsets'
import { Daytona } from '@daytona/sdk'
import { ImageBuilder, type Sandbox } from '@daytona/sdk/v2'
import { stat, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const PAINT_HTML = fileURLToPath(new URL('../paint.html', import.meta.url))

// Daytona's default image has no Chromium, so the sandbox boots that image with Chromium added.
// It is built once per project, on the first run, and reused after that.
const IMAGE_NAME = 'claude-draws-chromium'
const IMAGE = ImageBuilder.fromRegistry(
  'docker.io/daytonaio/sandbox@sha256:e468231b6d2dff3375910e1d8f0b62f88a8af94ab7079fe230c85eff79852621',
).runCommands(
  'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium fonts-liberation && rm -rf /var/lib/apt/lists/*',
)

// Paths inside the sandbox. The profile doubles as HOME for the scrubbed Chromium environment.
const REMOTE_DIR = '/root/claude-draws'
const REMOTE_HTML = `${REMOTE_DIR}/paint.html`
const PROFILE = `${REMOTE_DIR}/profile`
const CHROMIUM = 'chromium'
const PROCESS_TAG = 'claude-draws'

// The desktop size the sandbox boots with, and the window Chromium opens at.
const WIDTH = 1280
const HEIGHT = 720

// The task names swatches rather than relying on positions because the palette scrolls horizontally.
const TASK = `The screen shows a sketchpad web app called Paint, already open and full screen. Draw in it with the mouse.

How the app works:

- A floating toolbar docks along the top of the window: brush sizes labeled fine, small, medium and bold, a caption box, a live readout, and a Clear button.
- A floating color palette docks along the bottom. It scrolls horizontally and only shows part of itself at a time. Every swatch shows its color name as text under the color chip.
- The canvas fills the whole window behind those two docks.

How to work:

1. Take a screenshot first and find the toolbar and the palette.
2. Choose colors by NAME, never by position. Scroll the palette sideways until the swatch whose label you want is visible, then click that swatch. The readout in the top toolbar then shows the selected color name, so you can confirm the click landed before you draw.
3. Draw only in the middle band of the screen, roughly 100 to 550 pixels from the top. The floating toolbar and palette sit outside that band and will swallow clicks meant for the canvas.
4. Drag the mouse to draw freehand. Hold shift and click to draw a straight line from the last point you drew to the point you click, so shift-clicks chain into a polyline.

What to draw, a simple sunset over water:

- A large round sun in the upper middle of the drawing band, with the swatch labeled "orange".
- A straight horizon line across the drawing band and a few wave strokes under it, with the swatch labeled "teal".
- Two or three small clouds above the horizon, with the swatch labeled "rose".
- Finally click the caption box in the top toolbar and type: sunset by claude

Take a screenshot when you are finished and describe what you drew.`

function confirm(context: BetaComputerConfirmContext): boolean {
  console.log(`[confirm] ${context.member} ${JSON.stringify(context.input)}`)
  return true
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return value
}

/** The id of the Chromium image, built first if the project does not have it yet. */
async function chromiumImage(daytona: Daytona): Promise<string> {
  // Building again with the same name and recipe returns the image that is already there.
  const image = await daytona.v2.images.build(IMAGE, { name: IMAGE_NAME })
  if (image.status === 'ready') return image.id
  console.log(`building the image ${IMAGE_NAME} (first run only, under a minute)`)
  return (await daytona.v2.images.get(image.id, { wait: 'ready', timeoutSeconds: 900 })).id
}

async function uploadSketchpad(sandbox: Sandbox): Promise<void> {
  await sandbox.fs.mkdir(REMOTE_DIR, { mode: '0700' })
  await sandbox.fs.mkdir(PROFILE, { mode: '0700' })
  await sandbox.fs.uploadFile(PAINT_HTML, REMOTE_HTML)
}

/**
 * The X display the sandbox desktop runs on, such as ":99". Every running X display has a socket in
 * /tmp/.X11-unix named after its number (`X99` is display `:99`), so the guide reads it there instead
 * of assuming a number.
 */
async function findDisplay(sandbox: Sandbox): Promise<string> {
  const { stdout } = await sandbox.exec('ls /tmp/.X11-unix')
  const numbers = stdout
    .split(/\s+/)
    .filter((name) => /^X\d+$/.test(name))
    .map((name) => name.slice(1))
  if (numbers.length === 0) throw new Error('Found no X display in the sandbox: the desktop is not running')
  return `:${numbers[0]}`
}

async function launchChromium(sandbox: Sandbox): Promise<void> {
  const flags = [
    `--user-data-dir=${PROFILE}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    '--kiosk',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--password-store=basic',
    // Chromium's own sandbox cannot start as root, the sandbox's only user. The Daytona sandbox
    // is the isolation.
    '--no-sandbox',
    `--app=file://${REMOTE_HTML}`,
  ]
  const environment = [
    `HOME=${PROFILE}`,
    'PATH=/usr/local/bin:/usr/bin:/bin',
    'LANG=C.UTF-8',
    `DISPLAY=${await findDisplay(sandbox)}`,
  ]
  // A background process: Chromium runs until the sandbox is deleted.
  const chromium = await sandbox.process.start(
    { argv: ['env', '-i', ...environment, CHROMIUM, ...flags] },
    { tag: PROCESS_TAG },
  )

  // The window takes the page's title once the sketchpad has loaded.
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const { windows } = await sandbox.computerUse.display.windows()
    if (windows.some((window) => window.title.startsWith('Paint'))) return
    if ((await chromium.get()).state === 'terminal') break
    await sleep(500)
  }

  const log = await chromium.logs({ limit: 40 })
  const output = log.items.map((frame) => frame.data).join('').trim() || '<no output>'
  throw new Error(`Chromium did not open the sketchpad. Its output:\n${output}`)
}

async function saveScreenshot(sandbox: Sandbox, outputPath: string): Promise<void> {
  const { screenshot } = await sandbox.computerUse.screen.screenshot()
  if (!screenshot) throw new Error('The sandbox returned an empty final screenshot')
  await writeFile(outputPath, Buffer.from(screenshot, 'base64'))
  console.log(`screenshot: ${outputPath}`)
}

async function main(): Promise<void> {
  try {
    if (!(await stat(PAINT_HTML)).isFile()) throw new Error('not a file')
  } catch {
    throw new Error(
      `${PAINT_HTML} is missing. Run this example from its checkout: clone the repo, run npm install, then npm run start from this directory.`,
    )
  }

  const client = new Anthropic()
  const maxIterations = positiveInteger('MAX_TURNS', 120)
  // Closing the Daytona client is optional in Node: it does not keep the process alive.
  const daytona = new Daytona()
  const computer = await DaytonaComputer.create({
    confirm,
    daytona,
    createParams: { image: await chromiumImage(daytona) },
    resolution: [WIDTH, HEIGHT],
  })
  try {
    console.log(`sandbox ${computer.sandbox.id}, screen ${computer.width}x${computer.height}`)
    await uploadSketchpad(computer.sandbox)
    await launchChromium(computer.sandbox)
    console.log(`sketchpad open at file://${REMOTE_HTML}; handing the desktop to the model`)

    let inputTokens = 0
    let outputTokens = 0
    let turns = 0
    const runner = client.beta.messages.toolRunner({
      model: process.env.MODEL ?? 'claude-sonnet-5-6',
      max_tokens: 4096,
      max_iterations: maxIterations,
      tools: [computer],
      messages: [{ role: 'user', content: TASK }],
    })
    for await (const message of runner) {
      turns += 1
      inputTokens += message.usage.input_tokens
      outputTokens += message.usage.output_tokens
      for (const block of message.content) {
        if (block.type === 'text') console.log(`[text] ${block.text}`)
        else if (block.type === 'tool_use') console.log(`[${block.name}] ${JSON.stringify(block.input)}`)
      }
    }

    const outputPath = process.env.OUTPUT_PATH
    if (outputPath) await saveScreenshot(computer.sandbox, outputPath)
    console.log(`turns: ${turns}`)
    console.log(`tokens: ${inputTokens} input, ${outputTokens} output`)
  } finally {
    await computer.close()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
