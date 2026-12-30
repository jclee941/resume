"""Offline stdlib unittest suite for tools/scripts/ops/worktree_gc.py."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from collections.abc import Sequence
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import worktree_gc as gc  # noqa: E402


def _git(repo: Path, *args: str) -> str:
    completed = subprocess.run(
        ["git", *args],
        cwd=repo,
        capture_output=True,
        text=True,
        check=True,
    )
    return completed.stdout.strip()


def _init_repo_with_origin(tmp_path: Path) -> tuple[Path, Path]:
    origin = tmp_path / "origin.git"
    subprocess.run(["git", "init", "--bare", "-b", "master", str(origin)], check=True)

    main_repo = tmp_path / "main-repo"
    subprocess.run(["git", "clone", str(origin), str(main_repo)], check=True, capture_output=True)
    _git(main_repo, "config", "user.email", "test@example.com")
    _git(main_repo, "config", "user.name", "Test Bot")

    (main_repo / ".gitignore").write_text("node_modules/\n.venv/\n", encoding="utf-8")
    (main_repo / "README.md").write_text("base\n", encoding="utf-8")
    _git(main_repo, "add", ".gitignore", "README.md")
    _git(main_repo, "commit", "-m", "initial commit")
    _git(main_repo, "push", "-u", "origin", "master")
    return main_repo, origin


def _add_worktree(
    main_repo: Path,
    wt_path: Path,
    branch: str,
    *,
    commit_file: tuple[str, str] | None = None,
    with_node_modules: bool = False,
) -> str:
    _git(main_repo, "worktree", "add", "-b", branch, str(wt_path), "origin/master")
    if commit_file is not None:
        rel, body = commit_file
        target = wt_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
        _git(wt_path, "add", rel)
        _git(wt_path, "commit", "-m", f"add {rel}")
    if with_node_modules:
        nm_dir = wt_path / "node_modules" / "pkg"
        nm_dir.mkdir(parents=True, exist_ok=True)
        (nm_dir / "index.js").write_text("module.exports = {};\n", encoding="utf-8")
    return _git(wt_path, "rev-parse", "HEAD")


class _FakeGhRunner:
    def __init__(
        self,
        *,
        open_prs: dict[str, list[dict[str, object]]] | None = None,
        merged_prs: dict[str, list[dict[str, object]]] | None = None,
        fail_all: bool = False,
    ) -> None:
        self.open_prs = open_prs or {}
        self.merged_prs = merged_prs or {}
        self.fail_all = fail_all
        self.calls: list[list[str]] = []

    def __call__(self, argv: Sequence[str], cwd: Path) -> gc.CommandResult:
        cmd = list(argv)
        self.calls.append(cmd)
        branch = cmd[cmd.index("--head") + 1]
        state = cmd[cmd.index("--state") + 1]
        if self.fail_all:
            return gc.CommandResult(returncode=1, stdout="", stderr="gh api rate limit")
        payload = (
            self.open_prs.get(branch, []) if state == "open" else self.merged_prs.get(branch, [])
        )
        return gc.CommandResult(returncode=0, stdout=json.dumps(payload), stderr="")


def _decision_by_path(items: Sequence[gc.WorktreeDecision], path: Path) -> gc.WorktreeDecision:
    resolved = str(path.resolve(strict=False))
    for item in items:
        if item.path == resolved:
            return item
    raise AssertionError(f"worktree {resolved} not found")


class WorktreeGcTests(unittest.TestCase):
    def test_dry_run_preserves_worktrees_and_counts_node_modules(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            main_repo, _ = _init_repo_with_origin(tmp_path)
            wt_merged = tmp_path / "wt-ancestor"
            _add_worktree(main_repo, wt_merged, "agent/ancestor-clean", with_node_modules=True)

            report = gc.run_worktree_gc(
                gc.GcConfig(repo=main_repo, apply=False, min_age_hours=0.0),
                gh_runner=_FakeGhRunner(),
                active_process_cwds=lambda: (),
                cwd=main_repo,
            )

            self.assertEqual(report.mode, "dry_run")
            self.assertEqual(report.eligible_count, 1)
            self.assertEqual(report.removed_count, 0)
            self.assertEqual(report.eligible_node_modules_count, 1)
            self.assertTrue(wt_merged.exists())

    def test_protects_dirty_active_process_and_open_pr_worktrees(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            main_repo, _ = _init_repo_with_origin(tmp_path)
            wt_dirty = tmp_path / "wt-dirty"
            wt_active = tmp_path / "wt-active"
            wt_open = tmp_path / "wt-open"

            _add_worktree(main_repo, wt_dirty, "agent/dirty")
            (wt_dirty / "README.md").write_text("dirty\n", encoding="utf-8")
            _add_worktree(main_repo, wt_active, "agent/active")
            open_sha = _add_worktree(main_repo, wt_open, "agent/open-pr")

            gh = _FakeGhRunner(
                open_prs={
                    "agent/open-pr": [
                        {
                            "number": 1301,
                            "url": "https://github.com/jclee941/resume/pull/1301",
                            "state": "OPEN",
                            "headRefName": "agent/open-pr",
                            "headRefOid": open_sha,
                            "baseRefName": "master",
                        }
                    ]
                }
            )
            report = gc.run_worktree_gc(
                gc.GcConfig(repo=main_repo, apply=True, min_age_hours=0.0),
                gh_runner=gh,
                active_process_cwds=lambda: (wt_active.resolve(),),
                cwd=main_repo,
            )

            self.assertEqual(report.removed_count, 0)
            self.assertEqual(_decision_by_path(report.items, wt_dirty).reason, "dirty_worktree")
            self.assertEqual(_decision_by_path(report.items, wt_active).reason, "active_process")
            self.assertEqual(_decision_by_path(report.items, wt_open).reason, "open_pr")

    def test_reclaim_settled_harness_removes_aged_harness_worktree_only_when_opted_in(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            main_repo, _ = _init_repo_with_origin(tmp_path)
            harness_wt = tmp_path / ".t3" / "worktrees" / "resume" / "t3-settled"
            harness_wt.parent.mkdir(parents=True, exist_ok=True)
            _add_worktree(main_repo, harness_wt, "agent/settled-noop", with_node_modules=True)

            # Default mode skips harness worktrees
            default_report = gc.run_worktree_gc(
                gc.GcConfig(repo=main_repo, apply=True, min_age_hours=0.0),
                gh_runner=_FakeGhRunner(),
                active_process_cwds=lambda: (),
                cwd=main_repo,
            )
            self.assertEqual(default_report.removed_count, 0)
            self.assertEqual(
                _decision_by_path(default_report.items, harness_wt).reason, "harness_worktree"
            )

            # Too recent harness worktree is skipped under --reclaim-settled-harness
            now_ts = time.time()
            recent_report = gc.run_worktree_gc(
                gc.GcConfig(
                    repo=main_repo,
                    apply=True,
                    reclaim_settled_harness=True,
                    harness_min_age_hours=1.0,
                ),
                gh_runner=_FakeGhRunner(),
                active_process_cwds=lambda: (),
                cwd=main_repo,
                now=now_ts,
            )
            self.assertEqual(recent_report.removed_count, 0)
            self.assertEqual(_decision_by_path(recent_report.items, harness_wt).reason, "too_recent")

            # Aged settled harness worktree (>1h) is reclaimed cleanly
            aged_report = gc.run_worktree_gc(
                gc.GcConfig(
                    repo=main_repo,
                    apply=True,
                    reclaim_settled_harness=True,
                    harness_min_age_hours=1.0,
                ),
                gh_runner=_FakeGhRunner(),
                active_process_cwds=lambda: (),
                cwd=main_repo,
                now=now_ts + 7200.0,
            )
            self.assertEqual(aged_report.removed_count, 1)
            self.assertEqual(aged_report.freed_node_modules_count, 1)
            self.assertFalse(harness_wt.exists())
            self.assertIn("agent/settled-noop", aged_report.deleted_branches)
            self.assertTrue(aged_report.pruned)

    def test_squash_merged_pr_and_gh_failure_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            main_repo, _ = _init_repo_with_origin(tmp_path)
            wt_squash = tmp_path / "wt-squash"
            sha = _add_worktree(
                main_repo, wt_squash, "feat/squash-merged", commit_file=("a.txt", "hello\n")
            )

            # gh error fails closed
            fail_report = gc.run_worktree_gc(
                gc.GcConfig(repo=main_repo, apply=True, min_age_hours=0.0),
                gh_runner=_FakeGhRunner(fail_all=True),
                active_process_cwds=lambda: (),
                cwd=main_repo,
            )
            self.assertEqual(fail_report.removed_count, 0)
            self.assertEqual(_decision_by_path(fail_report.items, wt_squash).reason, "gh_check_failed")

            # Verified squash-merged PR is removed with its local branch
            ok_report = gc.run_worktree_gc(
                gc.GcConfig(repo=main_repo, apply=True, min_age_hours=0.0, merged_pr_only=True),
                gh_runner=_FakeGhRunner(
                    merged_prs={
                        "feat/squash-merged": [
                            {
                                "number": 1300,
                                "url": "https://github.com/jclee941/resume/pull/1300",
                                "state": "MERGED",
                                "headRefName": "feat/squash-merged",
                                "headRefOid": sha,
                                "baseRefName": "master",
                                "commits": [{"oid": sha}],
                            }
                        ]
                    }
                ),
                active_process_cwds=lambda: (),
                cwd=main_repo,
            )
            self.assertEqual(ok_report.removed_count, 1)
            self.assertFalse(wt_squash.exists())
            self.assertEqual(_decision_by_path(ok_report.items, wt_squash).pr_number, 1300)

    def test_conflicting_flags_rejected(self) -> None:
        with self.assertRaises(gc.WorktreeGcError):
            gc.run_worktree_gc(
                gc.GcConfig(
                    repo=Path("."),
                    merged_pr_only=True,
                    reclaim_settled_harness=True,
                )
            )


if __name__ == "__main__":
    unittest.main()
