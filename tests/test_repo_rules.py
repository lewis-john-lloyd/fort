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


# The app's npm dependencies. Adding one is a reviewed change to this list (docs/safety.md).
# three: drawing, decision 18 (it has no dependencies of its own); @types/three: its types, build time only.
ALLOWED_DEPENDENCIES = {"three"}
ALLOWED_DEV_DEPENDENCIES = {"@types/three", "@webgpu/types", "typescript", "vite", "vitest"}


def test_npm_dependencies_are_allowlisted_and_pinned_exactly():
    import json

    package = json.loads((ROOT / "app" / "package.json").read_text())
    deps = package.get("dependencies", {})
    dev = package.get("devDependencies", {})
    assert set(deps) <= ALLOWED_DEPENDENCIES, set(deps) - ALLOWED_DEPENDENCIES
    assert set(dev) <= ALLOWED_DEV_DEPENDENCIES, set(dev) - ALLOWED_DEV_DEPENDENCIES
    for name, version in {**deps, **dev}.items():
        assert re.fullmatch(r"\d+\.\d+\.\d+", version), (name, version)


def test_the_lockfile_pins_every_package_to_the_npm_registry_with_a_hash():
    import json

    lock = json.loads((ROOT / "app" / "package-lock.json").read_text())
    assert lock["lockfileVersion"] == 3
    for path, entry in lock["packages"].items():
        if not path or entry.get("link"):
            continue
        assert entry.get("resolved", "").startswith("https://registry.npmjs.org/"), path
        assert entry.get("integrity", "").startswith("sha512-"), path


def test_ci_builds_and_tests_the_native_core_with_both_compilers():
    text = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    assert "ctest --preset" in text
    assert re.search(r"cxx:\s*\[g\+\+, clang\+\+\]", text)
