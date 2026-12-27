"""
The workflows and local actions, read with a YAML parser: `compose` and `mappings` for any
step, `read_all` for the steps that use an `appleboy/*` action. Shared by the three
check-ssh-action-*.py guards and check-actions-pinned-sha.py.

Each guard used to walk the lines by itself. The walk missed a one-line `{ ... }` step and,
for appleboy, a `with:` above `uses:`; and it refused a legal step that starts with `- uses:`
and a line that only names the action in a script or a step name.

PyYAML comes with the system Python of the GitHub-hosted Ubuntu runner. Where it is missing
the import below fails and the guard is red: a guard that cannot read must not pass.
"""

import os
import re
from collections import namedtuple

try:
    import yaml
except ImportError:
    raise SystemExit("ERROR: PyYAML is missing, so no workflow can be read: python3 -m pip install pyyaml")

LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
ACTION_RE = re.compile(r"^(appleboy/[^@\s]+)@(\S.*)$", re.IGNORECASE)
# The release of a commit SHA pin is the first word of the comment behind it.
TAG_COMMENT_RE = re.compile(r"""^['"]?\s*,?\s+#\s*(\S+)""")
# The owner in any other place: `docker://appleboy/x`, `ghcr.io/appleboy/x`; not `not-appleboy/x`.
OWNER_RE = re.compile(r"(?<![\w-])appleboy/", re.IGNORECASE)
# Any other value can start the image or the program (`appleboy/drone-ssh`), which connects like
# the action does. So a value that names the owner is refused. Only text is not: the action in a
# `name:`, a comment line, an `echo` that is a whole line and writes to the log.
NAME_TEXT_RE = re.compile(r"(?<![\w/:.-])appleboy/(?:ssh|scp)-action(?![\w/:.-])", re.IGNORECASE)
OTHER_TEXT_RE = re.compile(r"^\s*(?:#.*|echo\s[^;|&<>$`\\]*)$", re.MULTILINE)

# `inputs`: lower-cased name (GitHub ignores the case) -> (value as the runner passes it, line).
Step = namedtuple("Step", "line action version tag_comment inputs")


def yaml_files(repo_root):
    """The workflows (one directory) and the local actions (a tree)."""
    workflows = os.path.join(repo_root, ".github", "workflows")
    found = [os.path.join(workflows, n) for n in os.listdir(workflows)] if os.path.isdir(workflows) else []
    for folder, _dirs, names in os.walk(os.path.join(repo_root, ".github", "actions")):
        found.extend(os.path.join(folder, n) for n in names)
    return sorted(p for p in found if p.endswith((".yml", ".yaml")))


def compose(path):
    """(root node, lines) of one file."""
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    try:
        return yaml.compose(text, Loader=LOADER), text.split("\n")
    except yaml.YAMLError as e:
        raise SystemExit("ERROR: {} is not YAML this guard can read: {}".format(path, e))


def mappings(node):
    if isinstance(node, yaml.MappingNode):
        yield node
        for _key, value in node.value:
            yield from mappings(value)
    elif isinstance(node, yaml.SequenceNode):
        for item in node.value:
            yield from mappings(item)


def scalars(node):
    """The scalar, or the scalars of a list at any depth."""
    if isinstance(node, yaml.ScalarNode):
        yield node
    elif isinstance(node, yaml.SequenceNode):
        for item in node.value:
            yield from scalars(item)


def read_steps(path):
    """(steps, unreadable): `unreadable` is [(line, text)] for a use of appleboy that is not
    `uses: appleboy/<action>@<version>` with a plain map of inputs. A guard must refuse those."""
    root, lines = compose(path)
    steps, unreadable = [], []
    for mapping in mappings(root):
        keys = {k.value: v for k, v in mapping.value if isinstance(k, yaml.ScalarNode)}
        for name, value in keys.items():
            if name == "uses" and isinstance(value, yaml.ScalarNode):
                continue
            text_re = NAME_TEXT_RE if name == "name" else OTHER_TEXT_RE
            for node in scalars(value):
                if OWNER_RE.search(text_re.sub("", node.value)):
                    unreadable.append((node.start_mark.line + 1, "`{}:` names an appleboy image or program".format(name)))
        node = keys.get("uses")
        if not isinstance(node, yaml.ScalarNode) or not OWNER_RE.search(node.value):
            continue
        line = node.start_mark.line + 1
        m = ACTION_RE.match(node.value.strip())
        with_ = keys.get("with")
        empty = with_ is None or (isinstance(with_, yaml.ScalarNode) and not with_.value)
        plain = isinstance(with_, yaml.MappingNode) and all(
            isinstance(n, yaml.ScalarNode) for pair in with_.value for n in pair
        )
        if not m or not (empty or plain):
            unreadable.append((line, "uses: {}".format(node.value.strip())))
            continue
        comment = TAG_COMMENT_RE.match(lines[node.end_mark.line][node.end_mark.column :])
        steps.append(
            Step(
                line,
                m.group(1).lower(),
                m.group(2),
                comment.group(1) if comment else None,
                {} if empty else {k.value.lower(): (v.value, k.start_mark.line + 1) for k, v in with_.value},
            )
        )
    return steps, unreadable


def read_all(repo_root):
    """(number of files, [(relpath, Step)], [(relpath, line, text)]) for the whole repo."""
    files = yaml_files(repo_root)
    steps, unreadable = [], []
    for path in files:
        rel = os.path.relpath(path, repo_root)
        found, unread = read_steps(path)
        steps.extend((rel, s) for s in found)
        unreadable.extend((rel, line, text) for line, text in unread)
    return len(files), steps, unreadable


def refuse_unreadable(unreadable):
    """An unread step is an unchecked step, so it is an error, not a skip."""
    if unreadable:
        raise SystemExit(
            "ERROR: appleboy in a form this guard cannot read. Write it as a step with\n"
            "`uses: appleboy/<action>@<version>` and a plain `with:` map:\n"
            + "\n".join("  {}:{} {}".format(rel, line, text[:120]) for rel, line, text in unreadable)
        )
