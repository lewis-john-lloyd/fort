"""The leak guard finds the shapes a real house's data takes, and refuses unlisted or tagged binaries."""

import hashlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import leak_guard  # noqa: E402


@pytest.fixture
def findings(tmp_path, monkeypatch):
    """Write text or bytes to a path relative to a temp repo root and return the check names found."""
    monkeypatch.chdir(tmp_path)

    def run(content, relpath="src/example.ts"):
        path = Path(relpath)
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content)
        return [name for _, name, _ in leak_guard.scan(relpath)]

    return run


def allow(path, data):
    """List a binary fixture in tests/fixtures/BINARIES by its hash."""
    listing = Path(leak_guard.ALLOWED_BINARIES)
    listing.parent.mkdir(parents=True, exist_ok=True)
    listing.write_text(f"{path} {hashlib.sha256(data).hexdigest()}  # made up\n")


def test_flags_account_number(findings):
    assert findings("const meter = '123456789012';\n") == ["account-number-shaped digit run"]


def test_flags_dollar_amount_outside_fixtures(findings):
    assert findings("quote = '$2,150.00'\n") == ["dollar amount"]


def test_flags_named_coordinates_even_in_fixtures(findings):
    assert findings('{"lat": 12.345, "lon": 0.0}\n', "tests/fixtures/site.json") == ["geographic coordinate"]
    assert findings("const site = { longitude: -12.3456 };\n") == ["geographic coordinate"]


def test_made_up_null_island_coordinates_pass(findings):
    assert findings('{"lat": 0.01, "lon": -0.02}\n', "tests/fixtures/site.json") == []


def test_flags_a_coordinate_pair_outside_fixtures(findings):
    assert findings("pinned at 12.34567, -98.76543\n", "docs/notes.md") == ["coordinate pair"]


def test_geometry_in_meters_is_not_a_coordinate(findings):
    assert findings("wall = [3.2512, 4.1000, 2.4384]\n", "tests/fixtures/walls.json") == []


def test_flags_mac_address(findings):
    assert findings("router 0a:1b:2c:3d:4e:5f\n") == ["MAC address"]


def test_flags_drive_url_even_in_fixtures(findings):
    assert findings("see https://drive.google.com/file/d/abc\n", "tests/fixtures/notes.txt") == ["Google Drive URL"]


def test_flags_oauth_secrets(findings):
    assert findings("secret = 'GOCSPX-" + "a" * 28 + "'\n") == ["Google OAuth client secret"]
    assert findings("token = 'ya29." + "Xy_z-" * 8 + "'\n") == ["Google OAuth token"]


def test_ignores_dates_versions_and_short_numbers(findings):
    assert findings("when = '2026-10-21'; n = 1500; v = '0.17.6'\n") == []


def test_allow_marker(findings):
    assert findings("x = 123456789012  // leak-guard: allow\n") == []


def test_unlisted_binary_is_refused(findings):
    assert findings(b"\x89PNG\r\n\x1a\n\0\0", "tests/fixtures/plan.png") == [leak_guard.BINARY]


def test_a_photo_named_as_text_is_still_binary(findings):
    assert findings(b"\xff\xd8\xff\xe0\0\x10JFIF", "docs/notes.txt") == [leak_guard.BINARY]


def test_listed_binary_with_changed_contents_is_refused(findings):
    allow("tests/fixtures/plan.png", b"\x89PNG one")
    assert findings(b"\x89PNG two\0", "tests/fixtures/plan.png") == [leak_guard.CHANGED]


def test_listed_image_with_exif_is_refused(findings):
    data = b"\xff\xd8\xff\xe1\0\x10Exif\x00\x00MM\0*"
    allow("tests/fixtures/photo.jpg", data)
    assert findings(data, "tests/fixtures/photo.jpg") == [leak_guard.METADATA]


def test_listed_clean_image_passes(findings):
    data = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"
    allow("tests/fixtures/plan.png", data)
    assert findings(data, "tests/fixtures/plan.png") == []


def test_a_listing_outside_the_fixture_folders_allows_nothing(findings):
    data = b"ply\nformat binary_little_endian 1.0\n\0"
    allow("scans/room.ply", data)
    assert findings(data, "scans/room.ply") == [leak_guard.BINARY]
