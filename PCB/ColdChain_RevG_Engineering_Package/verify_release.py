"""Verify packaged file hashes and rerun native KiCad 9 ERC, DRC and parity.

Run python3 verify_release.py in the extracted package. KiCad 9's kicad-cli
must be on PATH or supplied with --kicad-cli. Only Python's standard library
is required. Temporary project copies keep the delivered files intact.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
PROJECTS = ("ColdChain_Pod_RevG", "ColdChain_Gateway_RevG")


def check_manifest():
    entries = (ROOT / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
    for entry in entries:
        digest, relative_name = entry.split("  ", 1)
        file = ROOT / relative_name
        if not file.is_file():
            raise ValueError(f"Missing package file: {relative_name}")
        with file.open("rb") as stream:
            file_hash = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                file_hash.update(chunk)
        if digest != file_hash.hexdigest():
            raise ValueError(f"Changed package file: {relative_name}")
    print(f"SHA-256 verified for {len(entries)} files.")


def native_check(executable, directory, project):
    for domain, action, extension in (("sch", "erc", "kicad_sch"), ("pcb", "drc", "kicad_pcb")):
        report = directory / f"{action}.json"
        arguments = [executable, domain, action, "--exit-code-violations",
                     "--severity-all", "--format", "json", "-o", str(report)]
        if action == "drc":
            arguments.extend(["--all-track-errors", "--schematic-parity"])
        arguments.append(str(directory / f"{project}.{extension}"))
        result = subprocess.run(arguments, capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(f"{project} {action.upper()} failed.\n{result.stdout}\n{result.stderr}")
        data = json.loads(report.read_text(encoding="utf-8"))
        if action == "erc":
            count = sum(len(sheet["violations"]) for sheet in data["sheets"])
        else:
            count = sum(len(data[key]) for key in ("violations", "unconnected_items", "schematic_parity"))
        if count:
            raise ValueError(f"{project} {action.upper()} reported {count} findings")
        print(f"{project} {action.upper()} passed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kicad-cli", default="kicad-cli", help="KiCad 9 CLI executable or path")
    args = parser.parse_args()
    check_manifest()
    cli = shutil.which(args.kicad_cli)
    if cli is None:
        parser.error("Install KiCad 9 or supply --kicad-cli with its executable path.")
    version = subprocess.check_output([cli, "version"], text=True).strip()
    if not version.startswith("9."):
        parser.error(f"This release uses KiCad 9. Detected {version}.")
    print(f"Using KiCad {version}.")
    with tempfile.TemporaryDirectory(prefix="dfp10-revg-") as temp:
        for name in PROJECTS:
            copy = Path(temp) / name
            shutil.copytree(ROOT / name, copy, ignore=shutil.ignore_patterns("drawings", "fabrication-review", "verification", "*.step"))
            native_check(cli, copy, name)


if __name__ == "__main__":
    main()
