# Claude Draws on Daytona

This example opens a canvas sketchpad in a full-screen Chromium window on a Daytona sandbox desktop and lets Claude draw in it with the mouse, through the Anthropic SDK's computer toolset.

A [TypeScript version](../../../typescript/computer-use/claude-draws) of this example is also available.

This guide uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona.v2`, `daytona` 2.22.0) through `daytona-claude-toolsets` 2.x. The previous version of this example, which uses the v0 API (`daytona.v0`) through `daytona-claude-toolsets` 1.x, is available [at commit f5c116e](https://github.com/daytona/guides/tree/f5c116e4a15b926364427fd24bf8c54cc6573606/python/computer-use/claude-draws).

## What you will build

- A sandbox desktop at 1280x720, created and deleted by `DaytonaComputer` from the [`daytona-claude-toolsets`](https://pypi.org/project/daytona-claude-toolsets/) package.
- A sandbox image with Chromium from `chromium_image` in `daytona-claude-toolsets`, built in your Daytona project on the first run and reused after that.
- A self-contained HTML sketchpad, `paint.html`, uploaded into the sandbox and opened in a Chromium window that fills the screen, with no tab strip or omnibox.
- A drawing loop where `client.beta.messages.tool_runner` hands the computer toolset to the model, which takes screenshots, scrolls the color palette, picks swatches by name, and drags the mouse to draw.
- An unattended `confirm` callable that logs every action the model takes and approves it, because the desktop is a throwaway sandbox.

## Requirements

- Python 3.10 or higher on your machine.
- A Daytona account and API key.
- An Anthropic API key.

## Setup

```bash
git clone https://github.com/daytona/guides.git
cd guides/python/computer-use/claude-draws
python3 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
pip install -e .
cp .env.example .env  # macOS/Linux
# Windows PowerShell: Copy-Item .env.example .env
# edit .env with your Daytona and Anthropic API keys
```

`.env` is a POSIX shell file: `source .env` before running. PowerShell cannot source it, so set the variables with `$env:` instead, as shown below.

Environment variables:

- `DAYTONA_API_KEY`: required. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- `ANTHROPIC_API_KEY`: required, for the model loop.
- `MODEL`: optional, the model the drawing loop uses. Defaults to `claude-sonnet-5-6`. `claude-opus-5-6` also works.
- `MAX_TURNS`: optional, the most model turns the loop runs. Defaults to `120`.
- `OUTPUT_PATH`: optional. When set, a screenshot of the desktop is saved there after the model finishes, for example `./claude-draws.png`.

## Workflow

1. Put your keys in the environment and run the script:

   ```bash
   source .env          # macOS/Linux
   python draw.py
   ```

   On Windows PowerShell, set them in the session instead. `source` is not a PowerShell command and `.env` is not a PowerShell script:

   ```powershell
   $env:DAYTONA_API_KEY = "<your-daytona-key>"
   $env:ANTHROPIC_API_KEY = "<your-anthropic-key>"
   python draw.py
   ```

2. Watch the run in your terminal. Each line is one step of the loop:

   ```
   getting the Chromium image (the first run in a project builds it, about a minute)
   sandbox sbx_PnGk…, screen 1280x720
   sketchpad open at file:///root/claude-draws/paint.html; handing the desktop to the model
   [screenshot] {}
   [confirm] screenshot {}
   [left_click] {"coordinate": [1216, 638]}
   [left_click] {"coordinate": [730, 240]}
   [left_click] {"coordinate": [727, 263], "text": "shift"}
   ```

3. The last lines count the model turns and total what the drawing loop cost, summed over every assistant turn:

   ```
   turns: 7
   tokens: 74271 input, 3470 output
   ```

   Screenshots dominate the input count: the model takes one after most groups of actions, and each is billed as an image. Cache and server-tool counters are reported separately by the API and are not folded into these two numbers.

`draw.py` makes sure the Chromium image exists, creates the sandbox, starts its desktop, uploads `paint.html`, and starts Chromium in the background with `process.start`. A GUI process never exits by itself, so `exec` would wait until the browser closes. The script waits until the desktop lists the sketchpad's window before it hands the desktop to the model, then prints the model's text and tool calls until the task finishes. The sandbox is deleted when the run ends.

The task prompt is fixed, in `TASK` at the top of `draw.py`. It targets colors by their visible label (`orange`, `teal`, `rose`), never by position, because the palette scrolls horizontally and swatch coordinates are not stable. It also keeps the model inside the drawing band, roughly 100 to 550 pixels from the top, where the floating docks do not catch clicks. Edit `TASK` to draw something else, and keep both of those rules.

Model-driven GUI runs are not deterministic: the same prompt will not produce the same picture twice, and the model can misread the screen or miss a swatch. Treat the result as a demo of the loop, not as a repeatable render.

## The sandbox

- **Image:** Daytona's default image has no Chromium (its desktop comes with Firefox). `chromium_image(daytona)` from `daytona-claude-toolsets` returns an image that adds Debian's `chromium` and fonts to Daytona's current default image, and the script passes it to `DaytonaComputer` as `create_params["image"]`. The first run in a project builds it, which takes about a minute; later runs reuse it, and when Daytona changes its default image the next run builds a new one. The package's `DaytonaBrowser` and the TypeScript version of this example use the same image. To remove it, delete it in the [Daytona Dashboard](https://app.daytona.com/dashboard); the next run builds it again.
- **Lifetime:** `DaytonaComputer` creates the sandbox and deletes it when the run ends. If the script is killed before that, Daytona deletes the sandbox after 15 idle minutes (and after one day in any case). Every sandbox it creates has the label `created-by=daytona-claude-toolsets`.
- **Desktop:** the desktop runs at 1280x720. The script finds its X display (`:99` today) from the socket in `/tmp/.X11-unix` instead of assuming a number. Daytona v2 desktops run at 1024x768, 1280x720 or 1920x1080; if you change `WIDTH` and `HEIGHT`, also check the drawing band in `TASK`. Chromium opens in kiosk mode, so the page covers the whole screen. It runs as `root`, so its own sandbox is off (`--no-sandbox`); the Daytona sandbox is the isolation boundary.
- **Paths:** the sandbox user is `root`. The sketchpad goes to `/root/claude-draws/paint.html`, and Chromium keeps its profile in `/root/claude-draws/profile`.

## What changed for v2

- `daytona-claude-toolsets` 2.1 or a later 2.x and `daytona` 2.22.0 without the `v0-sdk` extra (were 1.x and `daytona[v0-sdk]` 2.1.0).
- The sandbox boots the Chromium image from `chromium_image`, because the v2 default image has no Chromium.
- The desktop is 1280x720 instead of 1280x800, and the drawing band in `TASK` moved to 100 to 550 pixels from the top.
- Chromium runs in kiosk mode on the desktop's X display, which the script looks up (`:99` on v2; v0 used a maximized window on `:0`), started with `sandbox.process.start` instead of an async process session. The script waits for the "Paint" window instead of Chromium's debugging port, so Chromium no longer opens a debugging port.
- Files live under `/root` (was `/tmp`), uploaded with `sandbox.fs.write_bytes`.
- New optional settings `MAX_TURNS` and `OUTPUT_PATH`, and a turn count in the summary, as in the TypeScript version.
- The default model is `claude-sonnet-5-6`.

## Files

- `draw.py`: builds the Chromium image on the first run, creates the sandbox, uploads and opens the sketchpad, and runs the model's drawing loop.
- `paint.html`: the self-contained sketchpad: canvas, brush sizes, a 38-color palette, and a caption box, with no external assets. It also exposes a small read-only `window.paint` inspection surface (pixel probes, the selected color, a log of the strokes drawn) so a run can be checked from the devtools console or a browser test instead of by eye.
- `.env.example`: environment variable template.
