import builtins
import getpass
import os
from pathlib import Path
from dotenv import load_dotenv

ROOT_ENV = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(dotenv_path=ROOT_ENV, override=True)

_original_input = builtins.input
_original_getpass = getpass.getpass
_is_patched = False

PLACEHOLDER_EMAILS = {"", "your_f1_email@example.com"}
PLACEHOLDER_PASSWORDS = {"", "your_f1_password"}


def enable_f1_auto_login() -> None:
    global _is_patched
    if _is_patched:
        return

    email = os.getenv("F1_EMAIL", "").strip()
    password = os.getenv("F1_PASSWORD", "").strip()

    if email in PLACEHOLDER_EMAILS or password in PLACEHOLDER_PASSWORDS:
        return

    def _auto_input(prompt: str = "") -> str:
        if "F1 account email" in str(prompt):
            return email
        return _original_input(prompt)

    def _auto_getpass(prompt: str = "Password: ", stream=None) -> str:
        if "F1 account password" in str(prompt):
            return password
        return _original_getpass(prompt, stream=stream)

    builtins.input = _auto_input
    getpass.getpass = _auto_getpass
    _is_patched = True