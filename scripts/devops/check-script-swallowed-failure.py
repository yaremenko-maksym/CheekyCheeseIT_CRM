#!/usr/bin/env python3
"""
Swallowed-failure scan of committed script interiors (backlog 275, 2026-12-15).

What this guards. `.claude/rules/common/verification-integrity.md` names a defect class: an
instrument reports a negative or a success when it never looked. The advisory hook
`.claude/hooks/pre-bash-swallowed-failure.sh` sees only ad-hoc agent commands; the same shape
inside a committed script was invisible. This guard scans the interiors.

Scope (tracked files only, `git ls-files`): `scripts/**/*.sh`, `.husky/*` (top level),
`.claude/hooks/**/*.sh`, and the `run:` blocks of `.github/workflows/*.yml|*.yaml`.

Shapes (only these two):
  1. swallowed-count: a pipeline whose producer discards stderr (`2>/dev/null`, `2>&-`,
     `&>/dev/null`, `>/dev/null 2>&1`) and whose consumer is a counter (`wc -l|-w|-c`,
     `grep -c`, `jq length`). `0` then means both "nothing matched" and "nothing was read".
  2. grep-c-in-and-chain: `grep -c` as a non-last link of an `&&` chain. grep exits 1 when it
     counts 0, so everything after it silently does not run.

Suppression: a comment `# swallow-ok: <reason, >= 10 chars>` on the same line or on the line
directly above.

Baseline: hits that existed when the guard landed are frozen in
`scripts/devops/swallowed-failure-baseline.txt` as `path<TAB>whitespace-collapsed line text`
(no line numbers, so moving a line does not break it). It is a multiset: a second identical
line in the same file is a new hit. A baseline entry that no longer matches prints a
`::notice::`, not a failure. `--update` rewrites the baseline from the current tree.

Deliberately NOT a shell parser: a quote-aware line scanner (heredoc bodies skipped, `\\` and
trailing `|`/`&&`/`||` continuations joined). Limitation: a quoted string that spans lines
is not tracked across them. Same predicates as the hook where they fit, minus its reader
allow-list (any producer counts here; the acceptance probe uses `ls`).

Known limits: shell only. Node scripts (`scripts/**/*.mjs|*.js`, e.g. `execSync(cmd +
' 2>/dev/null')`) and other languages are NOT scanned, so backlog 275's Node half is still
open; a shell fragment built inside a Node string is invisible to this guard.

Exit codes: 0 clean, 1 new hit, 2 could not look (git ls-files failed, empty scope, missing
baseline, unreadable file, crash).

Run: python3 scripts/devops/check-script-swallowed-failure.py [--root <git repo>]
     [--baseline <file>] [--update]
Tests: scripts/devops/tests/test-check-script-swallowed-failure.sh
"""

import argparse
import collections
import os
import re
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
BASELINE_REL = os.path.join("scripts", "devops", "swallowed-failure-baseline.txt")
# `:(glob)` is required: in a plain pathspec `**/` does not match zero directories, so
# top-level files such as .claude/hooks/pre-bash-*.sh would silently fall out of scope.
PATHSPECS = [":(glob)scripts/**/*.sh", ":(glob).husky/*", ":(glob).claude/hooks/**/*.sh",
             ":(glob).github/workflows/*.yml", ":(glob).github/workflows/*.yaml"]
MIN_REASON = 10

DISCARD_RE = re.compile(r"2>\s*/dev/null|2>&-|&>\s*/dev/null|>\s*/dev/null\s+2>&1")
SUPPRESS_RE = re.compile(r"#\s*swallow-ok:\s*(?P<reason>.*)$")
HEREDOC_RE = re.compile(r"(?<!<)<<-?(?!<)\s*['\"]?(?P<tag>[A-Za-z_][A-Za-z0-9_.-]*)['\"]?")
RUN_RE = re.compile(r"^(?P<indent>[ ]*)(?P<dash>-[ ]+)?run:\s*(?P<rest>.*)$")
BLOCK_IND_RE = re.compile(r"^[|>][-+0-9]*\s*(?:#.*)?$")
STMT_SPLIT_RE = re.compile(r"&&|\|\||;|\n")
AND_SPLIT_RE = re.compile(r"&&")
SEMI_SPLIT_RE = re.compile(r";|\n")
PIPE_SPLIT_RE = re.compile(r"(?<!\|)\|(?![|&])")
ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=")
DECLARERS = ("local", "export", "declare", "readonly", "typeset")

SHAPE1 = "swallowed-count"
SHAPE2 = "grep-c-in-and-chain"
FIX = {
    SHAPE1: "read the producer into a variable and check it is non-empty before counting "
            "(or keep its stderr).",
    SHAPE2: "put the counter last, or use its output instead of its status "
            "(n=$(grep -c X f || true)).",
}


class CannotLook(Exception):
    pass


# ── quote-aware masking ─────────────────────────────────────────────────────────
def mask(s):
    """Return (masked, comment_index). Quoted text is replaced by `_` (same length) so
    operators inside strings are not split on; `$(...)` inside double quotes stays visible.
    comment_index is where an unquoted `#` comment starts, or None."""
    out = list(s)
    stack = []
    i, n = 0, len(s)
    while i < n:
        c = s[i]
        top = stack[-1] if stack else None
        if top == "S":
            if c == "'":
                stack.pop()
            else:
                out[i] = "_"
        elif top == "D":
            if c == "\\":
                out[i] = "_"
                if i + 1 < n:
                    out[i + 1] = "_"
                i += 2
                continue
            if c == '"':
                stack.pop()
            elif s.startswith("$(", i):
                stack.append("C")
                i += 2
                continue
            else:
                out[i] = "_"
        else:
            if c == "\\":
                i += 2
                continue
            if c == "'":
                stack.append("S")
            elif c == '"':
                stack.append("D")
            elif s.startswith("$(", i):
                stack.append("C")
                i += 2
                continue
            elif c == "(" and top in ("C", "P"):
                stack.append("P")
            elif c == ")" and top in ("C", "P"):
                stack.pop()
            elif c == "#" and (i == 0 or s[i - 1] in " \t;(|&"):
                return "".join(out[:i]), i
        i += 1
    return "".join(out), None


# ── logical lines ───────────────────────────────────────────────────────────────
def logical_lines(phys, rel, stats):
    """phys: list of (lineno, raw) of ONE shell unit (a file or one run: block). Returns
    dicts with first lineno, the code text, the masked code, and the raw physical lines (for
    the same-line suppression check). A heredoc body is skipped only when its terminator
    line exists later in the unit; a `<<TAG` with no terminator (prose inside a multi-line
    string, a shift) is counted in stats and scanning goes on, so a mis-detection can never
    blind the rest of the file."""
    out = []
    i, n = 0, len(phys)
    heredoc = None
    while i < n:
        lineno, raw = phys[i]
        if heredoc is not None:
            stats["heredoc_lines"] += 1
            if raw.strip() == heredoc:
                heredoc = None
            i += 1
            continue
        if raw.lstrip().startswith("#") or not raw.strip():
            i += 1
            continue
        start = i
        codes, masks, raws = [], [], []
        while True:
            m, ci = mask(raw)
            code = raw if ci is None else raw[:ci]
            masks.append(m.rstrip())
            codes.append(code.rstrip())
            raws.append(raw)
            hm = HEREDOC_RE.search(m) if "<<" in m else None
            if hm and m[:hm.start()].count("((") > m[:hm.start()].count("))"):
                hm = None  # `<<` inside $(( )) is a shift, not a heredoc
            if hm:
                tag = HEREDOC_RE.search(code[hm.start():])
                tag = tag.group("tag") if tag else hm.group("tag")
                if any(r.strip() == tag for _l, r in phys[i + 1:]):
                    heredoc = tag
                else:
                    stats["unterminated"].append("%s:%d" % (rel, phys[i][0]))
            tail = masks[-1]
            cont = tail.endswith("\\") or tail.endswith("|") or tail.endswith("&&")
            if not cont or heredoc is not None or i + 1 >= n:
                break
            if tail.endswith("\\"):
                codes[-1] = codes[-1][:-1]
                masks[-1] = masks[-1][:-1]
            i += 1
            lineno2, raw = phys[i]
        out.append({
            "lineno": phys[start][0],
            "above": phys[start - 1][1] if start > 0 else "",
            "code": " ".join(codes),
            "masked": " ".join(masks),
            "raws": raws,
        })
        i += 1
    return out


def split_spans(regex, masked, text):
    """Split `text` at the positions where `regex` matches in `masked` (same length)."""
    parts, last = [], 0
    for m in regex.finditer(masked):
        parts.append((masked[last:m.start()], text[last:m.start()]))
        last = m.end()
    parts.append((masked[last:], text[last:]))
    return parts


def command_word(masked_stage):
    """First command word of a pipeline stage, looking through `(`, `{`, `!`, env
    assignments and a leading `VAR=$(`. Returns (word, declared) where declared is True
    when the stage starts with local/export/declare (their status hides the command's)."""
    toks = masked_stage.replace("$(", " ( ").replace("(", " ( ").split()
    declared = False
    k = 0
    while k < len(toks):
        t = toks[k]
        if t in ("(", "{", "!", "$(", "time", "then", "do", "else", "if", "elif", "while",
                 "until"):
            k += 1
            continue
        if k == 0 and t in DECLARERS:
            declared = True
            k += 1
            continue
        if ASSIGN_RE.match(t):
            k += 1
            continue
        return t.rstrip(")"), declared
    return "", declared


def args_of(text_stage, word):
    idx = text_stage.find(word)
    return text_stage[idx + len(word):] if idx >= 0 else ""


def is_counter(masked_stage, text_stage):
    word, _ = command_word(masked_stage)
    word = word.rsplit("/", 1)[-1]
    rest = args_of(text_stage, word)
    toks = re.findall(r"[^\s()]+", rest)
    if word == "wc":
        return any(t in ("--lines", "--words", "--bytes") or
                   (t.startswith("-") and not t.startswith("--") and
                    any(ch in t[1:] for ch in "lwc")) for t in toks)
    if word == "grep":
        return is_grep_count(toks)
    if word == "jq":
        return re.search(r"\blength\b", rest) is not None
    return False


def is_grep_count(toks):
    for t in toks:
        if t == "--":
            return False
        if t == "--count":
            return True
        if t.startswith("-") and not t.startswith("--") and re.fullmatch(r"-[A-Za-z]+", t) \
                and "c" in t[1:]:
            return True
    return False


def shapes_of(code, masked):
    found = []
    # Shape 1: within each statement, a stage with a stderr discard feeds a later counter.
    for m_stmt, t_stmt in split_spans(STMT_SPLIT_RE, masked, code):
        stages = split_spans(PIPE_SPLIT_RE, m_stmt, t_stmt)
        if len(stages) < 2:
            continue
        for k in range(1, len(stages)):
            if is_counter(*stages[k]) and any(DISCARD_RE.search(ms) for ms, _t in stages[:k]):
                found.append(SHAPE1)
                break
        if SHAPE1 in found:
            break
    # Shape 2: `grep -c` as the status-bearing command of a non-last `&&` link.
    for m_stmt, t_stmt in split_spans(SEMI_SPLIT_RE, masked, code):
        links = split_spans(AND_SPLIT_RE, m_stmt, t_stmt)
        for m_link, t_link in links[:-1]:
            if "||" in m_link:
                continue
            stages = split_spans(PIPE_SPLIT_RE, m_link, t_link)
            m_last, t_last = stages[-1]
            first_word, declared = command_word(stages[0][0])
            if declared:
                continue
            word, _ = command_word(m_last)
            if len(stages) == 1:
                word = first_word
            if word.rsplit("/", 1)[-1] == "grep" and is_grep_count(
                    re.findall(r"[^\s()]+", args_of(t_last, "grep"))):
                found.append(SHAPE2)
                break
        if SHAPE2 in found:
            break
    return found


def suppression(line):
    """None (no note), True (valid note), or False (note with a too-short reason)."""
    texts = list(line["raws"])
    if line["above"].lstrip().startswith("#"):
        texts.append(line["above"])
    verdict = None
    for t in texts:
        m = SUPPRESS_RE.search(t)
        if m:
            if len(m.group("reason").strip()) >= MIN_REASON:
                return True
            verdict = False
    return verdict


# ── scope ───────────────────────────────────────────────────────────────────────
def tracked_files(root):
    r = subprocess.run(["git", "-C", root, "ls-files", "-z", "--"] + PATHSPECS,
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise CannotLook("git ls-files failed in %s: %s" % (root, r.stderr.strip()))
    out = []
    for p in r.stdout.split("\0"):
        if not p:
            continue
        if p.startswith(".husky/") and "/" in p[len(".husky/"):]:
            continue  # .husky/_/ is husky's own generated shim dir
        out.append(p)
    return sorted(set(out))


def run_blocks(lines):
    """One list of physical (lineno, text) per `run:` value in a workflow file."""
    out = []
    i = 0
    while i < len(lines):
        m = RUN_RE.match(lines[i])
        if not m or lines[i].lstrip().startswith("#"):
            i += 1
            continue
        rest = m.group("rest").strip()
        key_col = len(m.group("indent")) + len(m.group("dash") or "")
        if rest and not BLOCK_IND_RE.match(rest):
            out.append([(i + 1, rest)])
            i += 1
            continue
        j = i + 1
        block = []
        while j < len(lines):
            ln = lines[j]
            if ln.strip() and len(ln) - len(ln.lstrip(" ")) <= key_col:
                break
            block.append((j + 1, ln))
            j += 1
        out.append(block)
        i = j
    return out


def scan(root):
    files = tracked_files(root)
    if not files:
        raise CannotLook("empty scope: git ls-files matched no file for %s in %s"
                         % (" ".join(PATHSPECS), root))
    hits, logical = [], 0
    stats = {"heredoc_lines": 0, "unterminated": []}
    for rel in files:
        path = os.path.join(root, rel)
        try:
            text = open(path, encoding="utf-8", errors="replace").read()
        except OSError as e:
            raise CannotLook("cannot read %s: %s" % (rel, e))
        lines = text.splitlines()
        if rel.startswith(".github/workflows/"):
            units = run_blocks(lines)
        else:
            units = [[(k + 1, ln) for k, ln in enumerate(lines)]]
        for line in [ln for u in units for ln in logical_lines(u, rel, stats)]:
            logical += 1
            found = shapes_of(line["code"], line["masked"])
            if found:
                key = "%s\t%s" % (rel, " ".join(line["code"].split()))
                hits.append({"rel": rel, "lineno": line["lineno"], "shapes": found,
                             "key": key, "sup": suppression(line)})
    return files, logical, hits, stats


def read_baseline(path):
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError as e:
        raise CannotLook("cannot read baseline %s: %s (run with --update to create it)" % (path, e))
    return collections.Counter(ln for ln in lines if ln.strip() and not ln.startswith("#"))


def run(args):
    root = os.path.abspath(args.root)
    baseline_path = args.baseline or os.path.join(root, BASELINE_REL)
    files, logical, hits, stats = scan(root)
    active = [h for h in hits if h["sup"] is not True]
    suppressed = len(hits) - len(active)

    if args.update:
        keys = sorted(h["key"] for h in active)
        with open(baseline_path, "w", encoding="utf-8") as f:
            f.write("# Frozen swallowed-failure hits (check-script-swallowed-failure.py, backlog 275).\n"
                    "# path<TAB>whitespace-collapsed line. Regenerate: --update. Shrink it; never grow it.\n")
            for k in keys:
                f.write(k + "\n")
        print("baseline rewritten: %s (%d entries)" % (baseline_path, len(keys)))
        return 0

    baseline = read_baseline(baseline_path)
    remaining = collections.Counter(baseline)
    new = []
    for h in active:
        if remaining[h["key"]] > 0:
            remaining[h["key"]] -= 1
        else:
            new.append(h)

    print("== Swallowed-failure scan (script interiors) ==")
    print("  files scanned: %d, logical lines: %d, heredoc lines skipped: %d, raw hits: %d, "
          "suppressed: %d, baseline entries: %d, new: %d"
          % (len(files), logical, stats["heredoc_lines"], len(hits), suppressed,
             sum(baseline.values()), len(new)))
    if stats["unterminated"]:
        print("  `<<TAG` without a terminator line, scanned as code: %s"
              % ", ".join(stats["unterminated"]))
    for key, cnt in sorted(remaining.items()):
        for _ in range(cnt):
            print("::notice::stale swallowed-failure baseline entry (fixed or moved; remove it "
                  "with --update): %s" % key.replace("\t", " :: "))
    if not new:
        print("OK: no new swallowed-failure shapes")
        return 0
    print("FAIL: %d new swallowed-failure hit(s):" % len(new))
    for h in new:
        for shape in h["shapes"]:
            note = ""
            if h["sup"] is False:
                note = " (a swallow-ok note is present but its reason is under %d chars)" % MIN_REASON
            print("  %s:%d: %s%s" % (h["rel"], h["lineno"], shape, note))
            print("    line: %s" % h["key"].split("\t", 1)[1])
            print("    fix: %s Or add `# swallow-ok: <reason, >= %d chars>` on this line or "
                  "the line above." % (FIX[shape], MIN_REASON))
    return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=DEFAULT_ROOT)
    ap.add_argument("--baseline", default=None)
    ap.add_argument("--update", action="store_true")
    args = ap.parse_args()
    try:
        return run(args)
    except CannotLook as e:
        print("ERROR (could not look): %s" % e)
        return 2
    except Exception as e:  # a crash is "did not look", never a violation
        print("ERROR (could not look): unexpected %s: %s" % (type(e).__name__, e))
        return 2


if __name__ == "__main__":
    sys.exit(main())
