#!/usr/bin/env python3
"""Safe garbage collector for merged and settled-harness Git worktrees.

Standard library only (ported from jclee941/youtube scripts/worktree_gc.py).
Defaults to ``--dry-run`` (strictly read-only); pass ``--apply`` to remove
eligible worktrees, delete their local branches, and run ``git worktree prune``.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path

SCHEMA_VERSION = "worktree_gc_v1"
DEFAULT_BASE_REF = "origin/master"
DEFAULT_MIN_AGE_HOURS = 24.0
DEFAULT_HARNESS_MIN_AGE_HOURS = 1.0
DEFAULT_PROTECTED_BRANCHES: frozenset[str] = frozenset({"master", "main"})
_UNBORN_HEAD = "0" * 40
_DEFAULT_CMD_TIMEOUT_SECONDS = 30.0
_HARNESS_PATH_SEQUENCES: tuple[tuple[str, ...], ...] = (
    (".t3", "worktrees"),
    ("antigravity-acp", "worktrees"),
    (".gemini", "antigravity", "worktrees"),
)


@dataclass(frozen=True)
class CommandResult:
    """Result of invoking an external CLI command."""

    returncode: int
    stdout: str
    stderr: str


CommandRunner = Callable[[Sequence[str], Path], CommandResult]
ActiveProcessCwdDetector = Callable[[], Sequence[Path]]


def _read_proc_cwd_target(cwd_link: Path) -> str | None:
    """Read a ``/proc/<pid>/cwd`` symlink target, filtering unreadable or unlinked CWDs."""
    try:
        target = os.readlink(cwd_link)
    except OSError:
        return None
    if not target or not os.path.isabs(target):
        return None
    if target.endswith(" (deleted)"):
        try:
            if cwd_link.stat().st_nlink == 0:
                return None
        except OSError:
            return None
    return target


def _resolve_proc_cwd(target: str) -> Path | None:
    """Resolve an existing absolute process CWD target safely (guards ELOOP/vanished paths)."""
    try:
        return Path(target).resolve(strict=True)
    except (OSError, RuntimeError):
        return None


def default_active_process_cwds(proc_root: Path = Path("/proc")) -> tuple[Path, ...]:
    """Return deduplicated resolved CWDs of other live processes from ``/proc``."""
    if not proc_root.is_dir():
        return ()
    try:
        entries = list(proc_root.iterdir())
    except OSError:
        return ()
    self_pid = str(os.getpid())
    seen_targets: set[str] = set()
    cwds: list[Path] = []
    for entry in entries:
        name = entry.name
        if not name.isdigit() or name == self_pid:
            continue
        target = _read_proc_cwd_target(entry / "cwd")
        if target is None or target in seen_targets:
            continue
        seen_targets.add(target)
        resolved = _resolve_proc_cwd(target)
        if resolved is not None:
            cwds.append(resolved)
    return tuple(cwds)


def _find_active_process_cwd(wt_path: Path, active_cwds: Sequence[Path]) -> Path | None:
    """Return the first live process CWD equal to or nested inside ``wt_path``."""
    for proc_cwd in active_cwds:
        if _is_same_or_inside(proc_cwd, wt_path):
            return proc_cwd
    return None


@dataclass(frozen=True)
class WorktreeRecord:
    """Parsed entry from ``git worktree list --porcelain``."""

    path: Path
    head: str | None
    branch: str | None
    is_detached: bool
    is_bare: bool
    is_locked: bool
    locked_reason: str | None
    is_prunable: bool
    prunable_reason: str | None
    is_main: bool


@dataclass(frozen=True)
class GhPrInfo:
    """Minimal pull request metadata returned by ``gh pr list``."""

    number: int
    url: str
    state: str
    head_ref_name: str | None
    head_ref_oid: str | None
    base_ref_name: str | None
    merged_at: str | None
    commit_oids: tuple[str, ...] = ()


@dataclass(frozen=True)
class WorktreeDecision:
    """Evaluation and optional execution outcome for a single worktree."""

    path: str
    branch: str | None
    head: str | None
    is_main: bool
    is_detached: bool
    has_node_modules: bool
    has_venv: bool
    age_hours: float | None
    action: str
    reason: str
    merge_method: str | None = None
    pr_number: int | None = None
    pr_url: str | None = None
    branch_deleted: bool = False
    detail: str | None = None


@dataclass(frozen=True)
class GcConfig:
    """Runtime configuration for worktree garbage collection."""

    repo: Path
    base_ref: str = DEFAULT_BASE_REF
    apply: bool = False
    check_gh: bool = True
    gh_repo: str | None = None
    min_age_hours: float = DEFAULT_MIN_AGE_HOURS
    include_empty_diff: bool = False
    include_harness_dirs: bool = False
    reclaim_settled_harness: bool = False
    harness_min_age_hours: float = DEFAULT_HARNESS_MIN_AGE_HOURS
    include_detached: bool = True
    merged_pr_only: bool = False
    protected_branches: frozenset[str] = DEFAULT_PROTECTED_BRANCHES
    fetch: bool = False


@dataclass(frozen=True)
class GcReport:
    """Structured summary produced by ``run_worktree_gc``."""

    schema_version: str
    mode: str
    repo_root: str
    base_ref: str
    check_gh: bool
    min_age_hours: float
    include_empty_diff: bool
    include_harness_dirs: bool
    merged_pr_only: bool
    total_worktrees: int
    eligible_count: int
    removed_count: int
    skipped_count: int
    error_count: int
    gh_error_count: int
    prunable_count: int
    pruned: bool
    eligible_node_modules_count: int
    freed_node_modules_count: int
    eligible_venv_count: int
    freed_venv_count: int
    reclaimed_paths: tuple[str, ...]
    deleted_branches: tuple[str, ...]
    items: tuple[WorktreeDecision, ...]
    errors: tuple[str, ...]
    reclaim_settled_harness: bool = False
    harness_min_age_hours: float = DEFAULT_HARNESS_MIN_AGE_HOURS

    def to_dict(self) -> dict[str, object]:
        """Serialize report into JSON-compatible primitives."""
        payload = asdict(self)
        payload["reclaimed_paths"] = list(self.reclaimed_paths)
        payload["deleted_branches"] = list(self.deleted_branches)
        payload["items"] = [asdict(item) for item in self.items]
        payload["errors"] = list(self.errors)
        return payload


class WorktreeGcError(RuntimeError):
    """Fatal configuration or repository discovery error."""


def default_command_runner(argv: Sequence[str], cwd: Path) -> CommandResult:
    """Execute a subprocess command without raising on non-zero exit codes."""
    try:
        completed = subprocess.run(
            list(argv),
            cwd=cwd,
            capture_output=True,
            text=True,
            check=False,
            timeout=_DEFAULT_CMD_TIMEOUT_SECONDS,
        )
    except OSError as exc:
        return CommandResult(returncode=127, stdout="", stderr=str(exc))
    except subprocess.TimeoutExpired as exc:
        return CommandResult(
            returncode=124,
            stdout="",
            stderr=f"command timed out after {exc.timeout}s: {' '.join(argv)}",
        )
    return CommandResult(
        returncode=completed.returncode,
        stdout=completed.stdout,
        stderr=completed.stderr,
    )


def parse_worktree_porcelain(
    stdout: str,
    *,
    main_worktree_path: Path | None = None,
) -> tuple[WorktreeRecord, ...]:
    """Parse ``git worktree list --porcelain`` output into typed records."""
    records: list[WorktreeRecord] = []
    block_lines: list[str] = []

    def _flush() -> None:
        if not block_lines:
            return
        raw_path: str | None = None
        head: str | None = None
        branch: str | None = None
        is_detached = False
        is_bare = False
        is_locked = False
        locked_reason: str | None = None
        is_prunable = False
        prunable_reason: str | None = None

        for line in block_lines:
            if line.startswith("worktree "):
                raw_path = line.removeprefix("worktree ")
            elif line.startswith("HEAD "):
                head = line.removeprefix("HEAD ").strip() or None
            elif line.startswith("branch "):
                ref = line.removeprefix("branch ").strip()
                branch = ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else ref
            elif line == "detached":
                is_detached = True
            elif line == "bare":
                is_bare = True
            elif line == "locked":
                is_locked = True
            elif line.startswith("locked "):
                is_locked = True
                locked_reason = line.removeprefix("locked ").strip() or None
            elif line == "prunable":
                is_prunable = True
            elif line.startswith("prunable "):
                is_prunable = True
                prunable_reason = line.removeprefix("prunable ").strip() or None

        if raw_path is not None:
            wt_path = Path(raw_path).resolve(strict=False)
            is_first = len(records) == 0
            matches_main = main_worktree_path is not None and wt_path == main_worktree_path
            records.append(
                WorktreeRecord(
                    path=wt_path,
                    head=head,
                    branch=branch,
                    is_detached=is_detached,
                    is_bare=is_bare,
                    is_locked=is_locked,
                    locked_reason=locked_reason,
                    is_prunable=is_prunable,
                    prunable_reason=prunable_reason,
                    is_main=is_first or matches_main,
                )
            )
        block_lines.clear()

    for raw_line in stdout.splitlines():
        if raw_line.strip() == "":
            _flush()
        else:
            block_lines.append(raw_line)
    _flush()
    return tuple(records)


def _is_harness_worktree(path: Path) -> bool:
    """Return True when ``path`` lives under an agent harness worktree directory."""
    parts = path.parts
    for seq in _HARNESS_PATH_SEQUENCES:
        seq_len = len(seq)
        for idx in range(len(parts) - seq_len + 1):
            if parts[idx : idx + seq_len] == seq:
                return True
    for idx in range(len(parts) - 2):
        if parts[idx] == ".t3-users" and parts[idx + 2] == "worktrees":
            return True
    return False


def _is_same_or_inside(candidate_child: Path, candidate_parent: Path) -> bool:
    """Return True when ``candidate_child`` is equal to or nested inside ``candidate_parent``."""
    return candidate_child == candidate_parent or candidate_child.is_relative_to(candidate_parent)


def _resolve_worktree_gitdir(wt_path: Path) -> Path | None:
    """Read the linked worktree ``.git`` pointer file without invoking git."""
    dot_git = wt_path / ".git"
    if not dot_git.is_file():
        return None
    try:
        content = dot_git.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        return None
    if not content.startswith("gitdir:"):
        return None
    raw_target = content.removeprefix("gitdir:").strip()
    if not raw_target:
        return None
    target = Path(raw_target)
    if not target.is_absolute():
        target = wt_path / target
    return target.resolve(strict=False)


def _worktree_age_hours(wt_path: Path, now_ts: float) -> float | None:
    """Compute hours elapsed since the most recent worktree activity."""
    candidates: list[Path] = [wt_path, wt_path / ".git"]
    gitdir = _resolve_worktree_gitdir(wt_path)
    if gitdir is not None:
        candidates.extend([gitdir / "HEAD", gitdir / "index", gitdir / "logs" / "HEAD"])

    newest_mtime: float | None = None
    for candidate in candidates:
        try:
            stat_result = candidate.stat()
        except OSError:
            continue
        if newest_mtime is None or stat_result.st_mtime > newest_mtime:
            newest_mtime = stat_result.st_mtime

    if newest_mtime is None:
        return None
    return round(max(0.0, (now_ts - newest_mtime) / 3600.0), 3)


def _short_base_branch_name(base_ref: str) -> str:
    """Extract the target branch name from a Git ref such as ``origin/master``."""
    ref = base_ref.strip()
    if ref.startswith("refs/heads/"):
        return ref.removeprefix("refs/heads/")
    if ref.startswith("refs/remotes/"):
        remote_and_branch = ref.removeprefix("refs/remotes/")
        return remote_and_branch.split("/", 1)[1] if "/" in remote_and_branch else remote_and_branch
    return ref.split("/", 1)[1] if "/" in ref else ref


def _effective_protected_branches(
    base_ref: str,
    configured: frozenset[str],
) -> frozenset[str]:
    """Combine default protected branches with the short name of ``base_ref``."""
    short_base = _short_base_branch_name(base_ref)
    protected = set(DEFAULT_PROTECTED_BRANCHES) | set(configured)
    if short_base:
        protected.add(short_base)
    return frozenset(protected)


def _discover_main_worktree(repo: Path, git_runner: CommandRunner) -> Path | None:
    """Resolve the main non-bare worktree directory via ``git rev-parse --git-common-dir``."""
    res = git_runner(["git", "rev-parse", "--git-common-dir"], repo)
    if res.returncode != 0 or not res.stdout.strip():
        return None
    common = Path(res.stdout.strip())
    if not common.is_absolute():
        common = (repo / common).resolve(strict=False)
    else:
        common = common.resolve(strict=False)
    if common.name == ".git":
        return common.parent
    return None


def _is_ancestor(
    repo: Path,
    ancestor_ref: str,
    descendant_ref: str,
    git_runner: CommandRunner,
) -> tuple[bool | None, str | None]:
    """Check ``git merge-base --is-ancestor``; returns ``(None, err)`` on git error."""
    res = git_runner(
        ["git", "merge-base", "--is-ancestor", ancestor_ref, descendant_ref],
        repo,
    )
    if res.returncode == 0:
        return True, None
    if res.returncode == 1:
        return False, None
    detail = res.stderr.strip() or f"git merge-base exited with {res.returncode}"
    return None, detail


def _query_branch_prs(
    repo: Path,
    branch: str,
    *,
    state: str,
    gh_repo: str | None,
    gh_runner: CommandRunner,
) -> tuple[tuple[GhPrInfo, ...] | None, str | None]:
    """Query GitHub PRs for a single head branch (never truncated by a global PR limit)."""
    json_fields = (
        "number,url,state,headRefName,headRefOid,baseRefName,mergedAt,commits"
        if state == "merged"
        else "number,url,state,headRefName,headRefOid,baseRefName,mergedAt"
    )
    cmd = [
        "gh",
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        state,
        "--limit",
        "10",
        "--json",
        json_fields,
    ]
    if gh_repo:
        cmd.extend(["--repo", gh_repo])
    res = gh_runner(cmd, repo)
    if res.returncode != 0:
        detail = res.stderr.strip() or f"gh pr list ({state}) exited with {res.returncode}"
        return None, detail
    try:
        parsed = json.loads(res.stdout or "[]")
    except json.JSONDecodeError as exc:
        return None, f"invalid gh JSON output: {exc}"
    if not isinstance(parsed, list):
        return None, f"unexpected gh JSON type: {type(parsed).__name__}"

    expected_state = state.upper()
    matched: list[GhPrInfo] = []
    for raw_item in parsed:
        if not isinstance(raw_item, dict):
            return None, "unexpected non-object item in gh PR list"
        head_name = raw_item.get("headRefName")
        if head_name is not None and head_name != branch:
            continue
        item_state = str(raw_item.get("state") or expected_state).upper()
        if item_state != expected_state:
            continue
        raw_number = raw_item.get("number")
        if not isinstance(raw_number, int):
            return None, "missing integer PR number in gh PR list"
        raw_url = raw_item.get("url")
        raw_oid = raw_item.get("headRefOid")
        raw_base = raw_item.get("baseRefName")
        raw_merged_at = raw_item.get("mergedAt")
        raw_commits = raw_item.get("commits")
        commit_oids: list[str] = []
        if raw_commits is not None:
            if not isinstance(raw_commits, list):
                return None, "unexpected non-list commits in gh PR list"
            for raw_commit in raw_commits:
                if not isinstance(raw_commit, dict):
                    return None, "unexpected non-object commit entry in gh PR list"
                oid = raw_commit.get("oid")
                if oid is not None and not isinstance(oid, str):
                    return None, "unexpected non-string commit oid in gh PR list"
                if isinstance(oid, str) and oid.strip():
                    commit_oids.append(oid.strip())
        matched.append(
            GhPrInfo(
                number=raw_number,
                url=str(raw_url) if raw_url is not None else "",
                state=item_state,
                head_ref_name=str(head_name) if head_name is not None else None,
                head_ref_oid=(
                    raw_oid.strip() if isinstance(raw_oid, str) and raw_oid.strip() else None
                ),
                base_ref_name=str(raw_base) if isinstance(raw_base, str) and raw_base else None,
                merged_at=str(raw_merged_at) if isinstance(raw_merged_at, str) else None,
                commit_oids=tuple(dict.fromkeys(commit_oids)),
            )
        )
    return tuple(matched), None


def _find_matching_merged_pr(
    repo: Path,
    wt: WorktreeRecord,
    merged_prs: Sequence[GhPrInfo],
    expected_base_branch: str,
    git_runner: CommandRunner,
    *,
    allow_ancestor_fallback: bool = True,
) -> tuple[GhPrInfo | None, str | None, str | None]:
    """Match a merged PR targeting ``expected_base_branch`` against ``wt.head`` (fail-closed)."""
    if not merged_prs:
        return None, None, None
    assert wt.head is not None

    base_matched = [
        pr
        for pr in merged_prs
        if pr.base_ref_name is not None and pr.base_ref_name == expected_base_branch
    ]
    if not base_matched:
        latest = merged_prs[0]
        actual_base = latest.base_ref_name or "<missing>"
        return (
            None,
            "merged_into_other_base",
            f"merged PR #{latest.number} targets '{actual_base}', expected '{expected_base_branch}'",
        )

    saw_verifiable_oid = False
    for pr in base_matched:
        if pr.head_ref_oid is None and not pr.commit_oids:
            continue
        saw_verifiable_oid = True
        if pr.head_ref_oid == wt.head or wt.head in pr.commit_oids:
            return pr, None, None
        if allow_ancestor_fallback and pr.head_ref_oid is not None:
            is_anc, anc_err = _is_ancestor(repo, wt.head, pr.head_ref_oid, git_runner)
            if anc_err is None and is_anc is True:
                return pr, None, None

    latest_base = base_matched[0]
    if not saw_verifiable_oid:
        return (
            None,
            "merged_pr_missing_head_oid",
            f"merged PR #{latest_base.number} omitted headRefOid and commits",
        )
    ref_hint = latest_base.head_ref_oid or (
        latest_base.commit_oids[-1] if latest_base.commit_oids else ""
    )
    return (
        None,
        "branch_diverged_from_merged_pr",
        f"local HEAD {wt.head[:12]} diverged from merged PR #{latest_base.number} ({ref_hint[:12]})",
    )


def _reverify_before_remove(
    decision: WorktreeDecision,
    git_runner: CommandRunner,
    *,
    active_process_cwds: ActiveProcessCwdDetector = default_active_process_cwds,
) -> tuple[str, str] | None:
    """Re-verify process activity, HEAD, and clean status right before removal."""
    wt_path = Path(decision.path)
    live_cwd = _find_active_process_cwd(wt_path, active_process_cwds())
    if live_cwd is not None:
        return (
            "active_process_during_scan",
            f"live process entered worktree during scan (cwd={live_cwd})",
        )

    head_res = git_runner(["git", "rev-parse", "HEAD"], wt_path)
    if head_res.returncode != 0:
        return (
            "head_check_failed",
            head_res.stderr.strip() or f"git rev-parse HEAD exited with {head_res.returncode}",
        )
    current_head = head_res.stdout.strip()
    if current_head != decision.head:
        return (
            "head_changed_during_scan",
            f"HEAD changed from {(decision.head or '')[:12]} to {current_head[:12]}",
        )

    status_res = git_runner(["git", "--no-optional-locks", "status", "--porcelain"], wt_path)
    if status_res.returncode != 0:
        return (
            "status_check_failed",
            status_res.stderr.strip() or f"git status exited with {status_res.returncode}",
        )
    if status_res.stdout.strip() != "":
        return ("became_dirty_during_scan", "worktree became dirty during scan")
    return None


def _evaluate_worktree(
    wt: WorktreeRecord,
    *,
    config: GcConfig,
    git_cwd: Path,
    cwd_resolved: Path,
    protected_repo_root: Path | None,
    active_cwds: Sequence[Path],
    protected_branches: frozenset[str],
    expected_base_branch: str,
    now_ts: float,
    git_runner: CommandRunner,
    gh_runner: CommandRunner,
) -> WorktreeDecision:
    """Evaluate safety invariants and merge eligibility for one worktree."""
    path_str = str(wt.path)
    exists = wt.path.exists()
    has_node_modules = exists and (wt.path / "node_modules").exists()
    has_venv = exists and (wt.path / ".venv").exists()
    age_hours = _worktree_age_hours(wt.path, now_ts) if exists else None

    def _skip(
        reason: str,
        *,
        pr_number: int | None = None,
        pr_url: str | None = None,
        detail: str | None = None,
    ) -> WorktreeDecision:
        return WorktreeDecision(
            path=path_str,
            branch=wt.branch,
            head=wt.head,
            is_main=wt.is_main,
            is_detached=wt.is_detached,
            has_node_modules=has_node_modules,
            has_venv=has_venv,
            age_hours=age_hours,
            action="skip",
            reason=reason,
            pr_number=pr_number,
            pr_url=pr_url,
            detail=detail,
        )

    if wt.is_main:
        return _skip("main_worktree")
    if _is_same_or_inside(cwd_resolved, wt.path):
        return _skip("current_worktree")
    if protected_repo_root is not None and _is_same_or_inside(protected_repo_root, wt.path):
        return _skip("repo_root_worktree")
    if wt.is_bare:
        return _skip("bare_worktree")
    if wt.is_locked:
        return _skip("locked_worktree", detail=wt.locked_reason)
    if wt.is_prunable or not exists:
        return _skip("missing_or_prunable", detail=wt.prunable_reason)
    live_cwd = _find_active_process_cwd(wt.path, active_cwds)
    if live_cwd is not None:
        return _skip("active_process", detail=f"live process cwd={live_cwd}")
    is_harness = _is_harness_worktree(wt.path)
    if is_harness and not config.include_harness_dirs and not config.reclaim_settled_harness:
        return _skip("harness_worktree")
    if wt.branch is not None and wt.branch in protected_branches:
        return _skip("protected_branch")
    if wt.is_detached and not config.include_detached:
        return _skip("detached_worktree")
    if config.merged_pr_only and (wt.is_detached or wt.branch is None):
        return _skip("no_branch_for_merged_pr")
    if not wt.head or wt.head == _UNBORN_HEAD:
        return _skip("unborn_head")

    effective_min_age_hours = (
        config.harness_min_age_hours
        if is_harness and config.reclaim_settled_harness
        else config.min_age_hours
    )
    if effective_min_age_hours > 0:
        if age_hours is None:
            return _skip("age_check_failed", detail="unable to stat worktree metadata")
        if age_hours < effective_min_age_hours:
            age_label = (
                "harness_min_age_hours"
                if is_harness and config.reclaim_settled_harness
                else "min_age_hours"
            )
            return _skip(
                "too_recent",
                detail=f"age {age_hours:.2f}h < {age_label} {effective_min_age_hours:.2f}h",
            )

    status_res = git_runner(["git", "--no-optional-locks", "status", "--porcelain"], wt.path)
    if status_res.returncode != 0:
        return _skip(
            "status_check_failed",
            detail=status_res.stderr.strip() or f"git status exited with {status_res.returncode}",
        )
    if status_res.stdout.strip() != "":
        return _skip("dirty_worktree")

    if config.check_gh and wt.branch is not None:
        open_prs, open_err = _query_branch_prs(
            git_cwd,
            wt.branch,
            state="open",
            gh_repo=config.gh_repo,
            gh_runner=gh_runner,
        )
        if open_err is not None or open_prs is None:
            return _skip("gh_check_failed", detail=open_err)
        if open_prs:
            first_open = open_prs[0]
            return _skip(
                "open_pr",
                pr_number=first_open.number,
                pr_url=first_open.url or None,
            )

    is_ancestor, anc_err = _is_ancestor(git_cwd, wt.head, config.base_ref, git_runner)
    if anc_err is not None:
        return _skip("merge_check_failed", detail=anc_err)
    if not config.merged_pr_only and is_ancestor is True:
        return WorktreeDecision(
            path=path_str,
            branch=wt.branch,
            head=wt.head,
            is_main=wt.is_main,
            is_detached=wt.is_detached,
            has_node_modules=has_node_modules,
            has_venv=has_venv,
            age_hours=age_hours,
            action="eligible",
            reason="merged",
            merge_method="ancestor_of_base",
        )

    if config.check_gh and wt.branch is not None:
        merged_prs, merged_err = _query_branch_prs(
            git_cwd,
            wt.branch,
            state="merged",
            gh_repo=config.gh_repo,
            gh_runner=gh_runner,
        )
        if merged_err is not None or merged_prs is None:
            return _skip("gh_check_failed", detail=merged_err)
        if merged_prs:
            matched_pr, skip_reason, skip_detail = _find_matching_merged_pr(
                git_cwd,
                wt,
                merged_prs,
                expected_base_branch,
                git_runner,
                allow_ancestor_fallback=not (config.merged_pr_only and is_ancestor is True),
            )
            if matched_pr is not None:
                return WorktreeDecision(
                    path=path_str,
                    branch=wt.branch,
                    head=wt.head,
                    is_main=wt.is_main,
                    is_detached=wt.is_detached,
                    has_node_modules=has_node_modules,
                    has_venv=has_venv,
                    age_hours=age_hours,
                    action="eligible",
                    reason="merged",
                    merge_method="merged_pr",
                    pr_number=matched_pr.number,
                    pr_url=matched_pr.url or None,
                )
            return _skip(skip_reason or "branch_diverged_from_merged_pr", detail=skip_detail)
        if config.merged_pr_only:
            return _skip("no_merged_pr")

    allow_empty_diff = config.include_empty_diff or (is_harness and config.reclaim_settled_harness)
    if allow_empty_diff:
        diff_res = git_runner(
            ["git", "diff", "--quiet", f"{config.base_ref}...{wt.head}"],
            git_cwd,
        )
        if diff_res.returncode == 0:
            return WorktreeDecision(
                path=path_str,
                branch=wt.branch,
                head=wt.head,
                is_main=wt.is_main,
                is_detached=wt.is_detached,
                has_node_modules=has_node_modules,
                has_venv=has_venv,
                age_hours=age_hours,
                action="eligible",
                reason="merged",
                merge_method="empty_diff",
            )
        if diff_res.returncode != 1:
            return _skip(
                "merge_check_failed",
                detail=diff_res.stderr.strip() or f"git diff exited with {diff_res.returncode}",
            )

    return _skip("not_merged")


def run_worktree_gc(
    config: GcConfig,
    *,
    git_runner: CommandRunner = default_command_runner,
    gh_runner: CommandRunner = default_command_runner,
    active_process_cwds: ActiveProcessCwdDetector = default_active_process_cwds,
    cwd: Path | None = None,
    now: float | None = None,
) -> GcReport:
    """Inspect and optionally remove safely merged worktrees and their local branches."""
    if not math.isfinite(config.min_age_hours) or config.min_age_hours < 0:
        raise WorktreeGcError(f"min_age_hours must be finite and >= 0, got {config.min_age_hours}")
    if not math.isfinite(config.harness_min_age_hours) or config.harness_min_age_hours < 0:
        raise WorktreeGcError(
            f"harness_min_age_hours must be finite and >= 0, got {config.harness_min_age_hours}"
        )
    if config.merged_pr_only and not config.check_gh:
        raise WorktreeGcError("merged_pr_only requires check_gh=True")
    if config.merged_pr_only and config.include_empty_diff:
        raise WorktreeGcError("merged_pr_only cannot be combined with include_empty_diff=True")
    if config.merged_pr_only and config.reclaim_settled_harness:
        raise WorktreeGcError("merged_pr_only cannot be combined with reclaim_settled_harness=True")

    repo_root = config.repo.resolve()
    cwd_resolved = (cwd if cwd is not None else Path.cwd()).resolve()
    now_ts = now if now is not None else time.time()

    main_path = _discover_main_worktree(repo_root, git_runner)
    git_cwd = main_path if main_path is not None else repo_root
    protected_repo_root = repo_root if main_path is None else None

    if config.fetch:
        remote_parts = config.base_ref.split("/", 1)
        fetch_cmd = (
            ["git", "fetch", remote_parts[0], remote_parts[1]]
            if len(remote_parts) == 2
            else ["git", "fetch", "origin"]
        )
        fetch_res = git_runner(fetch_cmd, git_cwd)
        if fetch_res.returncode != 0:
            raise WorktreeGcError(
                f"git fetch failed: {fetch_res.stderr.strip() or fetch_res.returncode}"
            )

    verify_res = git_runner(
        ["git", "rev-parse", "--verify", f"{config.base_ref}^{{commit}}"],
        git_cwd,
    )
    if verify_res.returncode != 0:
        raise WorktreeGcError(
            f"base ref '{config.base_ref}' not found: "
            f"{verify_res.stderr.strip() or verify_res.returncode}"
        )

    list_res = git_runner(["git", "worktree", "list", "--porcelain"], git_cwd)
    if list_res.returncode != 0:
        raise WorktreeGcError(
            f"git worktree list failed: {list_res.stderr.strip() or list_res.returncode}"
        )

    records = parse_worktree_porcelain(list_res.stdout, main_worktree_path=main_path)
    protected_branches = _effective_protected_branches(config.base_ref, config.protected_branches)
    expected_base_branch = _short_base_branch_name(config.base_ref)
    scan_active_cwds = tuple(active_process_cwds())

    evaluated: list[WorktreeDecision] = [
        _evaluate_worktree(
            wt,
            config=config,
            git_cwd=git_cwd,
            cwd_resolved=cwd_resolved,
            protected_repo_root=protected_repo_root,
            active_cwds=scan_active_cwds,
            protected_branches=protected_branches,
            expected_base_branch=expected_base_branch,
            now_ts=now_ts,
            git_runner=git_runner,
            gh_runner=gh_runner,
        )
        for wt in records
    ]

    final_items: list[WorktreeDecision] = []
    errors: list[str] = []
    reclaimed_paths: list[str] = []
    deleted_branches: list[str] = []
    removed_paths: set[str] = set()
    pruned = False

    if config.apply:
        for decision in evaluated:
            if decision.action != "eligible":
                final_items.append(decision)
                continue

            toctou_skip = _reverify_before_remove(
                decision,
                git_runner,
                active_process_cwds=active_process_cwds,
            )
            if toctou_skip is not None:
                skip_reason, skip_detail = toctou_skip
                final_items.append(
                    WorktreeDecision(
                        path=decision.path,
                        branch=decision.branch,
                        head=decision.head,
                        is_main=decision.is_main,
                        is_detached=decision.is_detached,
                        has_node_modules=decision.has_node_modules,
                        has_venv=decision.has_venv,
                        age_hours=decision.age_hours,
                        action="skip",
                        reason=skip_reason,
                        merge_method=decision.merge_method,
                        pr_number=decision.pr_number,
                        pr_url=decision.pr_url,
                        detail=skip_detail,
                    )
                )
                continue

            rm_res = git_runner(["git", "worktree", "remove", decision.path], git_cwd)
            if rm_res.returncode != 0:
                err_msg = (
                    f"failed to remove worktree {decision.path}: "
                    f"{rm_res.stderr.strip() or f'exit {rm_res.returncode}'}"
                )
                errors.append(err_msg)
                final_items.append(
                    WorktreeDecision(
                        path=decision.path,
                        branch=decision.branch,
                        head=decision.head,
                        is_main=decision.is_main,
                        is_detached=decision.is_detached,
                        has_node_modules=decision.has_node_modules,
                        has_venv=decision.has_venv,
                        age_hours=decision.age_hours,
                        action="error",
                        reason="remove_failed",
                        merge_method=decision.merge_method,
                        pr_number=decision.pr_number,
                        pr_url=decision.pr_url,
                        detail=err_msg,
                    )
                )
                continue

            removed_paths.add(decision.path)
            reclaimed_paths.append(decision.path)
            branch_deleted = False
            branch_detail = decision.detail

            if decision.branch is not None and decision.branch not in protected_branches:
                checked_out_elsewhere = any(
                    str(wt.path) not in removed_paths
                    and str(wt.path) != decision.path
                    and wt.branch == decision.branch
                    for wt in records
                )
                if not checked_out_elsewhere:
                    br_res = git_runner(["git", "branch", "-D", decision.branch], git_cwd)
                    if br_res.returncode == 0:
                        branch_deleted = True
                        deleted_branches.append(decision.branch)
                    else:
                        br_err = (
                            f"removed worktree {decision.path} but failed to delete branch "
                            f"{decision.branch}: "
                            f"{br_res.stderr.strip() or f'exit {br_res.returncode}'}"
                        )
                        errors.append(br_err)
                        branch_detail = br_err

            final_items.append(
                WorktreeDecision(
                    path=decision.path,
                    branch=decision.branch,
                    head=decision.head,
                    is_main=decision.is_main,
                    is_detached=decision.is_detached,
                    has_node_modules=decision.has_node_modules,
                    has_venv=decision.has_venv,
                    age_hours=decision.age_hours,
                    action="removed",
                    reason=decision.reason,
                    merge_method=decision.merge_method,
                    pr_number=decision.pr_number,
                    pr_url=decision.pr_url,
                    branch_deleted=branch_deleted,
                    detail=branch_detail,
                )
            )

        prune_res = git_runner(["git", "worktree", "prune"], git_cwd)
        if prune_res.returncode == 0:
            pruned = True
        else:
            errors.append(
                f"git worktree prune failed: {prune_res.stderr.strip() or prune_res.returncode}"
            )
    else:
        final_items = evaluated

    eligible_count = sum(1 for item in evaluated if item.action == "eligible")
    removed_count = sum(1 for item in final_items if item.action == "removed")
    skipped_count = sum(1 for item in final_items if item.action == "skip")
    gh_error_count = sum(1 for item in final_items if item.reason == "gh_check_failed")
    prunable_count = sum(1 for item in final_items if item.reason == "missing_or_prunable")
    eligible_node_modules_count = sum(
        1 for item in evaluated if item.action == "eligible" and item.has_node_modules
    )
    freed_node_modules_count = sum(
        1 for item in final_items if item.action == "removed" and item.has_node_modules
    )
    eligible_venv_count = sum(
        1 for item in evaluated if item.action == "eligible" and item.has_venv
    )
    freed_venv_count = sum(
        1 for item in final_items if item.action == "removed" and item.has_venv
    )

    return GcReport(
        schema_version=SCHEMA_VERSION,
        mode="apply" if config.apply else "dry_run",
        repo_root=str(repo_root),
        base_ref=config.base_ref,
        check_gh=config.check_gh,
        min_age_hours=config.min_age_hours,
        include_empty_diff=config.include_empty_diff,
        include_harness_dirs=config.include_harness_dirs,
        reclaim_settled_harness=config.reclaim_settled_harness,
        harness_min_age_hours=config.harness_min_age_hours,
        merged_pr_only=config.merged_pr_only,
        total_worktrees=len(final_items),
        eligible_count=eligible_count,
        removed_count=removed_count,
        skipped_count=skipped_count,
        error_count=len(errors),
        gh_error_count=gh_error_count,
        prunable_count=prunable_count,
        pruned=pruned,
        eligible_node_modules_count=eligible_node_modules_count,
        freed_node_modules_count=freed_node_modules_count,
        eligible_venv_count=eligible_venv_count,
        freed_venv_count=freed_venv_count,
        reclaimed_paths=tuple(reclaimed_paths),
        deleted_branches=tuple(deleted_branches),
        items=tuple(final_items),
        errors=tuple(errors),
    )


def format_human_report(report: GcReport) -> str:
    """Render a concise human-readable summary of ``GcReport``."""
    lines = [
        f"worktree_gc ({report.mode}) repo={report.repo_root} base={report.base_ref}",
        (
            f"total={report.total_worktrees} eligible={report.eligible_count} "
            f"removed={report.removed_count} skipped={report.skipped_count} "
            f"prunable={report.prunable_count} errors={report.error_count} "
            f"gh_errors={report.gh_error_count}"
        ),
        (
            f"caches: node_modules={report.freed_node_modules_count}/{report.eligible_node_modules_count} "
            f"venvs={report.freed_venv_count}/{report.eligible_venv_count} "
            f"branches_deleted={len(report.deleted_branches)} pruned={report.pruned}"
        ),
    ]

    active_items = [
        item for item in report.items if item.action in {"eligible", "removed", "error"}
    ]
    if active_items:
        lines.append("")
        lines.append("Targets:")
        for item in active_items:
            branch_label = item.branch or "(detached)"
            method = item.merge_method or item.reason
            pr_suffix = f" PR#{item.pr_number}" if item.pr_number is not None else ""
            cache_tags: list[str] = []
            if item.has_node_modules:
                cache_tags.append("node_modules")
            if item.has_venv:
                cache_tags.append(".venv")
            cache_suffix = f" [{','.join(cache_tags)}]" if cache_tags else ""
            deleted_suffix = " (branch deleted)" if item.branch_deleted else ""
            lines.append(
                f"  - [{item.action}] {item.path} | {branch_label} | "
                f"{method}{pr_suffix}{cache_suffix}{deleted_suffix}"
            )

    skip_counts = Counter(item.reason for item in report.items if item.action == "skip")
    if skip_counts:
        lines.append("")
        summary = ", ".join(f"{reason}={count}" for reason, count in sorted(skip_counts.items()))
        lines.append(f"Skipped breakdown: {summary}")

    if report.errors:
        lines.append("")
        lines.append("Errors:")
        for err in report.errors:
            lines.append(f"  - {err}")

    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    """Build the CLI argument parser."""
    parser = argparse.ArgumentParser(
        description=(
            "Safely inspect and garbage-collect clean, merged Git worktrees "
            "and their local branches."
        )
    )
    parser.add_argument(
        "--repo",
        type=Path,
        default=Path("."),
        help="Path inside the Git repository (default: current directory).",
    )
    parser.add_argument(
        "--base-ref",
        default=DEFAULT_BASE_REF,
        help=f"Base ref for merge detection (default: {DEFAULT_BASE_REF}).",
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--dry-run",
        action="store_true",
        default=False,
        help="Inspect and report candidates without deleting anything (default).",
    )
    mode_group.add_argument(
        "--apply",
        action="store_true",
        default=False,
        help="Remove eligible worktrees, delete their local branches, and run git worktree prune.",
    )
    parser.add_argument(
        "--check-gh",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Query GitHub PR state via gh CLI per branch; fails closed on error (default: true).",
    )
    parser.add_argument(
        "--gh-repo",
        default=None,
        help="Optional OWNER/REPO passed to gh pr list (auto-detected when omitted).",
    )
    parser.add_argument(
        "--min-age-hours",
        type=float,
        default=DEFAULT_MIN_AGE_HOURS,
        help=(
            "Skip worktrees modified more recently than this many hours "
            f"(default: {DEFAULT_MIN_AGE_HOURS:g})."
        ),
    )
    parser.add_argument(
        "--include-empty-diff",
        action="store_true",
        default=False,
        help="Also treat clean worktrees with empty `git diff <base-ref>...HEAD` as merged.",
    )
    parser.add_argument(
        "--include-harness-dirs",
        action="store_true",
        default=False,
        help="Include worktrees under agent harness directories (skipped by default).",
    )
    parser.add_argument(
        "--reclaim-settled-harness",
        action="store_true",
        default=False,
        help=(
            "Opt-in: reclaim clean, inactive, merged/empty-diff worktrees under agent "
            "harness directories older than --harness-min-age-hours."
        ),
    )
    parser.add_argument(
        "--harness-min-age-hours",
        type=float,
        default=DEFAULT_HARNESS_MIN_AGE_HOURS,
        help=(
            "Minimum age in hours for harness worktrees when --reclaim-settled-harness "
            f"is enabled (default: {DEFAULT_HARNESS_MIN_AGE_HOURS:g})."
        ),
    )
    parser.add_argument(
        "--include-detached",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Allow clean detached worktrees that are ancestors of base-ref (default: true).",
    )
    parser.add_argument(
        "--merged-pr-only",
        action="store_true",
        default=False,
        help=(
            "Only remove clean named-branch worktrees backed by a verified merged PR targeting "
            "--base-ref; never removes 0-commit ancestor or detached worktrees. Requires --check-gh."
        ),
    )
    parser.add_argument(
        "--protected-branch",
        action="append",
        default=[],
        help="Additional branch name to never remove (repeatable).",
    )
    parser.add_argument(
        "--fetch",
        action="store_true",
        default=False,
        help="Run git fetch for the base ref remote before inspecting worktrees.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        default=False,
        help="Emit structured JSON output.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point."""
    parser = build_parser()
    args = parser.parse_args(argv)
    if not math.isfinite(args.min_age_hours) or args.min_age_hours < 0:
        parser.error("--min-age-hours must be finite and >= 0")
    if not math.isfinite(args.harness_min_age_hours) or args.harness_min_age_hours < 0:
        parser.error("--harness-min-age-hours must be finite and >= 0")
    if args.merged_pr_only and not args.check_gh:
        parser.error("--merged-pr-only requires --check-gh")
    if args.merged_pr_only and args.include_empty_diff:
        parser.error("--merged-pr-only cannot be combined with --include-empty-diff")
    if args.merged_pr_only and args.reclaim_settled_harness:
        parser.error("--merged-pr-only cannot be combined with --reclaim-settled-harness")

    config = GcConfig(
        repo=args.repo,
        base_ref=args.base_ref,
        apply=bool(args.apply),
        check_gh=bool(args.check_gh),
        gh_repo=args.gh_repo,
        min_age_hours=float(args.min_age_hours),
        include_empty_diff=bool(args.include_empty_diff),
        include_harness_dirs=bool(args.include_harness_dirs),
        reclaim_settled_harness=bool(args.reclaim_settled_harness),
        harness_min_age_hours=float(args.harness_min_age_hours),
        include_detached=bool(args.include_detached),
        merged_pr_only=bool(args.merged_pr_only),
        protected_branches=DEFAULT_PROTECTED_BRANCHES | frozenset(args.protected_branch),
        fetch=bool(args.fetch),
    )

    try:
        report = run_worktree_gc(config)
    except WorktreeGcError as exc:
        if args.json:
            print(json.dumps({"schema_version": SCHEMA_VERSION, "error": str(exc)}, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(report.to_dict(), indent=2, ensure_ascii=False))
    else:
        print(format_human_report(report))

    return 1 if report.error_count > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
