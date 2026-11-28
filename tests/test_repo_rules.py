"""Rules about the repo itself: CI's supply chain, the hooks, and the house style."""

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))
HOOKS = ("pre-commit", "commit-msg", "pre-push")
EM_DASH = "—"


def tracked():
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files"], capture_output=True, text=True, check=True).stdout
    return [ROOT / line for line in out.splitlines() if line]


def test_every_action_is_pinned_to_a_commit_and_the_token_only_reads():
    assert WORKFLOWS
    for path in WORKFLOWS:
        text = path.read_text()
        uses = re.findall(r"uses:\s*(\S+)", text)
        assert uses and all(re.fullmatch(r"[\w.-]+/[\w.-]+@[0-9a-f]{40}", u) for u in uses), (path.name, uses)
        assert re.search(r"(?m)^permissions:\n\s+contents: read\s*$", text), path.name


def test_every_hook_runs_the_push_guard():
    for name in HOOKS:
        text = (ROOT / ".githooks" / name).read_text()
        assert text.startswith("#!/bin/sh") and "tools/push_guard.py" in text, name


def test_no_em_dashes_in_tracked_text():
    found = []
    for path in tracked():
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue
        if EM_DASH in text and path.name != Path(__file__).name:
            found.append(str(path.relative_to(ROOT)))
    assert not found, found
