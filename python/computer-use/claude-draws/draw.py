"""Let Claude draw on a canvas sketchpad running in a Daytona sandbox desktop.

The script creates a sandbox through `DaytonaComputer`, uploads the self-contained `paint.html`
sketchpad next to this file, opens it in a full-screen Chromium window on the sandbox's desktop,
and hands the computer toolset to `client.beta.messages.tool_runner` with a fixed drawing task.
The model then works the GUI the way a person would: screenshots, mouse drags and clicks on the
palette. Every tool call it makes is printed as it happens.

Usage:

    python draw.py

It runs unattended: the `confirm` callable logs each action and approves it, which is only
reasonable because the desktop is a throwaway sandbox that is deleted when the run ends.

Needs `DAYTONA_API_KEY` and `ANTHROPIC_API_KEY`. `MODEL` picks the model, `MAX_TURNS` caps the
loop, and `OUTPUT_PATH` saves a final screenshot of the desktop.
"""

from __future__ import annotations

import base64
import json
import os
import time
from pathlib import Path

from anthropic import Anthropic
from anthropic.tools.computer import BetaComputerConfirmContext
from daytona import Daytona
from daytona.v2 import ImageBuilder, ProcessHandle, Sandbox
from daytona_claude_toolsets import DaytonaComputer

HERE = Path(__file__).resolve().parent
PAINT_HTML = HERE / "paint.html"

# Daytona's default image has a desktop but no Chromium, so the sandbox boots from an image that
# adds it. The base is the default image (`daytona-base`), pinned by digest. The image is built in
# your Daytona project on the first run and reused afterwards; give it a new name if you change
# the recipe, because Daytona refuses to reuse a name for a different recipe.
IMAGE_NAME = "claude-draws-chromium"
IMAGE = ImageBuilder.from_registry(
    "docker.io/daytonaio/sandbox@sha256:"
    "e468231b6d2dff3375910e1d8f0b62f88a8af94ab7079fe230c85eff79852621"
).run_commands(
    "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "
    "chromium fonts-liberation && rm -rf /var/lib/apt/lists/*"
)

# Paths inside the sandbox. The sandbox user is root, with its home at /root. The profile doubles
# as HOME for the scrubbed Chromium environment.
REMOTE_DIR = "/root/claude-draws"
REMOTE_HTML = f"{REMOTE_DIR}/paint.html"
PROFILE = f"{REMOTE_DIR}/profile"
CHROMIUM = "chromium"
PROCESS_TAG = "claude-draws"

# The desktop size. Daytona desktops run at 1024x768, 1280x720 or 1920x1080.
WIDTH, HEIGHT = 1280, 720

# The task is deliberately phrased against swatch LABELS, never positions: every swatch in
# paint.html shows its color name as visible text and carries the same name in `data-color`, and
# the palette scrolls horizontally, so a fixed coordinate would be meaningless. The drawing band is
# the part of the screen the floating docks leave free at 1280x720.
TASK = """The screen shows a sketchpad web app called Paint, already open and full screen. Draw \
in it with the mouse.

How the app works:

- A floating toolbar docks along the top of the window: brush sizes labeled fine, small, medium \
and bold, a caption box, a live readout, and a Clear button.
- A floating color palette docks along the bottom. It scrolls horizontally and only shows part of \
itself at a time. Every swatch shows its color name as text under the color chip.
- The canvas fills the whole window behind those two docks.

How to work:

1. Take a screenshot first and find the toolbar and the palette.
2. Choose colors by NAME, never by position. Scroll the palette sideways until the swatch whose \
label you want is visible, then click that swatch. The readout in the top toolbar then shows the \
selected color name, so you can confirm the click landed before you draw.
3. Draw only in the middle band of the screen, roughly 100 to 550 pixels from the top. The \
floating toolbar and palette sit outside that band and will swallow clicks meant for the canvas.
4. Drag the mouse to draw freehand. Hold shift and click to draw a straight line from the last \
point you drew to the point you click, so shift-clicks chain into a polyline.

What to draw, a simple sunset over water:

- A large round sun in the upper middle of the drawing band, with the swatch labeled "orange".
- A straight horizon line across the drawing band and a few wave strokes under it, with the \
swatch labeled "teal".
- Two or three small clouds above the horizon, with the swatch labeled "rose".
- Finally click the caption box in the top toolbar and type: sunset by claude

Take a screenshot when you are finished and describe what you drew."""


def positive_integer(name: str, default: int) -> int:
    """An environment variable that must hold a positive whole number, or `default` when unset."""
    value = os.environ.get(name, "").strip()
    if not value:
        return default
    if not value.isdigit() or int(value) < 1:
        raise SystemExit(f"{name} must be a positive whole number, got {value!r}")
    return int(value)


def confirm(context: BetaComputerConfirmContext) -> bool:
    """Approve every action, after logging it. The desktop is a throwaway sandbox, and the run has
    to finish without a human at the keyboard."""
    call = json.dumps(context.input.model_dump(exclude_none=True))  # escapes control chars
    print(f"[confirm] {context.member} {call}")
    return True


def chromium_image(daytona: Daytona) -> str:
    """Build the Chromium image once per Daytona project and return its id.

    Building an image whose name and recipe already exist returns the existing image, so after
    the first run this is a single quick request.
    """
    image = daytona.v2.images.build(IMAGE, name=IMAGE_NAME)
    if image.status != "ready":
        print(f"building the image {IMAGE_NAME} (first run only, under a minute)")
        image = daytona.v2.images.get(image.id, wait="ready", timeout=900)
    if image.status != "ready":
        raise RuntimeError(
            f"the image {IMAGE_NAME} is {image.status}: {image.error or 'no details'}. "
            "Delete it in the Daytona dashboard and run again."
        )
    return image.id


def upload_sketchpad(sandbox: Sandbox) -> None:
    """Put `paint.html` in the sandbox, next to the Chromium profile it will be opened from."""
    sandbox.fs.mkdir(REMOTE_DIR, mode="0700")
    sandbox.fs.write_bytes(REMOTE_HTML, PAINT_HTML.read_bytes())


def chromium_log(chromium: ProcessHandle) -> str:
    """The first lines Chromium wrote, for the readiness error. Best effort: the log is the
    diagnosis, not the failure, so a sandbox too broken to read it still reports the timeout."""
    try:
        frames = chromium.logs(limit=40).items
    except Exception as exc:  # noqa: BLE001 - never mask the timeout this is being attached to
        return f"<could not read the log: {exc}>"
    return "".join(frame.data for frame in frames).strip() or "<log is empty>"


def find_display(sandbox: Sandbox) -> str:
    """The X display the sandbox desktop runs on, such as ":99".

    Every running X display has a socket in /tmp/.X11-unix named after its number (`X99` is
    display `:99`), so the guide reads it there instead of assuming a number.
    """
    sockets = sandbox.exec("ls /tmp/.X11-unix").stdout.split()
    numbers = [name[1:] for name in sockets if name.startswith("X") and name[1:].isdigit()]
    if not numbers:
        raise RuntimeError("Found no X display in the sandbox: the desktop is not running")
    return f":{numbers[0]}"


def launch_chromium(sandbox: Sandbox) -> None:
    """Open the uploaded sketchpad in a full-screen Chromium window on the sandbox's desktop.

    Chromium is a GUI process that never returns, so it is started in the background with
    `process.start` rather than `exec`, which would wait until the browser exits. The window is
    ready once the desktop lists a window with the page's title.
    """
    flags = [
        f"--user-data-dir={PROFILE}",
        f"--window-size={WIDTH},{HEIGHT}",
        # Kiosk mode fills the screen above the desktop's panels, with no title bar, tab strip,
        # omnibox or warning bars, so the whole screen is the sketchpad.
        "--kiosk",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions",
        "--disable-sync",
        "--password-store=basic",
        # Chromium's own sandbox cannot start as root, which is the sandbox user. The Daytona
        # sandbox is the isolation boundary.
        "--no-sandbox",
        # App mode: the window shows just the page.
        f"--app=file://{REMOTE_HTML}",
    ]
    # `env -i` scrubs the environment so the browser starts from a known state, which means the X
    # display has to be named explicitly. If it were wrong, Chromium would exit without a window
    # and the wait below would raise with its log attached rather than hang.
    env = [
        f"HOME={PROFILE}",
        "PATH=/usr/local/bin:/usr/bin:/bin",
        "LANG=C.UTF-8",
        f"DISPLAY={find_display(sandbox)}",
    ]
    # An argument list, not a shell command, so nothing needs quoting.
    chromium = sandbox.process.start(argv=["env", "-i", *env, CHROMIUM, *flags], tag=PROCESS_TAG)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        windows = sandbox.computer_use.display.windows().windows
        if any(window.title.startswith("Paint") for window in windows):
            time.sleep(1)  # let the page finish its first paint
            return
        if chromium.get().state == "terminal":
            break  # Chromium exited: no window is coming
        time.sleep(0.5)
    # `DaytonaComputer` deletes the sandbox as this unwinds, taking the log with it, so the log
    # travels with the error.
    raise RuntimeError(f"Chromium did not open the sketchpad. Its log:\n{chromium_log(chromium)}")


def save_screenshot(sandbox: Sandbox, output_path: str) -> None:
    """Save the desktop as it looks now, as a PNG on this machine."""
    screenshot = sandbox.computer_use.screen.screenshot()
    if not screenshot.screenshot:
        raise RuntimeError("The sandbox returned an empty final screenshot")
    Path(output_path).write_bytes(base64.b64decode(screenshot.screenshot))
    print(f"screenshot: {output_path}")


def draw(
    computer: DaytonaComputer, client: Anthropic, max_turns: int, output_path: str | None
) -> None:
    """Run the model's drawing loop on the open sketchpad and print every step."""
    runner = client.beta.messages.tool_runner(
        model=os.environ.get("MODEL", "claude-sonnet-5-6"),
        max_tokens=4096,
        max_iterations=max_turns,
        tools=[computer],
        messages=[{"role": "user", "content": TASK}],
    )
    turns = input_tokens = output_tokens = 0
    for message in runner:
        # Each assistant turn reports only its own usage, so the run total is the sum over the
        # loop. Cache and server-tool counters are separate fields and are not included here.
        turns += 1
        input_tokens += message.usage.input_tokens
        output_tokens += message.usage.output_tokens
        for block in message.content:
            if block.type == "text":
                print(f"[text] {block.text}")
            elif block.type == "tool_use":
                print(f"[{block.name}] {json.dumps(block.input)}")
    if output_path:
        save_screenshot(computer.sandbox, output_path)
    print(f"turns: {turns}")
    print(f"tokens: {input_tokens} input, {output_tokens} output")


def main() -> None:
    if not PAINT_HTML.is_file():
        # The example runs from its checkout: `draw.py` uploads the `paint.html` sitting next to
        # it, and a non-editable `pip install .` copies the module to site-packages without the
        # HTML. Say so plainly here, before a sandbox is spent on a run that cannot work.
        raise SystemExit(
            f"{PAINT_HTML} is missing. Run this example from its checkout: clone the repo, "
            "`pip install -e .`, then `python draw.py` from this directory."
        )
    max_turns = positive_integer("MAX_TURNS", 120)
    output_path = os.environ.get("OUTPUT_PATH")
    client = Anthropic()
    with Daytona() as daytona:
        image = chromium_image(daytona)
        # DaytonaComputer creates the sandbox, starts its desktop, and deletes the sandbox on
        # exit, or after 15 idle minutes if this script is killed.
        with DaytonaComputer(
            daytona=daytona,
            create_params={"image": image},
            resolution=(WIDTH, HEIGHT),
            confirm=confirm,
        ) as computer:
            print(f"sandbox {computer.sandbox.id}, screen {computer.width}x{computer.height}")
            upload_sketchpad(computer.sandbox)
            launch_chromium(computer.sandbox)
            print(f"sketchpad open at file://{REMOTE_HTML}; handing the desktop to the model")
            draw(computer, client, max_turns, output_path)


if __name__ == "__main__":
    main()
