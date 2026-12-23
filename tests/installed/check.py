"""Build from source and test actual distributions offline, outside the checkout."""

import argparse
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import venv
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
ENV = {
    k: v
    for k, v in os.environ.items()
    if k not in ("PYTHONPATH", "PYTHONHOME", "NODE_PATH", "NODE_OPTIONS", "VIRTUAL_ENV")
}


def run(cwd, *args):
    return subprocess.check_output(args, cwd=cwd, env=ENV, text=True).strip()


def npm_files(path):
    with tarfile.open(path) as package:
        data = {
            f.name.removeprefix("package/"): package.extractfile(f).read()
            for f in package
            if f.isfile()
        }
    assert json.loads(data["package.json"])["version"] == VERSION
    assert data["LICENSE"] == (ROOT / "LICENSE").read_bytes()
    return data


def check_files(wheel, cu, vision):
    # Each package must be self-contained, including lazy require() calls.
    js = npm_files(cu)
    standalone = npm_files(vision)
    for package in [js, standalone]:
        for name, data in package.items():
            assert not set(name.split("/")) & {"test", "node_modules", ".env", "test-results"}
            if name.endswith(".cjs"):
                for ref in re.findall(rb"""require\(\s*['"](\..*?)['"]""", data):
                    target = posixpath.normpath(
                        posixpath.join(posixpath.dirname(name), ref.decode())
                    )
                    assert target in package, (name, target)
    for name in (
        "QUICKSTART.md",
        "node/motor.cjs",
        "examples/draft.cjs",
        "examples/motor.cjs",
        "examples/observe-playwright.cjs",
        "docs/motor.md",
        "docs/window-observer.md",
        "docs/agent-link.md",
    ):
        assert js[name] == (ROOT / name).read_bytes()
    runtime = {n: b for n, b in js.items() if n.startswith(("vision/", "tools/"))}
    assert {n: b for n, b in runtime.items() if n.startswith("vision/")} == {
        "vision/" + n: b for n, b in standalone.items() if n.endswith((".cjs", ".yml"))
    }
    with zipfile.ZipFile(wheel) as package:
        for entry in ("motor", "motor_store", "motor_cli", "motor_vision", "motor_window"):
            filename = "reflexloop/" + entry + ".py"
            assert package.read(filename) == (ROOT / "python" / filename).read_bytes()
        assert any(f.endswith(".dist-info/licenses/LICENSE") for f in package.namelist())
        packed = {
            n.removeprefix("reflexloop/")
            .replace("_internal/cue/", "tools/cue-choice/")
            .replace("_internal/replay/", "tools/replay/"): package.read(n)
            for n in package.namelist()
            if n.endswith((".cjs", ".yml", ".swift"))
        }
        assert (
            packed.pop("WindowObserver.swift")
            == (ROOT / "python/reflexloop/WindowObserver.swift").read_bytes()
        )
        assert packed == runtime, sorted(set(packed) ^ set(runtime))
        for name, data in packed.items():
            assert data == (ROOT / name).read_bytes(), name


def check(client, dist):
    wheel = dist / f"reflexloop_cu-{VERSION}-py3-none-any.whl"
    cu = dist / f"reflexloop-cu-{VERSION}.tgz"
    vision = dist / f"reflexloop-vision-{VERSION}.tgz"
    check_files(wheel, cu, vision)
    venv.create(client / "env", with_pip=True)
    bindir = client / "env" / ("Scripts" if os.name == "nt" else "bin")
    py, cli = bindir / "python", bindir / "reflexloop"
    run(client, py, "-Im", "pip", "install", "--no-index", wheel)
    run(client, py, "-Im", "pip", "check")
    assert run(client, cli, "--version") == VERSION
    doctor = json.loads(run(client, py, "-Im", "reflexloop", "doctor"))
    assert doctor["missing_files"] == [] and not doctor["playwright"] and not doctor["pillow"]
    demo = json.loads(run(client, cli, "demo", "--json"))
    assert demo["modelCalls"] == 0
    assert [r["teacher"] for r in demo["records"]] == [4, 4, 4, 2, 0]
    assert [r["local"] for r in demo["records"]] == [0, 0, 0, 2, 4]
    run(client, py, "-I", HERE / "consumer.py", VERSION)
    shutil.copyfile(ROOT / "python/reflexloop/example.py", client / "example.py")
    run(client, py, "-I", "example.py")
    (client / "package.json").write_text('{"private":true}')
    run(
        client,
        "npm",
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        cu,
        vision,
    )
    shutil.copyfile(HERE / "consumer.cjs", client / "consumer.cjs")
    run(client, "node", "consumer.cjs")
    print(
        f"Passed {VERSION} / wheel, both Node archives, shared files, CLI, local demo, both IPC workers"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, help="check existing archives instead of building")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ReflexLoop install ") as temp:
        base = Path(temp)
        dist = args.dist.resolve() if args.dist else base / "dist"
        if not args.dist:
            # The default build builds the wheel from the sdist.
            run(ROOT, sys.executable, "-m", "build", "--no-isolation", "--outdir", dist)
            for folder in [ROOT, ROOT / "vision"]:
                run(
                    folder,
                    "npm",
                    "pack",
                    "--offline",
                    "--silent",
                    "--ignore-scripts",
                    "--pack-destination",
                    dist,
                )
        client = base / "new project"
        client.mkdir()
        check(client, dist)


if __name__ == "__main__":
    main()
