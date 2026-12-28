# Claude Draws on Daytona

This example opens a canvas sketchpad in a Chromium window on a Daytona sandbox desktop and lets Claude draw in it with the mouse, through the Anthropic SDK's computer toolset.

The [Python version](../../../python/computer-use/claude-draws) of this example is also available.

This guide uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona.v2`, `@daytona/sdk` 2.19.0) through `@daytona/claude-toolsets` 3.x. The previous version of this example, which uses the v0 API (`daytona.v0`) through `@daytona/claude-toolsets` 2.x, is available [at commit f5c116e](https://github.com/daytona/guides/tree/f5c116e4a15b926364427fd24bf8c54cc6573606/typescript/computer-use/claude-draws).

## What you will build

- A sandbox desktop at 1280x720, created and deleted by `DaytonaComputer` from the [`@daytona/claude-toolsets`](https://www.npmjs.com/package/@daytona/claude-toolsets) package.
- A sandbox image with Chromium from `chromiumImage` in `@daytona/claude-toolsets`, built in your Daytona project on the first run and reused after that.
- A self-contained HTML sketchpad, `paint.html`, uploaded into the sandbox and opened full screen in Chromium, with no tab strip, omnibox or desktop panels in the way.
- A drawing loop where `client.beta.messages.toolRunner` hands the computer toolset to the model, which takes screenshots, scrolls the color palette, picks swatches by name, and draws with the mouse.
- An unattended `confirm` callback that logs every action the model takes and approves it, because the desktop is a throwaway sandbox.

## Requirements

- Node.js 22.15 or higher on your machine.
- A Daytona account and API key.
- An Anthropic API key.

## Setup

```bash
git clone https://github.com/daytona/guides.git
cd guides/typescript/computer-use/claude-draws
npm install
cp .env.example .env  # macOS/Linux
# Windows PowerShell: Copy-Item .env.example .env
# edit .env with your Daytona and Anthropic API keys
```

On macOS and Linux, load and export `.env` in the shell as shown below. PowerShell users can set the variables with `$env:` instead.

Environment variables:

- `DAYTONA_API_KEY`: required. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- `ANTHROPIC_API_KEY`: required, for the model loop.
- `MODEL`: optional, the model the drawing loop uses. Defaults to `claude-sonnet-5-6`; `claude-opus-5-6` also works.
- `MAX_TURNS`: optional, maximum model/tool iterations. Defaults to `120`.
- `OUTPUT_PATH`: optional path for a final PNG screenshot after the model finishes.

## Workflow

1. Put your keys in `.env` and run the script:

   ```bash
   set -a; source .env; set +a  # macOS/Linux
   npm run start
   ```

   On Windows PowerShell, set them in the session instead:

   ```powershell
   $env:DAYTONA_API_KEY = "<your-daytona-key>"
   $env:ANTHROPIC_API_KEY = "<your-anthropic-key>"
   npm run start
   ```

2. Watch the run in your terminal. Lines in brackets show the tool calls the model asks for, then each action as it runs (`[confirm]`), and the model's text:

   ```text
   getting the Chromium image (the first run in a project builds it, about a minute)
   sandbox sbx_MJVXNRGDyWiF…, screen 1280x720
   sketchpad open at file:///root/claude-draws/paint.html; handing the desktop to the model
   [screenshot] {}
   [confirm] screenshot {}
   [left_click] {"coordinate":[1216,640]}
   [left_click] {"coordinate":[730,230]}
   [left_click] {"coordinate":[727,253],"text":"shift"}
   …
   [confirm] left_click {"coordinate":[1216,640]}
   ```

3. The last lines total what the drawing loop cost, summed over every assistant turn:

   ```text
   turns: 6
   tokens: 60755 input, 3441 output
   ```

   Screenshots dominate the input count: the model takes one after most actions, and each is billed as an image. Cache and server-tool counters are reported separately by the API and are not folded into these two numbers.

`src/draw.ts` gets the Chromium image (building it if needed), creates the sandbox from it, starts the desktop, uploads `paint.html`, and launches Chromium as a background process with `sandbox.process.start`. A GUI process never returns, so the script does not wait for it to end. Instead it waits until the desktop shows a window titled "Paint", then hands the desktop to the model and prints the model's text and tool calls until the task finishes. The sandbox is deleted when the run ends.

The task prompt is fixed, in `TASK` at the top of `src/draw.ts`. It targets colors by their visible label (`orange`, `teal`, `rose`), never by position, because the palette scrolls horizontally and swatch coordinates are not stable. It also keeps the model inside the drawing band, roughly 100 to 550 pixels from the top, where the floating docks do not catch clicks. Edit `TASK` to draw something else, and keep both of those constraints.

Model-driven GUI runs are not deterministic: the same prompt will not produce the same picture twice, and the model can misread the screen or miss a swatch. Treat the result as a demo of the loop, not as a reproducible render.

## The sandbox

- **Image:** Daytona's default image has no Chromium (its desktop comes with Firefox). `chromiumImage(daytona)` from `@daytona/claude-toolsets` returns an image that adds Debian's `chromium` and fonts to Daytona's current default image, and the script passes it to `DaytonaComputer` as `createParams.image`. The first run in a project builds it, which takes about a minute; later runs reuse it, and when Daytona changes its default image the next run builds a new one. The package's `DaytonaBrowser` and the Python version of this example use the same image. To remove it, delete it in the [Daytona Dashboard](https://app.daytona.com/dashboard); the next run builds it again.
- **Lifetime:** `DaytonaComputer` creates the sandbox and deletes it when the run ends. If the script is killed before that, Daytona deletes the sandbox after 15 idle minutes (and after one day in any case). Every sandbox it creates has the label `created-by=daytona-claude-toolsets`.
- **Desktop:** the desktop runs at 1280x720. The script finds its X display (`:99` today) from the socket in `/tmp/.X11-unix` instead of assuming a number. Daytona v2 desktops run at 1024x768, 1280x720 or 1920x1080. Chromium opens in kiosk mode, so the page covers the whole screen.
- **Paths:** the sandbox user is `root`. The sketchpad goes to `/root/claude-draws/paint.html`, and Chromium keeps its profile in `/root/claude-draws/profile`.

## What changed for v2

- `@daytona/claude-toolsets` 3.1 or a later 3.x and `@daytona/sdk` 2.19.0 (were 2.x and 2.1.0).
- The sandbox boots the Chromium image from `chromiumImage`, because the v2 default image has no Chromium.
- The desktop is 1280x720 instead of 1280x800, and the drawing band in `TASK` moved to 100 to 550 pixels from the top.
- Chromium runs in kiosk mode on the desktop's X display, which the script looks up (`:99` on v2; v0 used a maximized window on `:0`), started with `sandbox.process.start` instead of an async process session. The script waits for the "Paint" window instead of Chromium's debugging port, so Chromium no longer opens a debugging port.
- Files live under `/root` (was `/tmp`), uploaded with `sandbox.fs.uploadFile`.
- The default model is `claude-sonnet-5-6`.

## Files

- `src/draw.ts`: gets the image, creates the sandbox, uploads and opens the sketchpad, and runs the model's drawing loop.
- `paint.html`: the self-contained sketchpad — canvas, brush sizes, a 38-color palette, and a caption box, with no external assets. It also exposes a small read-only `window.paint` inspection surface (pixel probes, the selected color, a log of the strokes drawn) so a run can be checked from the devtools console or a browser test instead of by eye.
- `.env.example`: environment variable template.
