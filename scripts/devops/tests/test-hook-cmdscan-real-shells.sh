#!/usr/bin/env bash
# test-hook-cmdscan-real-shells.sh — cmdscan sees the code that the real shells run
# (backlog 250, gap 3). Every other hook test compares text with text. Here each installed
# shell runs `<shell> <flags> '<payload>'`; the payload only prints a word. When the word was
# printed, cmdscan must have read the payload as a command of its own.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WORK="$(guard_test_workspace)"
trap 'rm -rf "$WORK"' EXIT
cat >"$WORK/compare.py" <<'PY'
import os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, sys.argv[1])
import cmdscan

if "--no-plus-c" in sys.argv:  # the control: the reading this test found wrong
    cmdscan._is_code_flag = lambda tok: tok.startswith("-") and "c" in tok[1:]
if "--first-paren" in sys.argv:  # the control: a `$(` that ends at the first `)`
    cmdscan._paren_end = lambda text, i, *_, **__: text.find(")", i) if ")" in text[i:] else None

FLAGS = [
    "-c", "+c", "+ec", "-ec", "-ce", "-e -c", "-c -e", "-c +e", "-c --", "-c -", "+e -c", "-o errexit -c",
    "+o errexit -c", "-eo errexit -c", "-co errexit", "-c -o errexit", "-euxc", "-l -c", "-lc", "-s -c", "-cs",
    "-O extglob -c", "--norc -c", "--rcfile /dev/null -c", "--posix -c", "--login -c", "--emulate sh -c", "-p -c", "-fc",
]
PAYLOADS = [
    r"ec\ho RAN", "e''cho RAN", "'echo' RAN", '"echo" RAN', "$'echo' RAN", r"$'\145cho' RAN", "true;echo RAN",
    "true\necho RAN", "e\\\ncho RAN", "{ echo RAN; }", "(echo RAN)", "! echo RAN", "x=1 echo RAN", "command echo RAN",
    "exec echo RAN", "eval 'echo RAN'", "builtin echo RAN", "true&&echo RAN", "true|echo RAN", "if :; then echo RAN; fi",
    "case a in a) echo RAN;; esac", "for i in 1; do echo RAN; done", "f() { echo RAN; }; f", ">/dev/stdout echo RAN",
    "noglob echo RAN", "repeat 1 echo RAN", "e${x}cho RAN", "$(echo echo) RAN", "`echo echo` RAN",
]

# Where a `$( )` ends and which quotes hide it. `zqx` is no program: a shell that runs it says "not found".
TEXTS = [
    "((zqx))", "((zqx -rf /etc))", "((i++ ; zqx ${#a}))",
    "((cat <<E))\nit's\nE\nzqx", '((cat <<E))\n"\nE\nzqx', "((cat <<E))\n$(\nE\nzqx",
    '((cat <<"E"\n))\necho "$(zqx)"\nE', "((cat <<\\E\n))\necho $(zqx)\nE",
    "((cat <<E\n; zqx))\nzqx\nE\n", "((\\cat <<-E\n\"))\nzqx", "((case x in (x) cat <<-E\n))\nzqx",
    "cat <(true # )'\n) ; zqx #'", "echo $(true # )'\n) ; zqx #'", "echo \"$(true # )'\n)\" ; zqx #'",
    "echo $(cat <<E\n)'\nE\n) ; zqx #'", "echo $(cat <<'E'\n)'\nE\n) ; zqx #'", "echo $(cat <<-E\n\t)'\n\tE\n) ; zqx #'",
    "echo $(cat <<E\nx\nE) ; zqx", "echo $(cat <<E\na) ; zqx\nE\n)", "cat <(cat <<E\na) ; zqx\nE\n)",
    "echo $(cat <<E\nE) '\nE\n) ; zqx #'", "echo $(echo ')' ) ; zqx #'", "echo $(echo $'a\\')' ) ; zqx #'",
    "echo $(echo $$'a\\') ; zqx #'", 'echo $(echo "$(echo ")")" \')\' ) ; zqx #\'', "echo $(echo ${#a} $# ')' ) ; zqx #'",
    "echo $((1 <<2\n)) ; zqx", 'echo "$(case x in x) zqx;; esac)"', 'echo "$(case x in (x) echo a; zqx;; esac)"',
    'echo "$(echo do case x)" ; zqx ; echo "esac )"', "echo $(( $(zqx) + 1 ))", 'echo "it\'s $(zqx) it\'s"',
    'echo "it\'s `zqx` it\'s"', "cat <<E\nit's $(zqx) it's\nE", "cat <<E\nE) '\n$(zqx)\nE",
    "echo a # 5\" x\necho \"it's $(zqx) it's\"",
    'echo $( # a) b"\nzqx)', 'cat <<E\n`"\nE\nzqx', 'cat <<E\n$( "\nE\nzqx', "cat <(cat <<E\n)'\n) ; zqx #'",
    '(( 1" )); zqx', "(( 1' )); zqx", 'echo $[ 1" ]; zqx', "(( a['$(zqx)'] ))", "echo $(( a['$(zqx)'] ))",
    "((1 <<E))\nzqx\nE", "((zqx) ; (zqx))", "((1)) && zqx", "for ((i=0;i<1;i++)) do zqx; done",
]


def seen(cmd):
    sc = cmdscan.scan(cmd)
    return sc.truncated or any(g.name == "echo" or g.dynamic or not g.confident for g in sc.segments[1:])


def ran(cmd):
    r = subprocess.run(["bash", "-c", cmd], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    return "RAN" in r.stdout.split("\n")


shells = [s for s in ("bash", "sh", "dash", "ksh", "zsh") if shutil.which(s)]
cmds = []
for sh in shells:
    for flags, payload in [(f, "echo RAN") for f in FLAGS] + [("-c", p) for p in PAYLOADS]:
        cmds.append("%s %s '%s'" % (sh, flags, payload.replace("'", "'\\''")))
with ThreadPoolExecutor(min(8, os.cpu_count() or 2)) as pool:
    executed = [c for c, r in zip(cmds, pool.map(ran, cmds)) if r]
texts = [(sh, t) for t in TEXTS for sh in shells]


def ran_text(args):
    r = subprocess.run([args[0], "-c", args[1]], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                       errors="replace", timeout=30)
    return any("zqx" in line and "not found" in line for line in r.stderr.split("\n"))


with ThreadPoolExecutor(min(8, os.cpu_count() or 2)) as pool:
    executed_texts = [t for (_sh, t), r in zip(texts, pool.map(ran_text, texts)) if r]
if len(set(executed_texts)) < 20:
    sys.exit("too few texts ran: this compared nothing")
blind = [c for c in executed if not seen(c)] + [
    t for t in dict.fromkeys(executed_texts)
    if not cmdscan.scan(t).truncated and all(g.name != "zqx" for g in cmdscan.scan(t).segments)]
for c in blind:
    print("NOT READ: %r" % c)
print("shells: %s; %d commands, %d ran their payload, %d not read" % (" ".join(shells), len(cmds) + len(texts), len(executed) + len(executed_texts), len(blind)))
if len(executed) < 40 * len(shells):
    sys.exit("too few payloads ran: this compared nothing")
sys.exit(1 if blind else 0)
PY

LIB="$REPO_ROOT/.claude/hooks/lib"
assert_green "every payload a real shell runs is read as code" --contains ', 0 not read' \
  -- python3 "$WORK/compare.py" "$LIB"
assert_red "the control: without the plus form, the comparison names it" --contains "NOT READ: \"bash +c 'echo RAN'\"" \
  -- python3 "$WORK/compare.py" "$LIB" --no-plus-c
assert_red "the control: with the first paren as the end, the comparison names it" --contains 'echo "$(case x in x) zqx' \
  -- python3 "$WORK/compare.py" "$LIB" --first-paren

guard_test_summary "test-hook-cmdscan-real-shells.sh"
