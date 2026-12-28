# OpenAI Computer-Use Helpers with Daytona

## Overview

This example lets an OpenAI model operate a browser on a disposable Daytona desktop, using the `ComputerToolset` helper from the OpenAI Python SDK (3.31.0 or higher). Daytona provides the desktop and the mouse, keyboard, and screenshot APIs; OpenAI's helper runs the computer-use loop; your application decides which actions are allowed.

`main.py` is self-contained. It creates the sandbox, starts the computer-use desktop, opens Firefox on the target page, runs the model's computer-use loop against a restrictive driver that permits screenshots and a single click, and deletes the sandbox when the run finishes.

This guide uses the [Daytona v2 API](https://www.daytona.com/docs/sandboxes) (`daytona.v2`, `daytona` 2.19.0). The previous version of this example, which uses the v0 API (`daytona.v0`), is available [at commit 5412cb1](https://github.com/daytona/guides/tree/5412cb16e4358c16b4a7f89b2fb4daa2e3d29bac/python/computer-use/openai-computer-use).

## Features

- **Self-contained:** The script creates and deletes its own sandbox. No desktop has to exist beforehand, and nothing is left running afterwards.
- **Restrictive driver:** Only `screenshot` and one plain left click are implemented. Every other action raises.
- **Explicit consent:** The script prompts for approval before any screenshot is taken, and before the sandbox is created.
- **Safety checks are never auto-approved:** Pending safety checks are rejected, which stops the run.

## Prerequisites

- **Python:** Version 3.11 or higher is required.
- **OpenAI Python SDK:** `openai>=3.31.0`. Version 3.31.0 is the first release that ships the computer helper module (`openai.lib.computer`); earlier versions do not have it.
- **Daytona account and API key:** Get the key from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).
- **A model that supports the native `computer` tool**, for example `gpt-6-astra`.

## Environment Variables

- `OPENAI_API_KEY`: authenticates the model calls that drive the computer-use loop. It stays on your machine and is never passed into the sandbox. Create it on the [OpenAI Developer Platform](https://platform.openai.com/api-keys).
- `OPENAI_MODEL`: the model that runs the loop. It must support the native `computer` tool. The example uses `gpt-6-astra`.
- `DAYTONA_API_KEY`: access to Daytona sandboxes. Get it from the [Daytona Dashboard](https://app.daytona.com/dashboard/keys).

Copy `.env.example` to `.env` and fill in the values.

## Getting Started

### Clone the repository

```bash
git clone https://github.com/daytona/guides.git
cd guides/python/computer-use/openai-computer-use
```

### Install dependencies

```bash
pip install "openai==3.31.0" "daytona==2.19.0" python-dotenv
```

### Run the example

```bash
python main.py
```

The program prompts for consent before it takes any screenshot. Answer `y` to continue; anything else exits without creating a sandbox.

```text
Allow screenshots and one click? [y/N] y
The Python Tutorial
Deleted sandbox sbx_…
```

## How It Works

1. **Create the sandbox.** The script creates a sandbox from Daytona's default image.
2. **Start the desktop.** `sandbox.computer_use.start()` brings up the virtual display and the desktop session, and the script waits until the status reports it is ready.
3. **Open the browser.** Firefox is started in the background on the desktop, pointed at the target page. The script waits until the desktop lists the page's window.
4. **Connect the driver.** A driver that wraps the sandbox's screenshot and mouse APIs is handed to OpenAI's `ComputerToolset`.
5. **Run the loop.** The model requests screenshots and clicks. The driver allows exactly one plain left click inside the display bounds, raises on every other action, and always rejects pending safety checks.
6. **Check the click.** The script raises if the model never clicked. It does not check where the click landed, so the printed heading is still the model's own answer.
7. **Clean up.** The sandbox is deleted in a `finally` block, so it is removed even if the run fails.

## The sandbox

- **Browser:** Daytona's default image has no browser of its own, but the desktop comes with Firefox ESR. The guide relies on the desktop's window manager (`xfwm4`) having `firefox-esr` on its `PATH`: `desktop_env` reads that process's `DISPLAY` and `PATH`, and Firefox starts with them. Firefox also opens its privacy notice in a second tab; the target page stays in front.
- **Desktop:** the desktop runs at 1280x720, its default size, on the X display `:99`, which the script reads instead of assuming.
- **Lifetime:** the script deletes the sandbox when the run ends. If the script is killed before that, Daytona deletes the sandbox after 5 idle minutes, and 10 minutes after it was created in any case (`LIFECYCLE_POLICY`). A run takes well under a minute.

## What changed for v2

- `daytona` 2.19.0 without the `v0-sdk` extra (was `daytona[v0-sdk]` 2.1.0), and the client calls `daytona.v2` instead of `daytona.v0`.
- The browser is the desktop's Firefox ESR, because the v2 default image has no Chromium. It runs on the desktop's X display, which the script reads from the desktop's environment (`:99` on v2; v0 used `:0`), and is started with `sandbox.process.start` instead of a shell command ending in `&`.
- The script waits until the page's window appears instead of sleeping for 10 seconds.
- The desktop status is `status().desktop == "ready"` (was `get_status().status == "active"`), and a failed desktop stops the run at once.
- Screenshots come from `computer_use.screen.screenshot()` (was `computer_use.screenshot.take_full_screen()`), clicks from `computer_use.mouse.click(x=..., y=...)` with keyword arguments, and the display from `computer_use.display.info()` (was `display.get_info()`).
- The 20-second request timeout is set once on the client (`DaytonaConfig(request_timeout=...)`) instead of on every call.
- The sandbox lifetime: v2 has no auto-stop or auto-delete interval, and a sandbox's lifetime cannot be turned off. The sandbox is deleted after 5 idle minutes or 10 minutes in total, instead of being stopped after 20 idle minutes and deleted an hour later.
- Dashboard links point to `app.daytona.com`; documentation links stay on `www.daytona.com`.

## Safety

Screenshots of the desktop are sent to OpenAI as part of the model request, so treat everything visible on the desktop as shared with the model. The driver allows only one plain left click and raises on every other action, which bounds what a model response can do. Pending safety checks are never auto-approved; rejecting them stops the run instead of continuing silently. Run this against a disposable desktop with no real credentials, accounts, or sessions signed in.

## Links

- [OpenAI Python SDK v3.31.0 release](https://github.com/openai/openai-python/releases/tag/v3.31.0)
- [OpenAI Node SDK v7.33.0 release](https://github.com/openai/openai-node/releases/tag/v7.33.0)
- [Browser providers (Python)](https://github.com/openai/openai-python/blob/v3.31.0/docs/browser-providers.md)
- [Browser providers (Node)](https://github.com/openai/openai-node/blob/v7.33.0/docs/browser-providers.md)
- [Daytona Computer Use](https://www.daytona.com/docs/computer-use)
- [Daytona sandbox lifecycle](https://www.daytona.com/docs/lifecycle)
