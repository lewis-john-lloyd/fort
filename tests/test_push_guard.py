"""The push guard stops a real house's values and the leak patterns in what is about to be committed or
pushed."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
import denylist  # noqa: E402
import push_guard  # noqa: E402


@pytest.fixture
def deny(tmp_path):
    def build(text):
        path = tmp_path / "deny.txt"
        path.write_text(text)
        return push_guard.load_denylist(path)

    return build


def test_words_match_whole_and_ignore_case(deny):
    words = deny("# comment\nSample Way\nExampleton\n")
    assert push_guard.denied("the house on SAMPLE WAY", *words) == ["Sample Way"]
    assert push_guard.denied("exampleton_panel.json", *words) == ["Exampleton"]
    assert push_guard.denied("sampleway and Exampletonville", *words) == []


def test_a_word_split_by_an_invisible_character_or_written_wide_is_still_found(deny):
    words = deny("Exampleton\n")
    assert push_guard.denied("Example​ton", *words) == ["Exampleton"]
    assert push_guard.denied("Ｅxampleton", *words) == ["Exampleton"]  # a fullwidth E


def test_amounts_and_whole_figures_match_however_written(deny):
    values = deny("1234.56\n23456\n")
    assert push_guard.denied('quote "1 234 56"', *values) == ["1234.56"]
    assert push_guard.denied("invoice 23,456.00", *values) == ["23456"]  # leak-guard: allow (made up)
    assert push_guard.denied("id 1234567 and v23456", *values) == []


def test_a_name_inside_a_github_address_is_not_a_finding(deny):
    words = deny("alex\n")
    assert push_guard.denied("https://github.com/alex/fort", *words) == []
    assert push_guard.denied("ask alex", *words) == ["alex"]


def test_a_file_named_for_a_house_value_is_a_finding(deny):
    words = deny("Exampleton\n")
    assert push_guard.path_findings(["docs/exampleton_plan.md", "src/ok.ts"], words) == [
        "docs/exampleton_plan.md: house value 'Exampleton' in the file's name"
    ]


def test_the_denylist_builder_keeps_words_and_uneven_amounts(tmp_path):
    (tmp_path / "words.txt").write_text("# names\nExampleton\n\nSample Way\n")
    quotes = "item,amount\npanel,$1234.56\nround,$2000.00\nsmall,$12.34\nbig,23456\n"  # leak-guard: allow (made up)
    (tmp_path / "quotes.csv").write_text(quotes)
    out = tmp_path / "out.txt"
    with out.open("w") as f:
        subprocess.run(
            [
                sys.executable,
                str(TOOLS / "denylist.py"),
                "--words",
                str(tmp_path / "words.txt"),
                str(tmp_path / "quotes.csv"),
            ],
            stdout=f,
            check=True,
        )
    lines = [line for line in out.read_text().splitlines() if not line.startswith("#")]
    assert lines == ["Exampleton", "Sample Way", "1234.56", "23456"]
    assert denylist.MIN_AMOUNT == 100.0


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout


@pytest.fixture
def repo(tmp_path, monkeypatch):
    """A scratch repo with a denylist, run from its root as the hooks are."""
    root = tmp_path / "repo"
    root.mkdir()
    git(root, "init", "-q")
    git(root, "config", "user.email", "alex@example.com")
    git(root, "config", "user.name", "alex")
    (tmp_path / "deny.txt").write_text("Exampleton\n")
    monkeypatch.setenv("FORT_DENYLIST", str(tmp_path / "deny.txt"))
    monkeypatch.chdir(root)
    return root


def staged(repo, relpath, content):
    path = repo / relpath
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        path.write_bytes(content)
    else:
        path.write_text(content)
    git(repo, "add", relpath)
    return push_guard.main([], ["--staged"])


def test_staged_house_value_is_stopped(repo):
    assert staged(repo, "docs/notes.md", "The plan for Exampleton.\n") == 1


def test_staged_photo_is_stopped(repo):
    assert staged(repo, "docs/kitchen.jpg", b"\xff\xd8\xff\xe1Exif\x00\x00") == 1


def test_staged_clean_text_passes(repo):
    assert staged(repo, "docs/notes.md", "Walls are parametric segments.\n") == 0


def test_a_commit_message_is_checked(repo, tmp_path):
    message = tmp_path / "msg.txt"
    message.write_text("Map the panel in Exampleton\n\n# a git comment line, ignored: Exampleton\n")
    assert push_guard.main([], ["--message", str(message)]) == 1
    message.write_text("Map the panel\n")
    assert push_guard.main([], ["--message", str(message)]) == 0


def test_without_a_denylist_the_commit_stops_unless_skipped(repo, monkeypatch, tmp_path):
    monkeypatch.setenv("FORT_DENYLIST", str(tmp_path / "missing.txt"))
    assert staged(repo, "docs/notes.md", "fine\n") == 1
    monkeypatch.setenv("FORT_NO_DENYLIST", "1")
    assert push_guard.main([], ["--staged"]) == 0
    assert os.environ["FORT_NO_DENYLIST"] == "1"
