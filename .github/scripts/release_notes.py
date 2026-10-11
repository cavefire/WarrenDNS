"""Write the release notes for the draft release.

Usage: release_notes.py <previous release tag or ""> <output file>

Lists the commits since the previous release (merge commits and the commits of
github-actions[bot] left out), grouped by their conventional-commit type if they
have one, each with its pull request and its author's GitHub login. Needs
GITHUB_REPOSITORY and, for logins and pull requests, GH_TOKEN.

Also works out the version of the release: the version in Cargo.toml or, when
that is released already, the next one (1.2.0 -> 1.2.1, 1.2.0-rc.1 -> 1.2.0-rc.2).
It is written to GITHUB_OUTPUT as "version" (and printed).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request

SECTIONS = [
    ("break", "💥 Breaking Changes"),
    ("fix", "🐛 Fixes"),
    ("feat", "✨ Features"),
    ("perf", "⚡ Improvements"),
    ("refactor", "♻️ Refactors"),
    ("chore", "🧹 Chores"),
    ("doc", "📚 Docs"),
    ("revert", "🌀 Reverts"),
    ("ci", "🛠️ CI"),
    ("test", "✅ Tests"),
]
OTHER = "➕ Changes"
SECURITY = "🔒 Security"
# what GitHub calls the merge from a private security advisory fork
ADVISORY_MERGE = "Merge commit from fork"
BOT = "github-actions[bot]"

REPOSITORY = os.environ["GITHUB_REPOSITORY"]
TOKEN = os.environ.get("GH_TOKEN", "")


def github(path: str):
    """Return the JSON of a GitHub API GET, or None if it is unavailable."""
    request = urllib.request.Request(
        f"https://api.github.com/repos/{REPOSITORY}/{path}",
        headers={
            "Accept": "application/vnd.github+json",
            **({"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except (urllib.error.URLError, TimeoutError, ValueError) as err:
        print(f"GitHub API {path}: {err}", file=sys.stderr)
        return None


def commits(since: str) -> list[tuple[str, str, str]]:
    """Return (sha, subject, author name) of the non-merge commits since a tag."""
    revisions = f"{since}..HEAD" if since else "HEAD"
    log = subprocess.run(
        ["git", "log", "--no-merges", "--reverse", "--format=%H%x1f%s%x1f%an", revisions],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    rows = [tuple(line.split("\x1f", 2)) for line in log.splitlines() if line]
    return [row for row in rows if row[2] != BOT]


def section_for(subject: str) -> str:
    """Return the section header for a commit subject."""
    if subject == ADVISORY_MERGE:
        return SECURITY
    match = re.match(r"(\w+)(\([^)]*\))?!?:", subject)
    if not match:
        return OTHER
    commit_type = match.group(1).lower()
    for prefix, header in SECTIONS:
        if commit_type.startswith(prefix):
            return header
    return OTHER


def entry(sha: str, subject: str, author: str) -> str:
    """Return the Markdown line for one commit."""
    if subject == ADVISORY_MERGE:
        subject = "security: fix from a private security advisory"
    details = github(f"commits/{sha}") or {}
    login = (details.get("author") or {}).get("login")
    by = f"@{login}" if login else author

    pulls = github(f"commits/{sha}/pulls") or []
    numbers = [p["number"] for p in pulls if p.get("merged_at")]
    if numbers and f"#{numbers[0]}" not in subject:
        subject += f" (#{numbers[0]})"

    url = f"https://github.com/{REPOSITORY}/commit/{sha}"
    return f"- {subject} by {by} in [`{sha[:7]}`]({url})"


def next_version(tags: list[str], version: str) -> str:
    """Return the version, or the one after it if it has a tag already."""
    while f"v{version}" in tags:
        main, _, pre = version.partition("-")
        if pre:
            name, _, number = pre.rpartition(".")
            version = f"{main}-{name}.{int(number) + 1}"
        else:
            major, minor, patch = (int(part) for part in main.split("."))
            version = f"{major}.{minor}.{patch + 1}"
    return version


def main() -> None:
    since, output = sys.argv[1], sys.argv[2]

    tags = subprocess.run(
        ["git", "tag", "--list"], capture_output=True, text=True, check=True
    ).stdout.split()
    with open("Cargo.toml", "rb") as file:
        cargo_version = tomllib.load(file)["package"]["version"]
    version = next_version(tags, cargo_version)
    if version != cargo_version:
        print(f"Cargo.toml says {cargo_version}, which is released already")
    print(f"Next version: {version}")
    if github_output := os.environ.get("GITHUB_OUTPUT"):
        with open(github_output, "a", encoding="utf-8") as file:
            file.write(f"version={version}\n")
    grouped: dict[str, list[str]] = {}
    for sha, subject, author in commits(since):
        grouped.setdefault(section_for(subject), []).append(entry(sha, subject, author))

    parts = []
    headers = [header for _, header in SECTIONS]
    for header in [headers[0], SECURITY, *headers[1:], OTHER]:
        if header in grouped:
            parts.append(f"### {header}\n\n" + "\n".join(grouped[header]))
    if not parts:
        parts.append("No changes yet.")
    if since:
        parts.append(
            f"**Full Changelog**: https://github.com/{REPOSITORY}/compare/{since}...v{version}"
        )

    with open(output, "w", encoding="utf-8") as file:
        file.write("\n\n".join(parts) + "\n")


if __name__ == "__main__":
    main()
