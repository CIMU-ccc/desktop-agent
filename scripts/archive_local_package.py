from pathlib import Path
import hashlib
import json
import os
import zipfile


ROOT = Path(__file__).resolve().parents[1]
DIST_ROOT = (ROOT / "dist-local").resolve()
SOURCE = (DIST_ROOT / "剧本Agent-win-x64").resolve()
VERSION = json.loads((ROOT / "package.json").read_text("utf-8"))["version"]
TARGET = (DIST_ROOT / f"剧本Agent-{VERSION}-win-x64-local.zip").resolve()
TEMP = TARGET.with_suffix(".zip.tmp")
PACKAGE_PREFIX = f"{SOURCE.name}/"
REQUIRED_ARCHIVE_FILES = {
    f"{PACKAGE_PREFIX}剧本Agent.exe",
    f"{PACKAGE_PREFIX}package-manifest.json",
    f"{PACKAGE_PREFIX}resources/app/package.json",
    f"{PACKAGE_PREFIX}resources/app/src/main.js",
    f"{PACKAGE_PREFIX}resources/app/backend/app.py",
    f"{PACKAGE_PREFIX}resources/app/backend/requirements.txt",
    f"{PACKAGE_PREFIX}resources/app/LICENSE",
}
FORBIDDEN_ARCHIVE_PREFIXES = {
    f"{PACKAGE_PREFIX}workspace/",
    f"{PACKAGE_PREFIX}resources/app/workspace/",
    f"{PACKAGE_PREFIX}resources/app/logs/",
    f"{PACKAGE_PREFIX}resources/app/tests/",
    f"{PACKAGE_PREFIX}resources/app/workflows/",
    f"{PACKAGE_PREFIX}resources/app/assets/",
    f"{PACKAGE_PREFIX}resources/app/backups/",
    f"{PACKAGE_PREFIX}resources/app/.git/",
}


def ensure_within(candidate: Path, root: Path) -> None:
    if root != candidate and root not in candidate.parents:
        raise RuntimeError(f"unsafe package path: {candidate}")


ensure_within(SOURCE, DIST_ROOT)
ensure_within(TARGET, DIST_ROOT)
if not (SOURCE / "剧本Agent.exe").is_file():
    raise RuntimeError("local package executable is missing")
TEMP.unlink(missing_ok=True)

with zipfile.ZipFile(TEMP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    for file in SOURCE.rglob("*"):
        if file.is_file():
            relative_to_source = file.relative_to(SOURCE)
            if relative_to_source.parts and relative_to_source.parts[0] == "workspace":
                continue
            archive.write(file, file.relative_to(DIST_ROOT).as_posix())

with zipfile.ZipFile(TEMP, "r") as archive:
    names = set(archive.namelist())
    if archive.testzip() is not None:
        raise RuntimeError("local package archive verification failed")
    missing = sorted(REQUIRED_ARCHIVE_FILES - names)
    if missing:
        raise RuntimeError(f"local package archive is missing required files: {missing}")
    forbidden = sorted(
        name for name in names
        if any(name.startswith(prefix) for prefix in FORBIDDEN_ARCHIVE_PREFIXES)
    )
    if forbidden:
        raise RuntimeError(f"local package archive contains private or development data: {forbidden[:5]}")

os.replace(TEMP, TARGET)
digest = hashlib.sha256(TARGET.read_bytes()).hexdigest()
checksum_path = (DIST_ROOT / "SHA256SUMS.txt").resolve()
ensure_within(checksum_path, DIST_ROOT)
checksum_path.write_text(f"{digest} *{TARGET.name}\n", encoding="utf-8")
for previous in DIST_ROOT.glob("剧本Agent-*-win-x64-local.zip"):
    resolved_previous = previous.resolve()
    ensure_within(resolved_previous, DIST_ROOT)
    if resolved_previous != TARGET:
        resolved_previous.unlink(missing_ok=True)
print({
    "ok": True,
    "package": str(TARGET),
    "bytes": TARGET.stat().st_size,
    "sha256": digest,
    "checksum": str(checksum_path),
})
