"""The app's model manifests, for research code (decision 20).

Research loads models through the same manifests the app ships (`app/src/models/manifests/`), so an
experiment names a role and a manifest id, never a file path, and a model that wins an eval is already
described the way the app will load it. Every file is checked against its manifest's SHA-256 before use.

    from models import manifests, open_session
    rec = manifests("text-recognizer")["ppocr-v6-small-rec"]
    session = open_session(rec)   # onnxruntime.InferenceSession

A new candidate for a role is a new manifest file; nothing here changes.
"""

import hashlib
import json
import os
from importlib import metadata
from pathlib import Path

MANIFESTS = Path(__file__).resolve().parents[1] / "app" / "src" / "models" / "manifests"


def manifests(role=None):
    """Every manifest by id, or only those for one role."""
    found = {}
    for path in sorted(MANIFESTS.glob("*.json")):
        m = json.loads(path.read_text())
        if role is None or m["role"] == role:
            found[m["id"]] = m
    return found


def resolve(source):
    """Local path of a manifest source: a file inside an installed wheel, a downloaded url in ./models, or a
    file in the local copy of the owner's dev folder ($FORT_OWNER_DRIVE)."""
    if source["kind"] == "pypi-wheel":
        dist = metadata.distribution(source["package"])
        if dist.version != source["version"]:
            raise RuntimeError(f"{source['package']} {dist.version} installed, manifest wants {source['version']}")
        return Path(dist.locate_file(source["path"]))
    if source["kind"] == "url":
        return Path("models") / source["url"].rsplit("/", 1)[-1]
    if source["kind"] == "owner-drive":
        # a local copy of the owner's dev folder in Drive; models trained here live under its models/
        return Path(os.environ.get("FORT_OWNER_DRIVE", Path.home() / ".cache" / "fort" / "owner-drive")) / source["path"]
    raise ValueError(f"unknown source kind {source['kind']}")


def verified(path, sha256):
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if digest != sha256:
        raise RuntimeError(f"{path}: hash {digest} does not match the manifest")
    return Path(path)


def model_file(manifest):
    return verified(resolve(manifest["source"]), manifest["sha256"])


def option_file(manifest, key):
    """A file named in a manifest's options with its own path and hash, such as a recognizer's charset."""
    opt = manifest["options"][key]
    source = {**manifest["source"], "path": opt["path"]}
    return verified(resolve(source), opt["sha256"])


def open_session(manifest, providers=("CPUExecutionProvider",)):
    import onnxruntime

    return onnxruntime.InferenceSession(str(model_file(manifest)), providers=list(providers))
