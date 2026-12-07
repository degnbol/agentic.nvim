#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["yt-dlp"]
# ///
"""Read the cookies of a browser profile on macOS (yt_dlp.cookies).

Reads `<browser>[:<profile>]` from the first argument: `chrome` or `zen`, and
the profile directory name. Default profile: Chrome's `Default`; Zen's
`Default` of the `[Install*]` section of profiles.ini.

Writes a Playwright storage state as JSON to stdout. `cookies` have
`expires` in Unix seconds (-1 for a session cookie), `sameSite` Lax and
`httpOnly` false (yt_dlp does not read them). `origins` is empty.

Works while the browser runs, and includes cookies that are still in the
write-ahead log. Chrome's cookies are decrypted with its key from the login
keychain, which can show a prompt.

yt_dlp's warnings go to stderr. When a cookie does not decrypt (such as when
the keychain prompt is denied), the script exits non-zero.
"""

import configparser
import contextlib
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path
from typing import Literal, cast, get_args

from yt_dlp.cookies import YDLLogger, extract_cookies_from_browser

Browser = Literal["chrome", "zen"]

SUPPORT = Path.home() / "Library/Application Support"
CHROME_EPOCH_S = 11_644_473_600
"""Seconds from 1601-01-01, the epoch of Chrome's cookie times, to the Unix epoch."""


def cookie_database(browser: Browser, profile: str | None) -> Path:
    """Return the cookie database of a browser profile.

    Args:
        browser: The browser.
        profile: The profile directory name; None for the default profile.

    Returns:
        The path of the SQLite file.
    """
    if browser == "chrome":
        return SUPPORT / "Google/Chrome" / (profile or "Default") / "Network/Cookies"
    zen = SUPPORT / "zen"
    if profile:
        return zen / "Profiles" / profile / "cookies.sqlite"
    ini = configparser.ConfigParser()
    ini.read(zen / "profiles.ini")
    install = next(
        (section for section in ini.sections() if section.startswith("Install")),
        None,
    )
    if install is None:
        sys.exit(f"{zen / 'profiles.ini'} has no [Install*] section; name the profile")
    return zen / ini[install]["Default"] / "cookies.sqlite"


def copy_database(database: Path, directory: Path) -> None:
    """Copy a SQLite database with its journal files, and checkpoint the write-ahead log of the copy.

    Args:
        database: The database file.
        directory: The directory of the copy; the files keep their names.
    """
    for suffix in ("", "-wal", "-journal"):
        source = database.with_name(database.name + suffix)
        if source.exists():
            shutil.copyfile(source, directory / source.name)
    with contextlib.closing(sqlite3.connect(directory / database.name)) as connection:
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")


class WarningLogger(YDLLogger):
    """A yt_dlp logger that writes warnings and errors to stderr and keeps those about decryption."""

    def __init__(self) -> None:
        super().__init__()
        self.decryption: list[str] = []

    def warning(self, message, only_once=False):
        print(message, file=sys.stderr)
        if "decrypt" in message:
            self.decryption.append(message)

    def error(self, message, *, is_error=True):
        print(message, file=sys.stderr)


def main(browser: Browser, profile: str | None) -> None:
    """Write the cookies of a browser profile to stdout, as the module docstring gives.

    Args:
        browser: The browser.
        profile: The profile directory name; None for the default profile.
    """
    database = cookie_database(browser, profile)
    if not database.exists():
        sys.exit(f"no cookie database at {database}")
    with tempfile.TemporaryDirectory() as directory:
        copy_database(database, Path(directory))
        logger = WarningLogger()
        jar = extract_cookies_from_browser(
            "chrome" if browser == "chrome" else "firefox", directory, logger
        )
    if logger.decryption:
        sys.exit(
            f"cookies do not decrypt ({logger.decryption[0]}); allow the keychain prompt"
        )
    cookies = []
    for cookie in jar:
        expires = cookie.expires
        # yt_dlp keeps Chrome's expires_utc: microseconds since 1601-01-01.
        if expires is not None and browser == "chrome":
            expires = expires / 1e6 - CHROME_EPOCH_S
        cookies.append(
            {
                "name": cookie.name,
                "value": cookie.value,
                "domain": cookie.domain,
                "path": cookie.path,
                "expires": -1 if expires is None else expires,
                "httpOnly": False,
                "secure": bool(cookie.secure),
                "sameSite": "Lax",
            }
        )
    json.dump({"cookies": cookies, "origins": []}, sys.stdout)


if __name__ == "__main__":
    name, _, profile = sys.argv[1].partition(":")
    if name not in get_args(Browser):
        sys.exit(f"unknown browser: {name}; use chrome or zen")
    main(cast(Browser, name), profile or None)
