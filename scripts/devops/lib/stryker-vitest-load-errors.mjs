/**
 * The Stryker vitest runner, plus three things it leaves out.
 *
 * 1. A spec file that cannot be loaded.
 *
 * A mutant such as `z.discriminatedUnion('', …)` makes the mutated module throw while it is imported.
 * Every spec that imports it then fails before it registers a test. The runner reports tests only, so
 * it answers "0 tests, none failed", Stryker writes Survived with `testsCompleted: 0`, and the gate
 * calls a mutant that broke every spec "NOT VERIFIED". Here such a spec file is one failed test.
 *
 * It is one in the initial run too: a file that does not load without a mutant proves nothing about
 * mutants, so the run has to stop there instead of counting that file as a kill for each of them.
 *
 * 2. A second try for a failed test.
 *
 * Instrumented code on a shared runner is slow enough to miss a test's own time limit now and then.
 * Once in the initial run, that ends the whole sweep; once in a mutant's run, it is a kill that no
 * assertion made.
 *
 * 3. The nearest spec first.
 *
 * A mutant in code that runs at import (a constant, a schema, a table) is tried against every spec
 * that imports the file, and the run stops at the first failed test. Vitest starts with the longest
 * spec, so the module's own one came after hundreds of tests that prove nothing about it: in the api
 * night of 2026-12-23 such mutants were 15% of the total and 89% of all test cases run. So the
 * module's own spec runs first, then the one that ended the previous run for this file, then the
 * rest by distance. The order decides only how soon a kill is found: a mutant that no test notices
 * still runs all of them.
 */
import {
  strykerPlugins as vitestPlugins,
  strykerValidationSchema,
} from '../../../node_modules/@stryker-mutator/vitest-runner/dist/src/index.js'

/** One failed test (Stryker's `TestStatus.Failed` is 1) per file that failed before it had a test. */
function loadFailures(files) {
  return files
    .filter((file) => file.tasks.length === 0 && file.result?.errors?.length)
    .map((file) => ({
      id: file.filepath,
      name: `${file.filepath} can be loaded`,
      timeSpentMs: 0,
      status: 1,
      failureMessage: file.result.errors[0].message,
    }))
}

/** 0 for the module's own spec, then the number of folders between the two files, plus one. */
function distance(spec, mutated) {
  const from = mutated.split('/')
  const to = spec.split('/')
  const name = from.pop().replace(/\.[^.]+$/, '')
  if (to.pop().startsWith(`${name}.`) && to.join('/') === from.join('/')) return 0
  let shared = 0
  while (shared < from.length && from[shared] === to[shared]) shared++
  return 1 + from.length + to.length - 2 * shared
}

/** `state`: the file the run is about, and per file the spec that ended its last run. */
function nearestFirst(Sequencer, state) {
  return class extends Sequencer {
    async sort(specs) {
      const sorted = await super.sort(specs)
      if (!state.mutated) return sorted
      const rank = ({ moduleId }) => {
        const far = distance(moduleId, state.mutated)
        return far && moduleId === state.killers.get(state.mutated) ? 0.5 : far
      }
      return sorted.sort((a, b) => rank(a) - rank(b))
    }
  }
}

function complete(runner) {
  const state = { mutated: undefined, killers: new Map() }
  const init = runner.init.bind(runner)
  runner.init = async () => {
    await init()
    const { sequence } = runner.ctx.config
    sequence.sequencer = nearestFirst(sequence.sequencer, state)
  }
  const run = runner.run.bind(runner)
  runner.run = async (options) => {
    for (const project of runner.ctx.projects) project.config.retry = 1
    // The initial run passes every mutated file, a mutant's run only its own.
    const [mutated, ...others] = options.relatedFiles ?? []
    state.mutated = others.length ? undefined : mutated?.replaceAll('\\', '/')
    const result = await run(options)
    const files = runner.ctx.state.getFiles()
    const failed = files.find((file) => file.result?.state === 'fail')
    if (failed) state.killers.set(state.mutated, failed.filepath)
    result.tests?.push(...loadFailures(files))
    return result
  }
  return runner
}

export const strykerPlugins = vitestPlugins.map((plugin) => {
  const factory = (injector) => complete(plugin.factory(injector))
  factory.inject = plugin.factory.inject
  return { ...plugin, factory }
})
export { strykerValidationSchema }
