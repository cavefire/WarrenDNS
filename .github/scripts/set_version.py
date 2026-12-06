from __future__ import annotations

import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$")
PRE_ORDER = {"alpha": 0, "beta": 1, "rc": 2}


def key(version: str) -> tuple:
    """Sort key: 1.2.0-alpha.1 < 1.2.0-rc.1 < 1.2.0 < 1.2.1."""
    match = VERSION.match(version)
    if not match:
        raise ValueError(f"not a version: {version}")
    major, minor, patch, pre, number = match.groups()
    release = (int(major), int(minor), int(patch))
    return (*release, 1, 0, 0) if pre is None else (*release, 0, PRE_ORDER[pre], int(number))


def set_cargo(version: str) -> list[str]:
    changed = []
    toml = Path("Cargo.toml")
    text = toml.read_text(encoding="utf-8")
    # the first version line is the one of [package]
    new = re.sub(r'^version = "[^"]*"', f'version = "{version}"', text, count=1, flags=re.M)
    if new != text:
        toml.write_text(new, encoding="utf-8")
        changed.append(str(toml))

    lock = Path("Cargo.lock")
    text = lock.read_text(encoding="utf-8")
    new = re.sub(
        r'^(name = "warrendns"\nversion = )"[^"]*"', rf'\1"{version}"', text, count=1, flags=re.M
    )
    if new != text:
        lock.write_text(new, encoding="utf-8")
        changed.append(str(lock))
    return changed


def with_version(data: dict, version: str) -> dict:
    """The object with "version" set, right after "name" if it had none."""
    if "version" in data:
        return {**data, "version": version}
    out = {}
    for k, v in data.items():
        out[k] = v
        if k == "name":
            out["version"] = version
    out.setdefault("version", version)
    return out


def set_npm(version: str) -> list[str]:
    files = subprocess.run(
        ["git", "ls-files", "*package.json", "*package-lock.json"],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    changed = []
    for name in files:
        path = Path(name)
        text = path.read_text(encoding="utf-8")
        data = json.loads(text)
        data = with_version(data, version)
        # the lockfile repeats it for the root package
        if path.name == "package-lock.json" and "" in data.get("packages", {}):
            data["packages"][""] = with_version(data["packages"][""], version)
        new = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        if new != text:
            path.write_text(new, encoding="utf-8")
            changed.append(name)
    return changed


def main() -> None:
    args = sys.argv[1:]
    only_newer = "--only-newer" in args
    args = [a for a in args if a != "--only-newer"]
    if len(args) != 1 or not VERSION.match(args[0]):
        sys.exit(__doc__)
    version = args[0]

    with open("Cargo.toml", "rb") as file:
        current = tomllib.load(file)["package"]["version"]
    if only_newer and VERSION.match(current) and key(current) > key(version):
        print(f"Cargo.toml has {current}, newer than {version}: nothing to do")
        return

    for name in set_cargo(version) + set_npm(version):
        print(name)


if __name__ == "__main__":
    main()
