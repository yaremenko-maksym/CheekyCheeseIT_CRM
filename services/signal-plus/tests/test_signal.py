"""Tests for signal_plus.signal — subprocess wrapper around signal-cli.

CLI shape verified against AsamK/signal-cli source (tag v0.14.7, commit
b01b6b370dc063599a1a2b9fde0f5ff4e2d78fe8) — see signal_plus/signal.py's
module docstring for the exact file/line citations. Every test here injects a
fake ``run`` callable; none of them touch a real binary (AC6, reinforced
suite-wide by tests/conftest.py's empty-PATH + blocked-socket fixtures).
"""
from __future__ import annotations

import mmap
import os
import shutil
import subprocess
import time
from dataclasses import replace
from pathlib import Path

import pytest

from signal_plus.config import Config
from signal_plus.updater import OUTDATED_CLIENT_MESSAGE  # module-level: see
# test_outdated_client_message_survives_sanitization -- importing this at
# call-time instead of collection-time makes `updater`'s `import
# urllib.request` (-> ssl) the FIRST import of `ssl` in this file's own test
# process, which lands AFTER conftest.py's autouse `block_real_sockets`
# fixture has already monkeypatched `socket.socket` -- `ssl.py`'s own
# `class SSLSocket(socket):` then subclasses the monkeypatched function
# instead of the real class and crashes with an unrelated TypeError. Only
# reproduces when this file runs in isolation (in the full suite,
# test_alert.py's module-level `signal_plus.alert` import already pulls in
# `ssl` during collection, before any fixture runs) -- not a bug in the code
# under test, so it is worked around here rather than "fixed" anywhere real.
from signal_plus.signal import (
    _LEFTOVER_MIN_AGE_SECONDS,
    SignalResult,
    find_group_id_by_name,
    list_groups,
    list_groups_json,
    receive,
    remove_stale_leftovers,
    send_direct_message,
    send_group_message,
)


@pytest.fixture
def config() -> Config:
    return Config(
        signal_account="+380501234567",
        signal_group_id="group.abc123==",
        signal_cli_bin=Path("/opt/signal-cli/bin/signal-cli"),
        state_file=Path("/data/state.json"),
    )


class RecordingRun:
    """Fake ``subprocess.run`` that records the argv it was called with."""

    def __init__(self, returncode=0, stdout="ok", stderr=""):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        self.calls: list[list[str]] = []

    def __call__(self, argv, **kwargs):
        self.calls.append(list(argv))
        assert kwargs.get("capture_output") is True
        assert kwargs.get("text") is True
        return subprocess.CompletedProcess(argv, self.returncode, self.stdout, self.stderr)


def test_receive_invokes_correct_argv(config):
    fake = RecordingRun()
    receive(config, run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "receive",
        ]
    ]


def test_send_group_message_invokes_correct_argv(config):
    fake = RecordingRun()
    send_group_message(config, "+", run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "send",
            "-g",
            "group.abc123==",
            "-m",
            "+",
        ]
    ]


def test_send_direct_message_invokes_correct_argv(config):
    fake = RecordingRun()
    send_direct_message(config, "+380509998877", "ERROR: something broke", run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "send",
            "+380509998877",
            "-m",
            "ERROR: something broke",
        ]
    ]


def test_list_groups_invokes_correct_argv(config):
    fake = RecordingRun()
    list_groups(config, run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "listGroups",
        ]
    ]


def test_java_io_tmpdir_flag_is_always_first_and_before_the_subcommand(config):
    # SR-H-4 (PR #650 security review round 3, id 5108694371): SR-M-8's
    # TMPDIR/SQLITE_TMPDIR env vars (round 2) do NOT control
    # java.io.tmpdir for this native-image binary -- reproduced against the
    # real v0.14.7 binary in the PR's own hardening profile: it still tried
    # (and failed: "Can't load library") to extract libsignal_jni under
    # /tmp, which docker-compose.yml's tmpfs mounts noexec, regardless of
    # what TMPDIR/SQLITE_TMPDIR were set to. Only an explicit
    # -Djava.io.tmpdir=<dir> JVM system property argument fixed it (proven
    # against the real binary: the failure changes from "Can't load
    # library" to "User ... is not registered", i.e. the library loaded and
    # the process reached the network). native-image accepts `-D` flags
    # before the subcommand, so this must be argv[1] -- the very first
    # argument after the binary path, ahead of `-a`/the subcommand, for
    # every single invocation (there is no signal-cli call site that does
    # not need its native libraries to load).
    fake = RecordingRun()
    receive(config, run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "receive",
        ]
    ]


def test_java_io_tmpdir_flag_value_follows_config_not_a_hardcoded_default(config):
    # The flag's VALUE must come from config (SIGNAL_TMPDIR via
    # Config.from_env), not a literal baked into signal.py -- otherwise a
    # deployment that legitimately overrides SIGNAL_TMPDIR would silently
    # keep pointing signal-cli's own extraction at the old, wrong path.
    from dataclasses import replace

    custom_config = replace(config, signal_tmpdir=Path("/custom/tmp"))
    fake = RecordingRun()
    receive(custom_config, run=fake)
    assert fake.calls[0][1] == "-Djava.io.tmpdir=/custom/tmp"


def test_result_ok_true_on_zero_returncode(config):
    result = receive(config, run=RecordingRun(returncode=0))
    assert isinstance(result, SignalResult)
    assert result.ok is True


def test_result_ok_false_on_nonzero_returncode(config):
    result = receive(config, run=RecordingRun(returncode=1))
    assert result.ok is False
    assert result.returncode == 1


def test_result_output_combines_stdout_and_stderr(config):
    result = receive(config, run=RecordingRun(stdout="out-line", stderr="err-line"))
    assert "out-line" in result.output
    assert "err-line" in result.output


def test_timeout_is_passed_through_to_run(config):
    captured = {}

    def fake_run(argv, **kwargs):
        captured.update(kwargs)
        return subprocess.CompletedProcess(argv, 0, "", "")

    receive(config, run=fake_run, timeout=5)
    assert captured["timeout"] == 5


# ---------------------------------------------------------------------------
# SR-H-1 (PR #650 security review, id 5105061153) -- signal-cli v0.14.7
# embeds the configured account verbatim in several of its own error
# messages (App.java: "User <account> is not registered.", "Error while
# checking account <account>: ...", "Error loading state file for user
# <account>: ..."). This is the single choke point every consumer of
# SignalResult goes through (cli.py's logs/state, alert.py's email/DM/issue)
# -- see signal_plus/signal.py's _sanitize_cli_text for the fix.
# ---------------------------------------------------------------------------


def test_receive_output_never_contains_the_raw_account_number(config):
    fake = RecordingRun(
        returncode=1,
        stdout="",
        stderr=f"Error loading state file for user {config.signal_account}: boom (IOException)",
    )
    result = receive(config, run=fake)
    assert config.signal_account not in result.stdout
    assert config.signal_account not in result.stderr
    assert config.signal_account not in result.output


def test_send_output_never_contains_the_raw_account_number(config):
    fake = RecordingRun(
        returncode=1,
        stdout="",
        stderr=f"User {config.signal_account} is not registered.",
    )
    result = send_group_message(config, "+", run=fake)
    assert config.signal_account not in result.output


def test_sanitized_output_still_keeps_a_recognisable_masked_form(config):
    # Not just deleted -- masked, per requirement 1 ("маскировать", not
    # "убрать"): a human reading the log can still tell which account this
    # was, via the same first/last-char mask config.mask_secret() uses
    # elsewhere.
    fake = RecordingRun(
        returncode=1, stdout="", stderr=f"User {config.signal_account} is not registered."
    )
    result = receive(config, run=fake)
    assert "***" in result.output


def test_other_peoples_e164_numbers_are_also_scrubbed_from_output(config):
    # SR-H-1 fix instruction: "вычистка E.164-шаблона" -- not just OUR
    # configured account, e.g. a message sender surfaced by `receive`.
    other_number = "+15551234999"
    fake = RecordingRun(returncode=0, stdout=f"Envelope from: {other_number}", stderr="")
    result = receive(config, run=fake)
    assert other_number not in result.output


def test_multiline_output_is_masked_on_every_line_but_not_dropped(config):
    # SR-M-6 (PR #650 security review round 2, id 5107124812) correction of
    # round 1's own instruction: this module previously TRUNCATED to the
    # first line here, which silently broke `--groups` (only the first of
    # several listed groups survived) and is_outdated_client_error() (blind
    # to the trigger message whenever it was not literally the first stderr
    # line -- a real signal-cli behaviour, not a hypothetical). Masking now
    # applies per line, over the FULL text; only channels that persist text
    # long-term (state.last_error and what derives from it) truncate, and
    # they do it themselves -- see test_cli.py's coverage of that.
    fake = RecordingRun(
        returncode=0,
        stdout="first line is safe\nsecond line: +15551234999 still here, just masked",
        stderr="",
    )
    result = receive(config, run=fake)
    assert "still here, just masked" in result.output
    assert "+15551234999" not in result.output
    assert "<phone-redacted>" in result.output


def test_multiline_output_masks_the_account_on_every_line(config):
    # Same guarantee as above, specifically for the CONFIGURED account
    # (mask_secret's first/last-char form, not the generic phone scrub).
    fake = RecordingRun(
        returncode=0,
        stdout=f"line one\nline two mentions {config.signal_account} again",
        stderr="",
    )
    result = receive(config, run=fake)
    assert "line one" in result.output
    assert "line two mentions" in result.output
    assert config.signal_account not in result.output
    assert "***" in result.output


def test_sanitized_output_preserves_a_trailing_newline(config):
    # SR-L-8 (PR #650 security review round 3, id 5108694371):
    # `raw.splitlines()` drops a trailing newline entirely
    # (`"a\n".splitlines() == ["a"]`, not `["a", ""]`), so `"\n".join(...)`
    # over that can never put it back -- the sanitizer silently ate the
    # LAST character of any signal-cli output that (like nearly all real
    # process output, including every fixture elsewhere in this file) ends
    # in a newline.
    fake = RecordingRun(returncode=0, stdout="first line\nsecond line\n", stderr="")
    result = receive(config, run=fake)
    assert result.stdout == "first line\nsecond line\n"


def test_sanitized_output_does_not_add_a_newline_that_was_never_there(config):
    fake = RecordingRun(returncode=0, stdout="no trailing newline here", stderr="")
    result = receive(config, run=fake)
    assert result.stdout == "no trailing newline here"


def test_outdated_client_message_survives_sanitization(config):
    # The sanitizer must not collide with the ONE other place that reads
    # raw signal-cli output for meaning (updater.is_outdated_client_error) --
    # regression guard for the fix, not a duplicate of test_updater.py's
    # own coverage of that function.
    fake = RecordingRun(
        returncode=1,
        stdout="",
        stderr=f"Error loading state file for user {config.signal_account}: {OUTDATED_CLIENT_MESSAGE} (IOException)",
    )
    result = receive(config, run=fake)
    assert OUTDATED_CLIENT_MESSAGE in result.output
    assert config.signal_account not in result.output


# ---------------------------------------------------------------------------
# CR-H-2 (PR #650 code review, id 5105099737) -- an exception raised BY the
# injected `run` callable itself (subprocess.TimeoutExpired modelling a
# hung `receive` during a network stall, or OSError modelling a missing/
# unreadable binary) must never propagate out of this module: every caller
# (cli.py's retry loop, alert.py's DM layer) only knows how to handle a
# returned SignalResult with ok=False, not a raised exception. Reviewer
# reproduced this exact crash with a fake `run` raising TimeoutExpired.
# ---------------------------------------------------------------------------


def test_run_raising_timeout_expired_returns_failed_result_not_an_exception(config):
    def raising_run(argv, **kwargs):
        raise subprocess.TimeoutExpired(cmd=argv, timeout=60)

    result = receive(config, run=raising_run)
    assert isinstance(result, SignalResult)
    assert result.ok is False


def test_run_raising_oserror_returns_failed_result_not_an_exception(config):
    def raising_run(argv, **kwargs):
        raise FileNotFoundError(2, "No such file or directory", argv[0])

    result = send_group_message(config, "+", run=raising_run)
    assert isinstance(result, SignalResult)
    assert result.ok is False


def test_exception_message_is_sanitized_like_any_other_output(config):
    # The account number can legitimately appear in an OSError's own text
    # (e.g. a path built from config.signal_cli_bin) -- same masking
    # guarantee as normal stdout/stderr, not a separate, forgettable path.
    def raising_run(argv, **kwargs):
        raise OSError(f"cannot exec binary for account {config.signal_account}")

    result = receive(config, run=raising_run)
    assert result.ok is False
    assert config.signal_account not in result.output


# ---------------------------------------------------------------------------
# Multi-account test send (2026-09-28): find an account's group named «тест»
# by NAME, via the machine-readable `--output json listGroups`. JSON schema
# verified against AsamK/signal-cli v0.14.7 ListGroupsCommand.java's JsonGroup
# record: each object carries `id` (base64 group id) and `name` (group title).
# ---------------------------------------------------------------------------


def test_list_groups_json_invokes_output_json_before_listgroups(config):
    fake = RecordingRun(stdout="[]")
    list_groups_json(config, run=fake)
    assert fake.calls == [
        [
            "/opt/signal-cli/bin/signal-cli",
            "-Djava.io.tmpdir=/data/tmp",
            "-a",
            "+380501234567",
            "--output",
            "json",
            "listGroups",
        ]
    ]


def test_find_group_id_by_name_matches_exact_name():
    listing = '[{"id":"testGID==","name":"тест"},{"id":"realGID==","name":"Команда"}]'
    assert find_group_id_by_name(listing, "тест") == "testGID=="


def test_find_group_id_by_name_is_case_insensitive_and_trims():
    listing = '[{"id":"g==","name":"  Тест  "}]'
    assert find_group_id_by_name(listing, "тест") == "g=="


def test_find_group_id_by_name_returns_none_when_absent():
    listing = '[{"id":"g==","name":"Команда"}]'
    assert find_group_id_by_name(listing, "тест") is None


def test_find_group_id_by_name_returns_none_on_invalid_json():
    assert find_group_id_by_name("not json at all", "тест") is None


def test_find_group_id_by_name_returns_none_on_non_list_json():
    assert find_group_id_by_name('{"id":"g==","name":"тест"}', "тест") is None


def test_find_group_id_by_name_tolerates_missing_name_field():
    listing = '[{"id":"g=="},{"id":"t==","name":"тест"}]'
    assert find_group_id_by_name(listing, "тест") == "t=="


def _age(path: Path, seconds: float) -> Path:
    stamp = time.time() - seconds
    os.utime(path, (stamp, stamp))
    return path


def _unpacked(tmpdir: Path, name: str, *, age: float) -> Path:
    directory = tmpdir / name
    directory.mkdir(parents=True)
    (directory / "libsignal_jni_amd64.so").write_bytes(b"x")
    return _age(directory, age)


def test_a_call_removes_the_leftovers_of_earlier_runs_first(config, tmp_path):
    old = [_unpacked(tmp_path, f"libsignal{n}", age=7200) for n in range(3)]
    library = "sqlite-3.51.2.0-0f8fad5b-d9cb-469f-a165-70867728950e-libsqlitejdbc.so"
    for name in (library, f"{library}.lck"):
        (tmp_path / name).touch()
        old.append(_age(tmp_path / name, 7200))
    seen_by_the_call = []

    def run(argv, **kwargs):
        seen_by_the_call.extend(tmp_path.iterdir())
        return subprocess.CompletedProcess(argv, 0, "ok", "")

    assert receive(replace(config, signal_tmpdir=tmp_path), run=run).ok
    assert len(old) == 5
    assert seen_by_the_call == []


def test_the_cleanup_leaves_everything_else_alone(tmp_path, caplog):
    tmpdir = tmp_path / "tmp"
    kept = [
        _unpacked(tmpdir, "libsignal-notes", age=7200),
        _unpacked(tmpdir, "keep-libsignal2", age=7200),
        _unpacked(tmpdir, "libsignal6-notes", age=7200),
        _unpacked(tmpdir, "sqlite-1-x-libsqlitejdbc.so", age=7200),  # a directory
        _unpacked(tmpdir / "other", "libsignal3", age=7200),
        _unpacked(tmp_path, "libsignal4", age=7200),  # next to the directory, not in it
    ]
    for name in (
        "libsignal5",
        "notes.txt",
        "etilqs_abc",
        "sqlite-backup.db",
        "sqlite-3.51.2.0-x-libsqlitejdbc.so.bak",
        "old-sqlite-3.51.2.0-x-libsqlitejdbc.so",
    ):
        (tmpdir / name).touch()
        kept.append(_age(tmpdir / name, 7200))
    remove_stale_leftovers(tmpdir)
    assert [path.name for path in kept if not path.exists()] == []
    assert caplog.text == ""


def test_two_calls_at_once_keep_each_others_library(config, tmp_path):
    config = replace(config, signal_tmpdir=tmp_path)
    seen = []

    def second(argv, **kwargs):
        seen.extend(path.name for path in tmp_path.iterdir())
        return subprocess.CompletedProcess(argv, 0, "ok", "")

    def first(argv, **kwargs):
        # Its library is as old as a call of the service can get when the second call cleans up.
        _unpacked(tmp_path, "libsignal1", age=kwargs["timeout"])
        list_groups(config, run=second)
        return subprocess.CompletedProcess(argv, 0, "ok", "")

    receive(config, run=first)
    assert seen == ["libsignal1"]


def test_every_call_is_killed_long_before_its_library_counts_as_a_leftover(config):
    timeouts = []

    def run(argv, **kwargs):
        timeouts.append(kwargs["timeout"])
        return subprocess.CompletedProcess(argv, 0, "ok", "")

    receive(config, run=run)
    send_group_message(config, "+", run=run)
    send_direct_message(config, "+380501234568", "x", run=run)
    list_groups(config, run=run)
    list_groups_json(config, run=run)
    assert len(timeouts) == 5
    assert max(timeouts) * 10 <= _LEFTOVER_MIN_AGE_SECONDS


def test_a_process_that_outlives_the_age_keeps_its_loaded_library(tmp_path):
    # `signal-cli link` by hand can wait for hours; a loaded library is a mapped file.
    old = _unpacked(tmp_path, "libsignal1", age=7200)
    with open(old / "libsignal_jni_amd64.so", "rb") as library:
        loaded = mmap.mmap(library.fileno(), 0, access=mmap.ACCESS_READ)
    remove_stale_leftovers(tmp_path)
    assert not old.exists()
    assert loaded[:] == b"x"


def test_the_cleanup_never_follows_a_symlink(tmp_path, caplog):
    outside = _unpacked(tmp_path, "outside", age=7200)
    tmpdir = tmp_path / "tmp"
    old = _unpacked(tmpdir, "libsignal1", age=7200)
    (old / "link").symlink_to(outside)
    _age(old, 7200)
    link = tmpdir / "libsignal2"
    link.symlink_to(outside)
    stamp = time.time() - 7200
    os.utime(link, (stamp, stamp), follow_symlinks=False)

    remove_stale_leftovers(tmpdir)

    assert not old.exists()
    assert link.is_symlink()
    assert (outside / "libsignal_jni_amd64.so").exists()
    assert caplog.text == ""


def test_a_failed_cleanup_is_logged_and_the_call_still_runs(config, tmp_path, monkeypatch, caplog):
    stuck = _unpacked(tmp_path, "libsignal1", age=7200)

    def refuse(path):
        raise PermissionError(f"no: {path}")

    monkeypatch.setattr("signal_plus.signal.shutil.rmtree", refuse)
    fake = RecordingRun()
    assert receive(replace(config, signal_tmpdir=tmp_path), run=fake).ok
    assert len(fake.calls) == 1
    assert f"leftover cleanup: cannot remove {stuck}" in caplog.text


def test_one_leftover_that_cannot_be_removed_does_not_keep_the_next(tmp_path, monkeypatch, caplog):
    old = [_unpacked(tmp_path, f"libsignal{n}", age=7200) for n in range(2)]
    tried = []

    def refuse_the_first(path):
        tried.append(path)
        if len(tried) == 1:
            raise PermissionError("no")
        real_rmtree(path)

    real_rmtree = shutil.rmtree
    monkeypatch.setattr("signal_plus.signal.shutil.rmtree", refuse_the_first)
    remove_stale_leftovers(tmp_path)
    assert sorted(tried) == old
    assert [path.exists() for path in tried] == [True, False]
    assert f"leftover cleanup: cannot remove {tried[0]}" in caplog.text


def test_an_unreadable_tmpdir_is_logged_and_a_missing_one_is_silent(tmp_path, caplog):
    remove_stale_leftovers(tmp_path / "missing")
    assert caplog.text == ""
    not_a_directory = tmp_path / "file"
    not_a_directory.touch()
    remove_stale_leftovers(not_a_directory)
    assert "leftover cleanup: cannot read" in caplog.text
