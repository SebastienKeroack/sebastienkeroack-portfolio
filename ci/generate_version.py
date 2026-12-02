#                                  MIT License
#                       Copyright 2026, Sébastien Kéroack
# ==============================================================================
# --- References:
# see: https://semver.org/
# ==============================================================================

import json
import re
import subprocess
from pathlib import Path

UNKNOWN = "Unknown"
SEMVER_PATTERN = re.compile(
    r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-(alpha|beta|rc)\.(0|[1-9][0-9]*))?$"
)


def parse_semver(raw: str) -> str:
    """Validate and return a canonical leading-v SemVer 2.0.0 string."""
    if "\x00" in raw:
        raise ValueError("Invalid version string: NUL byte not allowed")
    cleaned = raw.removesuffix("\n").removesuffix("\r")
    if "\n" in cleaned or "\r" in cleaned:
        raise ValueError("version.txt must contain a single version line")
    candidate = cleaned.strip()
    if not candidate:
        raise ValueError("Missing version string")
    if not SEMVER_PATTERN.match(candidate):
        raise ValueError(f"Invalid version string: {candidate}")
    return candidate


def bare_semver(version: str) -> str:
    """Return bare SemVer 2.0.0 without leading `v` for package.json."""
    return parse_semver(version)[1:]


def read_version_file(version_file: Path) -> str:
    """Read and validate the single-line leading-v SemVer string from version.txt."""
    return parse_semver(version_file.read_text(encoding="utf-8"))


def get_sha(project_root: str | Path) -> str:
    project_root = Path(project_root)

    # If not a git working tree.
    if not (project_root / ".git").exists():
        return UNKNOWN

    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=project_root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        sha = result.stdout.strip()
        return sha if sha and sha != "HEAD" else UNKNOWN
    except Exception:
        return UNKNOWN


def get_tag(project_root: str | Path) -> str:
    try:
        tag = subprocess.run(
            ["git", "describe", "--tags", "--exact-match"],
            cwd=project_root,
            encoding="ascii",
            capture_output=True,
        ).stdout.strip()
        return tag or UNKNOWN
    except Exception:
        return UNKNOWN


def get_project_version(
    sha: str | None = None, *, project_root: str | Path | None = None
) -> str:
    """Determine the project version string from version.txt and optional git SHA."""
    root = (
        Path(project_root)
        if project_root is not None
        else Path(__file__).absolute().parent.parent
    )
    version_file = root / "version.txt"
    if version_file.exists():
        version = read_version_file(version_file)
    else:
        version = UNKNOWN
    if sha and sha != UNKNOWN:
        version += f"+git{sha[:7]}"
    return version


def sync_version_files(project_root: str | Path, version: str) -> str:
    """Write canonical leading-v SemVer to version.txt and bare SemVer to package.json."""
    root = Path(project_root)
    canonical = parse_semver(version)
    bare = bare_semver(canonical)

    package_path = root / "package.json"
    package_data = json.loads(package_path.read_text(encoding="utf-8"))
    if not isinstance(package_data, dict):
        raise ValueError("package.json must be a JSON object")
    if "version" not in package_data:
        raise ValueError("package.json must have a root version")

    package_data["version"] = bare
    (root / "version.txt").write_text(f"{canonical}\n", encoding="utf-8")
    package_path.write_text(
        json.dumps(package_data, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return canonical


if __name__ == "__main__":
    project_root = Path(__file__).parent.parent
    tagged_version = get_tag(project_root)
    if tagged_version != UNKNOWN and SEMVER_PATTERN.match(tagged_version):
        canonical_version = tagged_version
    else:
        canonical_version = read_version_file(project_root / "version.txt")

    sync_version_files(project_root, canonical_version)
