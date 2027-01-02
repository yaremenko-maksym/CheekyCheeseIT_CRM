/** Runs the mutation gate on the project's Node, or refuses. */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fail, REPO_ROOT } from './mutation-common.mjs'

/**
 * Pin the runtime BEFORE anything else (2026-10-17 follow-up to PR #1016).
 *
 * The gate drives Stryker over the vitest specs, and the shared i18n specs only run on
 * the project's Node (.nvmrc major + engines.node minimum): on Node 20 the compiled
 * catalog fails to load with "Cannot use import statement outside a module". The
 * harness hook pre:bash:mutation-gate runs `node mutation-gate.mjs --changed` on the
 * SHELL's node BEFORE git starts husky, so .husky/pre-push's pin never gets a chance;
 * the old outcome was an unmutated dry run that was red for a reason unrelated to the
 * diff, reported as "the suite itself is red" and downgraded to a SKIP.
 *
 * The rule lives in scripts/devops/lib/ensure-node.sh (ONE implementation, shared with
 * .husky/pre-push). This probes it with the RUNNING node first on PATH, so it judges
 * the node actually executing this file:
 *   - acceptable            -> action 'continue';
 *   - a satisfying nvm node -> action 'reexec' (node + the PATH to run it with);
 *   - none / undeterminable -> action 'refuse', message = the lib's own explanation
 *     (names the version found and the version required). Exit 2, the gate's existing
 *     "could not run" contract -- never a silent run on the wrong runtime.
 *
 * Pure of process-level side effects (no exit, no re-exec) so it is testable by import;
 * pinNodeOrExit() below is the single entry-point caller.
 */
export function resolveNodePin({
  execPath = process.execPath,
  env = process.env,
  cwd = REPO_ROOT,
} = {}) {
  const lib = fileURLToPath(new URL('./ensure-node.sh', import.meta.url))
  const probe = spawnSync(
    'sh',
    [
      '-c',
      // Git Bash prints /c/x paths, which a native Windows node can neither compare nor spawn.
      '. "$1" && ensure_node && n=$(command -v node) && ' +
        'if command -v cygpath >/dev/null 2>&1; then cygpath -w "$n" && cygpath -wp "$PATH"; ' +
        'else printf "%s\\n" "$n" "$PATH"; fi',
      'sh',
      lib,
    ],
    {
      cwd,
      encoding: 'utf8',
      env: {
        ...env,
        PATH: `${path.dirname(execPath)}${path.delimiter}${env.PATH ?? ''}`,
        ENSURE_NODE_TAG: 'mutation-gate',
      },
    },
  )
  const notice = probe.stderr ?? ''
  if (probe.error || probe.status !== 0) {
    return {
      action: 'refuse',
      message: (notice.trim() || String(probe.error ?? `probe exited ${probe.status}`))
        .replace(/^mutation-gate: /gm, '')
        .trim(),
    }
  }
  let [nodePath, pinnedPath] = (probe.stdout ?? '').split('\n').filter(Boolean)
  if (!nodePath || !pinnedPath) {
    return { action: 'refuse', message: 'node pin probe returned no node path' }
  }
  nodePath = withExe(process.platform, nodePath, existsSync)
  if (samePath(nodePath, execPath)) return { action: 'continue', notice }
  return { action: 'reexec', node: nodePath, path: pinnedPath, notice }
}

/** win32: `command -v node` has no extension; spawn the node.exe beside it when it exists. */
export function withExe(platform, nodePath, exists) {
  if (platform !== 'win32' || /\.exe$/i.test(nodePath)) return nodePath
  return exists(`${nodePath}.exe`) ? `${nodePath}.exe` : nodePath
}

/** Same executable? win32 paths are case-insensitive and `node` may stand for `node.exe`. */
export function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    let r = p
    try {
      r = realpathSync(p)
    } catch {
      /* not on disk: compare as given */
    }
    return platform === 'win32' ? r.replace(/\.exe$/i, '').toLowerCase() : r
  }
  return norm(a) === norm(b)
}

/**
 * Returns 'continue' when this process may go on to main(); returns 'reexec' when a
 * child under the pinned node has taken over (the parent must NOT run main() -- the
 * child's exit code becomes the parent's); exits 2 (fail) when no acceptable node exists.
 *
 * MUTATION_GATE_NODE_PINNED=1 marks "this process was already re-executed under the
 * node the lib chose". It is NOT a bypass: the running node is still judged, and the
 * only accepted answer is 'continue'. A preset variable on a wrong Node (or a child
 * that somehow still runs on one) therefore refuses, with the reason, instead of either
 * running unpinned or re-executing forever.
 *
 * Re-exec details, each deliberate:
 *   - async spawn (not spawnSync) so SIGTERM and SIGHUP reach the child. A parent killed
 *     with one of those no longer orphans a Node 22 Stryker run. SIGINT is deliberately
 *     NOT forwarded: parent and child share a process group, so a terminal Ctrl-C already
 *     reaches the child, and forwarding it as well delivers it TWICE (a second SIGINT is
 *     a force-quit to many tools). The parent keeps a no-op SIGINT handler so it stays
 *     alive to relay the child's exit code. Residual: a SIGINT sent to the parent's pid
 *     ALONE (`kill -INT <pid>`, no group) does not reach the child; detaching the child
 *     into its own group would fix that but costs it its controlling terminal (POSIX
 *     detached == setsid), a larger behaviour change than this gate should make.
 *     SIGKILL cannot be intercepted by any process; that residual case is the harness's
 *     process-group cleanup, not something this file can close.
 *   - process.execArgv is forwarded, so `node --max-old-space-size=... mutation-gate.mjs`
 *     keeps its flags under the pinned node.
 *   - a spawn failure or a signal-killed child is reported by name and exits 2 (the
 *     gate's "could not run" contract), never a bare exit with no message.
 */
export function pinNodeOrExit(opts = {}) {
  const env = opts.env ?? process.env
  const pin = resolveNodePin(opts)
  if (env.MUTATION_GATE_NODE_PINNED === '1') {
    if (pin.action === 'continue') return 'continue'
    if (pin.action === 'reexec') {
      const found = (pin.notice ?? '').replace(/^mutation-gate: /gm, '').split('\n')[0]
      fail(
        `MUTATION_GATE_NODE_PINNED=1 is set but the running node is not acceptable (${found}); ` +
          'refusing instead of re-executing again.',
      )
    }
    fail(pin.message)
  }
  if (pin.action === 'refuse') fail(pin.message)
  if (pin.notice) process.stderr.write(pin.notice)
  if (pin.action === 'continue') return 'continue'

  // The handlers go in BEFORE spawn: the child can signal us the moment it exists, and a
  // signal landing between spawn() and a later process.on() takes the default action --
  // the parent dies silently and orphans the child. A handler runs on the event loop,
  // after this function returns, so `child` is always assigned by then.
  let child
  // SIGINT: see the docblock -- the shared process group already delivers a terminal
  // Ctrl-C to the child, so only stay alive here (default action would kill the parent
  // and lose the child's exit code).
  process.on('SIGINT', () => {})
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig))
  child = spawn(pin.node, [...process.execArgv, process.argv[1], ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...env, PATH: pin.path, MUTATION_GATE_NODE_PINNED: '1' },
  })
  child.on('error', (err) => fail(`could not start ${pin.node}: ${err.message}`))
  child.on('exit', (code, signal) => {
    if (signal) fail(`${pin.node} was terminated by ${signal}`)
    process.exit(code ?? 2)
  })
  return 'reexec'
}
