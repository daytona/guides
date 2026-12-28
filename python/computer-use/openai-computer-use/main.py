import os
import time

from daytona import Daytona, DaytonaConfig
from dotenv import load_dotenv
from openai import OpenAI
from openai.lib.computer import ComputerToolset

load_dotenv()

START_URL = "https://docs.python.org/3/"
# The browser window's title starts with this once the start page has loaded.
START_TITLE = "Python"
TASK = "Click Tutorial once. Return the main heading on the page that opens."
MAX_STEPS = 5
REQUEST_TIMEOUT = 20

# The script deletes the sandbox when it finishes. If it is killed first,
# Daytona deletes the sandbox after 5 idle minutes, or 10 minutes after it
# was created.
LIFECYCLE_POLICY = {
    "timeout_seconds": 600,
    "on_timeout": "delete",
    "idle_expiry_seconds": 300,
    "on_idle_timeout": "delete",
}


class DaytonaDriver:
    def __init__(self, computer, display):
        self.computer = computer
        self.display = display
        self.clicked = False

    def screenshot(self):
        image = self.computer.screen.screenshot(show_cursor=False)
        if not image.screenshot:
            raise RuntimeError("Daytona returned no screenshot.")
        return {
            "type": "computer_screenshot",
            "image_url": f"data:image/png;base64,{image.screenshot}",
        }

    def click(self, action):
        # Limit the model to the single click required by this example.
        if self.clicked or action.button != "left" or action.keys:
            raise RuntimeError("Only one plain left click is allowed.")
        inside_x = 0 <= action.x < self.display.width
        inside_y = 0 <= action.y < self.display.height
        if not inside_x or not inside_y:
            raise RuntimeError("Click is outside the display.")
        self.clicked = True
        self.computer.mouse.click(x=action.x, y=action.y, button="left")

    def unsupported(self, action):
        raise RuntimeError(f"Unsupported action: {action.type}")

    double_click = drag = keypress = move = unsupported
    scroll = type = wait = unsupported


# Gate actions before dispatch even though unsupported driver methods also raise.
def before_action(action):
    return action.type in ("screenshot", "click")


# This example stops rather than approving pending model safety checks.
def approve_safety_checks(call):
    return False


def start_desktop(sandbox):
    sandbox.computer_use.start()
    deadline = time.monotonic() + 60
    while True:
        status = sandbox.computer_use.status()
        if status.desktop == "ready":
            return
        if status.desktop == "failed":
            raise RuntimeError(f"The desktop failed to start: {status.cause.message}")
        if time.monotonic() > deadline:
            raise RuntimeError(
                f"The desktop did not start in time (last status: {status.desktop})."
            )
        time.sleep(2)


def desktop_env(sandbox):
    # The desktop's window manager (xfwm4) runs with the desktop's X display
    # and a PATH on which the desktop's own apps, Firefox included, are found.
    command = "tr '\\0' '\\n' < /proc/$(pgrep -o -f xfwm4)/environ"
    lines = sandbox.exec(command).stdout.splitlines()
    env = dict(line.split("=", 1) for line in lines if "=" in line)
    if "DISPLAY" not in env:
        raise RuntimeError("Found no desktop session in the sandbox.")
    return {"DISPLAY": env["DISPLAY"], "PATH": env["PATH"]}


def open_browser(sandbox):
    # The browser keeps running, so it is started in the background.
    browser = sandbox.process.start(
        argv=["firefox-esr", START_URL],
        env=desktop_env(sandbox),
        tag="openai-computer-use",
    )
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        windows = sandbox.computer_use.display.windows().windows
        if any(window.title.startswith(START_TITLE) for window in windows):
            time.sleep(2)  # let the page finish drawing
            if browser.get().state == "terminal":
                raise RuntimeError("The browser exited while the page was opening.")
            return
        if browser.get().state == "terminal":
            raise RuntimeError("The browser exited before the page opened.")
        time.sleep(1)
    raise RuntimeError(f"The browser did not open {START_URL} in time.")


def main():
    consent = input("Allow screenshots and one click? [y/N] ")
    if consent.lower() != "y":
        return

    daytona = Daytona(DaytonaConfig(request_timeout=REQUEST_TIMEOUT))
    sandbox = None
    toolset = None
    try:
        sandbox = daytona.v2.create(lifecycle_policy=LIFECYCLE_POLICY)
        start_desktop(sandbox)
        open_browser(sandbox)

        displays = sandbox.computer_use.display.info().displays
        active = [display for display in displays if display.is_active]
        if len(active) != 1 or active[0].x != 0 or active[0].y != 0:
            raise RuntimeError("Expected one active display at (0, 0).")

        driver = DaytonaDriver(sandbox.computer_use, active[0])
        toolset = ComputerToolset(driver)
        request = {
            "model": os.environ["OPENAI_MODEL"],
            "store": False,
            "tools": [{"type": "computer"}],
            "tool_choice": "required",
            "input": TASK,
        }
        with OpenAI(timeout=30, max_retries=0) as client:
            response = toolset.run(
                client,
                request,
                max_steps=MAX_STEPS,
                before_action=before_action,
                approve_safety_checks=approve_safety_checks,
            )
        if not driver.clicked:
            raise RuntimeError("The model returned without clicking.")
        print(response.output_text)
    finally:
        try:
            if toolset is not None:
                toolset.close()
        finally:
            if sandbox is not None:
                sandbox.delete()
                print(f"Deleted sandbox {sandbox.id}")


if __name__ == "__main__":
    main()
