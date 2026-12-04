"""
Side-by-side Hermes installs, used by the updater (scripts/updater.py).

Each version of Hermes lives in a folder of its own under %LOCALAPPDATA%\\hermes\\versions, and
`hermes-agent` (the path everything else uses) is a directory junction to the one in use. An update:

  1. builds the next version in a new folder while Celeste keeps running on the current one
     (local git clone, the release's code, your own kept changes replayed, its own Python
     environment and web/terminal apps, built by Hermes' own builder),
  2. tests it there without touching the running install,
  3. switches the junction (seconds; Celeste is down for well under a minute),
  4. checks Celeste answers on it, and points the junction straight back if she doesn't.

The previous version's folder stays, so going back is one more junction switch.

The very first switch turns today's `hermes-agent` folder into versions/<...>-original. Windows only
lets a folder be renamed while nothing has a file open in it, so that one switch runs with
Agentic OS closed.

Your own changes to Hermes live on git branches named in KEEP_BRANCHES (default: every branch
called local/*). Their commits are replayed with cherry-pick on top of each new version.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import time
from pathlib import Path

try:
    import tomllib
except ImportError:  # pragma: no cover
    tomllib = None  # type: ignore

READY = ".agentic-os-ready"          # written last: a folder without it is an unfinished build
BUILT = ".agentic-os-built"          # built but not yet prepared and tested
PREPARED = ".agentic-os-prepared"    # components set up and a real model call answered from this folder
SETUP_FAILED = re.compile(r"completion failed[^\n]*|running with the previous dependencies[^\n]*|"
                          r"No module named '?(anthropic|openai)'?", re.I)
EXTRAS_WANTED = ["all", "voice", "tts-premium", "edge-tts"]
CARRY = [".hermes", ".hermes-runtime", ".hermes-bootstrap-complete"]  # untracked bits every install needs
MIN_FREE_GB = 8
NO_WINDOW = 0x08000000


class BuildFailed(Exception):
    pass


def hermes_root() -> Path:
    return Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))) / "hermes"


class Versions:
    """Paths and the record of which version folders exist and which one is in use."""

    def __init__(self, root: Path | None = None, state_file: Path | None = None) -> None:
        self.root = root or hermes_root()
        self.live = self.root / "hermes-agent"
        self.dir = self.root / "versions"
        self.state_file = state_file or (Path.home() / ".hermes" / "agentic-os" / "hermes-versions.json")

    # -- record
    def state(self) -> dict:
        try:
            return json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def save(self, **kv) -> dict:
        s = self.state()
        s.update(kv)
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, indent=1), encoding="utf-8")
        tmp.replace(self.state_file)
        return s

    # -- the junction
    def is_junction(self) -> bool:
        try:
            return self.live.is_junction()  # Python 3.12+
        except AttributeError:  # pragma: no cover
            return bool(os.lstat(self.live).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        except OSError:
            return False

    def current(self) -> Path:
        """The folder Celeste runs from (the junction's target, or the plain folder before the first switch)."""
        return Path(os.path.realpath(self.live)) if self.is_junction() else self.live

    def point_to(self, target: Path) -> None:
        """Repoint `hermes-agent` at target. Removing a junction never touches the folder it points to."""
        if not target.is_dir():
            raise BuildFailed(f"{target} is missing")
        tmp = self.root / "hermes-agent.switching"
        if tmp.exists() or tmp.is_junction():
            os.rmdir(tmp)
        make_junction(target, tmp)
        if self.live.exists() or self.is_junction():
            if not self.is_junction():
                os.rmdir(tmp)
                raise BuildFailed("hermes-agent is a real folder; it has to be moved aside first")
            os.rmdir(self.live)  # the link only
        os.rename(tmp, self.live)

    def version_dirs(self) -> list[Path]:
        if not self.dir.is_dir():
            return []
        return sorted((p for p in self.dir.iterdir() if p.is_dir() and not p.is_junction()), key=lambda p: p.name)

    def ready(self, p: Path) -> dict | None:
        try:
            return json.loads((p / READY).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def built(self, p: Path) -> dict | None:
        try:
            return json.loads((p / BUILT).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    # -- each version's dependency environment (Hermes keeps it in installs/<key of the folder>)
    def install_state(self, tree: Path) -> Path:
        return self.root / "installs" / hashlib.sha256(str(Path(tree).resolve()).encode("utf-8")).hexdigest()[:16]

    def env_outside(self, tree: Path) -> Path:
        """Keep `tree`'s dependency environment outside the hermes folder, linked back by a junction.
        On this machine, installing some packages (DLLs in a wheel's .data folder) inside the hermes
        folder fails with "used by another process" every time, antivirus exclusions or not, while the
        same install through a junction to a folder outside it works. Only for a folder nothing runs
        from yet. Returns the outside folder."""
        inside = self.install_state(tree)
        outside = self.root.parent / "hermes-envs" / inside.name
        if inside.is_junction():
            return Path(os.path.realpath(inside))
        outside.parent.mkdir(parents=True, exist_ok=True)
        if inside.exists():
            if outside.exists():
                remove_tree(outside)
            shutil.move(str(inside), str(outside))
        else:
            outside.mkdir(exist_ok=True)
        inside.parent.mkdir(parents=True, exist_ok=True)
        # Point the junction at the folder's real place on disk. Run from inside a packaged
        # (MSIX) app such as the Claude desktop app, a new folder under AppData\Local lands in
        # that app's private copy (Packages\<app>\LocalCache\Local); programs started any other
        # way, like the gateway, can't see it there by its AppData\Local name, only by its real one.
        outside = Path(os.path.realpath(outside))
        make_junction(outside, inside)
        return outside

    def live_extras(self) -> list[str]:
        """The dependency extras the running version was installed with (its facts.json), so a new
        version gets the same model providers and tools."""
        # A folder whose own setup never finished runs on an older folder's environment, so take
        # every extra any install on this machine recorded: a new version never has less than before.
        found: set[str] = set()
        for f in (self.root / "installs").glob("*/facts.json"):
            try:
                found |= set(json.loads(f.read_text(encoding="utf-8"))["packages"]["venv"].get("extras") or [])
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                continue
        return sorted(found)

    def prune(self, keep: int = 2, log=print) -> None:
        """Delete old version folders, keeping the one in use, the previous one, and the newest `keep`."""
        s = self.state()
        cur = self.current().resolve()
        protect = {cur, *(Path(s[k]).resolve() for k in ("current", "previous") if s.get(k))}
        ready = [p for p in self.version_dirs() if self.ready(p) or p.name.endswith("-original")]
        newest = {p.resolve() for p in ready[-keep:]}
        for p in self.version_dirs():
            rp = p.resolve()
            if rp in protect or rp in newest:
                continue
            if not self.ready(p) and time.time() - p.stat().st_mtime < 6 * 3600:
                continue  # an unfinished build that may still be running
            log(f"removing old Hermes version {p.name}")
            state = self.install_state(p)
            remove_tree(p)
            if state.is_junction():  # its dependency environment, kept outside the hermes folder
                outside = Path(os.path.realpath(state))
                os.rmdir(state)
                remove_tree(outside)


def make_junction(target: Path, link: Path) -> None:
    try:
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
        return
    except (ImportError, AttributeError, OSError):
        pass
    r = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True, text=True,
                       creationflags=NO_WINDOW)
    if r.returncode != 0:
        raise BuildFailed(f"couldn't create the junction: {r.stdout or r.stderr}")


def remove_tree(p: Path) -> None:
    """rmtree that copes with read-only files and never follows junctions into other folders."""
    def onexc(fn, path, _exc):
        try:
            os.chmod(path, stat.S_IWRITE)
            fn(path)
        except OSError:
            pass
    for root, dirs, _files in os.walk(p):
        for d in list(dirs):
            full = Path(root) / d
            if full.is_junction() or full.is_symlink():
                os.rmdir(full) if full.is_junction() else full.unlink()
                dirs.remove(d)
    try:
        shutil.rmtree(p, onexc=onexc)
    except TypeError:  # Python < 3.12
        shutil.rmtree(p, onerror=onexc)


def keep_branches(git) -> list[str]:
    """Branches holding your own Hermes changes: every local/* branch (a *-next twin wins over its original)."""
    out = git("for-each-ref", "--format=%(refname:short)", "refs/heads/local/")
    names = [n.strip() for n in out.splitlines() if n.strip()]
    chosen = []
    for n in names:
        if n.endswith("-next"):
            continue
        chosen.append(n + "-next" if n + "-next" in names else n)
    return chosen


def pyproject_extras(tree: Path) -> set[str]:
    if tomllib is None:
        return set(EXTRAS_WANTED)
    try:
        data = tomllib.loads((tree / "pyproject.toml").read_text(encoding="utf-8"))
        return set((data.get("project") or {}).get("optional-dependencies") or {})
    except (OSError, ValueError):
        return set(EXTRAS_WANTED)


class Builder:
    """Builds one new version folder. `ctx` is the updater: run_logged(), phase(), detail(), cancelled()."""

    def __init__(self, ctx, versions: Versions) -> None:
        self.ctx = ctx
        self.v = versions
        self.uv = versions.root / "bin" / "uv.exe"
        self.building: Path | None = None  # the folder being built (removed if the build is cancelled)

    # -- small helpers
    def run(self, args, timeout=900, cwd=None, env=None, ok=(0,)) -> str:
        code, out = self.ctx.run_logged([str(a) for a in args], timeout, cwd=cwd, env=env)
        if code not in ok:
            last = [l.strip() for l in out.splitlines() if l.strip()]
            raise BuildFailed(f"`{' '.join(map(str, args[:3]))}` failed: {last[-1][:200] if last else code}")
        return out

    def git(self, cwd: Path, *args, timeout=900) -> str:
        return self.run(["git", "-c", "core.longpaths=true", *args], timeout, cwd=cwd)

    def git_ok(self, cwd: Path, *args) -> bool:
        code, _ = self.ctx.run_logged(["git", *args], 120, cwd=cwd)
        return code == 0

    # -- what to build
    def plan(self, release_sha: str | None) -> dict:
        """Work out the target: the release (if one is waiting) or the code Celeste runs now, plus kept changes."""
        cur = self.v.current()
        live_git = lambda *a: self.git(cur, *a, timeout=120)  # noqa: E731
        head = live_git("rev-parse", "HEAD").strip()
        branches = keep_branches(live_git)
        missing = []
        for b in branches:
            out = live_git("cherry", "HEAD", b)  # '+' = a commit of yours not in the running code
            if any(l.startswith("+") for l in out.splitlines()):
                missing.append(b)
        heads = {b: live_git("rev-parse", b).strip() for b in branches}
        return {"head": head, "release": release_sha, "branches": branches, "branch_heads": heads,
                "missing": missing, "origin": live_git("config", "--get", "remote.origin.url").strip(),
                "from": str(cur)}

    def free_gb(self) -> float:
        return shutil.disk_usage(str(self.v.root)).free / 2 ** 30

    def reusable(self, plan: dict) -> tuple[Path, bool] | None:
        """A build from the same starting point within the last 3 days (say a test or the switch failed
        and you pressed Update again): (folder, already tested). Used instead of building again."""
        cur = self.v.current().resolve()
        for p in reversed(self.v.version_dirs()):
            ready = self.v.ready(p)
            info = ready or self.v.built(p)
            if (info and p.resolve() != cur and time.time() - info.get("built", 0) < 3 * 86400
                    and info.get("from_head") == plan["head"] and info.get("release") == plan["release"]
                    and info.get("branch_heads") == plan["branch_heads"]):
                return p, bool(ready) and (p / PREPARED).exists()
        return None

    def build(self, plan: dict) -> Path:
        """Returns the finished folder. Nothing outside it changes (the live install is only read)."""
        if self.free_gb() < MIN_FREE_GB:
            raise BuildFailed(f"Only {self.free_gb():.0f} GB free on this drive; the new version needs about "
                              f"{MIN_FREE_GB} GB. Free some space and try again.")
        self.v.dir.mkdir(exist_ok=True)
        src = Path(plan["from"])
        # The folder keeps this name for life: its Python environment records the path.
        dest = self.v.dir / time.strftime("%Y%m%d-%H%M")
        if dest.exists():
            remove_tree(dest)
        self.building = dest

        self.ctx.phase("copy")
        # A local clone hardlinks git's objects: seconds, and no extra disk for history.
        self.run(["git", "clone", "--no-checkout", "--local", str(src), str(dest)], 900, cwd=self.v.root)
        g = lambda *a, timeout=900: self.git(dest, *a, timeout=timeout)  # noqa: E731
        for b in plan["branches"]:
            g("branch", "-f", b, f"origin/{b}")
        g("remote", "set-url", "origin", plan["origin"] or "https://github.com/NousResearch/hermes-agent.git")

        self.ctx.phase("code")
        self.ctx.detail("Downloading the newest code from GitHub")
        g("fetch", "--prune", "--tags", "origin", timeout=1800)
        if plan["release"]:
            target = g("rev-parse", f"{plan['release']}^{{commit}}").strip()
        else:
            # No new release: rebuild the upstream code Celeste runs now (minus anything replayed on top).
            target = g("merge-base", plan["head"], "origin/main").strip()
            if not target:
                target = plan["head"]
        self.ctx.cancelled()
        g("checkout", "--force", "-B", "main", target, timeout=1800)
        replayed = []
        for b in plan["branches"]:
            base = g("merge-base", b, target).strip()
            # `git cherry`: '+' = a commit of yours the new code lacks, '-' = already in it.
            pending = [l[2:].strip() for l in g("cherry", "HEAD", b, base).splitlines() if l.startswith("+")]
            if not pending:
                continue
            self.ctx.detail(f"Putting your own changes back ({b})")
            code, out = self.ctx.run_logged(["git", "-c", "user.name=Agentic OS", "-c", "user.email=agentic-os@local",
                                             "cherry-pick", "--allow-empty", "--keep-redundant-commits", *pending],
                                            300, cwd=dest)
            if code != 0:
                self.ctx.run_logged(["git", "cherry-pick", "--abort"], 60, cwd=dest)
                raise BuildFailed(f"Your own Hermes changes on {b} don't fit the new version, so nothing was "
                                  "changed. They need merging by hand once.")
            replayed.append(b)
            g("branch", "-f", f"{b.removesuffix('-next')}-next", "HEAD")
        new_head = g("rev-parse", "HEAD").strip()

        self.ctx.phase("python")
        for item in CARRY:
            s, d = src / item, dest / item
            if s.is_dir():
                shutil.copytree(s, d, dirs_exist_ok=True, symlinks=True)
            elif s.is_file():
                shutil.copy2(s, d)
        pyver = "3.11"
        try:
            lock = json.loads((dest / "pm" / "lock.json").read_text(encoding="utf-8"))
            pyver = ".".join(lock["packages"]["python"]["version"].split("+")[0].split(".")[:2])
        except (OSError, ValueError, KeyError):
            pass
        self.ctx.detail(f"Getting Python {pyver}")
        self.run([self.uv, "python", "install", pyver], 900, cwd=dest)
        pyx = self.run([self.uv, "python", "find", "--managed-python", pyver], 120, cwd=dest).strip().splitlines()[-1]
        extras = [e for e in EXTRAS_WANTED if e in pyproject_extras(dest)]
        args = [self.uv, "sync", "--frozen", "--python", pyx, "--no-dev"] + sum((["--extra", e] for e in extras), [])
        env = {"UV_PROJECT_ENVIRONMENT": str(dest / "venv"), "UV_LINK_MODE": "copy", "VIRTUAL_ENV": ""}
        for attempt in range(4):  # antivirus sometimes holds a just-written file for a moment (os error 32)
            self.ctx.detail("Installing Python packages" + (f" (try {attempt + 1})" if attempt else ""))
            code, _ = self.ctx.run_logged([str(a) for a in args], 2400, cwd=dest, env=env)
            if code == 0:
                break
            self.ctx.cancelled()
            time.sleep(5)
        else:
            raise BuildFailed("Installing the new version's Python packages failed (see hermes-update.log).")

        self.ctx.phase("build")
        py = dest / "venv" / "Scripts" / "python.exe"
        test_home = self.v.root / "staging" / "test-home"
        test_home.mkdir(parents=True, exist_ok=True)
        script = ("import sys; from pathlib import Path; root = Path(sys.argv[1]); sys.path.insert(0, str(root)); "
                  "from hermes_cli.source_build import build_update_products as b; b(root, desktop=False); "
                  "print('BUILD OK')")
        for attempt in range(3):
            code, out = self.ctx.run_logged([str(py), "-c", script, str(dest)], 2400, cwd=dest,
                                            env={"HERMES_HOME": str(test_home)})
            if code == 0 and "BUILD OK" in out:
                break
            self.ctx.cancelled()
            time.sleep(10)
        else:
            raise BuildFailed("Building the new version's web and terminal apps failed (see hermes-update.log).")
        # The install stamp tells Hermes which version this is. It needs the release's base version
        # (from the release tag, or the running install's stamp). Without one Hermes reads Git instead,
        # so a stamp that can't be written isn't a reason to throw the build away.
        base = (plan.get("release_version") or "").lstrip("v")
        if not base:
            try:
                base = json.loads((src / "install-stamp.json").read_text(encoding="utf-8")).get("baseVersion") or ""
            except (OSError, ValueError):
                base = ""
        stamp = [py, "scripts/write_install_stamp.py", "-o", "install-stamp.json", "--update-mechanism", "self",
                 "--source", "git", "--branch", "main", "--commit", new_head]
        code, _ = self.ctx.run_logged([str(a) for a in stamp + (["--base-version", base] if base else [])], 120,
                                      cwd=dest)
        if code != 0:
            (dest / "install-stamp.json").unlink(missing_ok=True)

        info = {"built": time.time(), "head": new_head, "upstream": target, "release": plan["release"],
                "replayed": replayed, "python": pyver, "from_head": plan["head"],
                "branch_heads": plan["branch_heads"]}
        # Built: a test failure from here on keeps the folder, so trying again skips the long part.
        (dest / BUILT).write_text(json.dumps(info, indent=1), encoding="utf-8")
        return self.finish(dest, info)

    def finish(self, dest: Path, info: dict) -> Path:
        """Prepare and test a built folder, then mark it ready to switch to."""
        test_home = self.v.root / "staging" / "test-home"
        py = dest / "venv" / "Scripts" / "python.exe"
        # This Hermes keeps each install's dependency environment in its data folder and sets it up the
        # first time a new folder runs (minutes). Do that now, against the real data folder, so the
        # switch itself is quick. It only adds an environment for the new folder; the running one is
        # left alone.
        self.ctx.phase("prepare")
        problem = self.prepare(dest)
        if problem:
            raise BuildFailed(f"The new version couldn't set up its components ({problem}). Nothing was changed.")
        self.ctx.phase("test")
        problems = self.smoke_test(dest)
        if problems:
            raise BuildFailed("The new version failed its tests before going live: " + ", ".join(problems) +
                              ". Nothing was changed.")
        info = dict(info, version=self.version_of(dest, test_home), tested=time.time())
        (dest / READY).write_text(json.dumps(info, indent=1), encoding="utf-8")
        return dest

    def prepare(self, tree: Path) -> str | None:
        """Make `tree` ready to run Celeste for real, before anything points at it: its dependency
        environment set up (with retries: antivirus can hold a just-written file for a while), the
        model provider's package importable, and one real, tiny model call answered. Returns the
        problem, or None. Writes PREPARED so a later Go back to this folder skips it."""
        hermes = tree / "venv" / "Scripts" / "hermes.exe"
        py = tree / "venv" / "Scripts" / "python.exe"
        importer = ("import importlib, cli, run_agent, gateway.run, hermes_cli.main\n"
                    "for m in ('anthropic', 'openai'):\n"
                    "    importlib.import_module(m)\n"
                    "print('IMPORTS OK')")
        def last_line(out: str, code: int) -> str:
            lines = [l.strip() for l in out.splitlines() if l.strip()]
            return lines[-1][:200] if lines else f"exit {code}"

        if tree.resolve() != self.v.current().resolve():
            self.v.env_outside(tree)
        # The same extras the running version has (model providers, voice, tools), plus the provider
        # package Celeste's model needs.
        extras = sorted(set(self.v.live_extras()) | ({"anthropic"} & pyproject_extras(tree)))
        install = [str(hermes), "pm", "install"] + [a for e in extras for a in ("--extra", e)]
        problem = "setup didn't run"
        for attempt in range(4):
            self.ctx.detail("Setting up components" + (f" (try {attempt + 1} of 4)" if attempt else ""))
            # hermes.exe runs from its own per-folder dependency environment, set up by `pm install`;
            # a failed setup only shows as "running with the previous dependencies", so look for that.
            code, out = self.ctx.run_logged(install, 2400, cwd=tree)
            code2, out2 = self.ctx.run_logged([str(hermes), "--version"], 900, cwd=tree)
            setup_failed = SETUP_FAILED.search(out + out2)
            if code == 0 and code2 == 0 and not setup_failed:
                code, out = self.ctx.run_logged([str(py), "-c", importer], 900, cwd=tree)
                if code == 0 and "IMPORTS OK" in out:
                    problem = None
                    break
                problem = last_line(out, code)
            else:
                problem = (setup_failed.group(0) if setup_failed else last_line(out + out2, code or code2))
            if "os error 32" in (out + out2).lower() or "being used by another process" in (out + out2).lower():
                problem += " (a file was held open, usually by antivirus scanning it)"
            self.ctx.cancelled()
            time.sleep(20 * (attempt + 1))
        if problem:
            return problem
        self.ctx.detail("Asking the model one tiny question on this version")
        profile = getattr(self.ctx, "profile", "default") or "default"
        args = [str(hermes)] + ([] if profile == "default" else ["-p", profile]) + \
            ["chat", "-q", "Reply with just the word: pong", "--oneshot", "-Q"]
        for attempt in range(2):
            code, out = self.ctx.run_logged(args, 600, cwd=tree)
            answered = any(re.sub(r"[^a-z]", "", l.lower()) == "pong" for l in out.splitlines())
            if code == 0 and answered and not SETUP_FAILED.search(out):
                (tree / PREPARED).write_text(json.dumps({"at": time.time()}), encoding="utf-8")
                return None
            time.sleep(10)
        return "the model didn't answer on it: " + last_line(out, code)

    def smoke_test(self, tree: Path) -> list[str]:
        py = tree / "venv" / "Scripts" / "python.exe"
        checks = {
            "hermes --version": [tree / "venv" / "Scripts" / "hermes.exe", "--version"],
            "core imports": [py, "-c", "import cli, run_agent, gateway.run, hermes_cli.main; print('ok')"],
            "web app": [py, "-c", "import pathlib,sys; sys.exit(0 if pathlib.Path('hermes_cli/web_dist/index.html')"
                                  ".exists() else 1)"],
        }
        fails = []
        for name, cmd in checks.items():
            code, _ = self.ctx.run_logged([str(c) for c in cmd], 600, cwd=tree)
            if code != 0:
                fails.append(name)
        return fails

    def version_of(self, tree: Path, test_home: Path) -> str:
        _, out = self.ctx.run_logged([str(tree / "venv" / "Scripts" / "hermes.exe"), "--version"], 120, cwd=tree,
                                     env={"HERMES_HOME": str(test_home)})
        m = re.search(r"\bv?(\d+\.\d+\.\d+(?:\+[\w.]+)?)", out)
        return f"v{m.group(1)}" if m else "unknown"
