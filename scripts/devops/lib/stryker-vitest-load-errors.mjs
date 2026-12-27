/**
 * The Stryker vitest runner, plus two things it leaves out.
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

function complete(runner) {
  const run = runner.run.bind(runner)
  runner.run = async (...args) => {
    for (const project of runner.ctx.projects) project.config.retry = 1
    const result = await run(...args)
    result.tests?.push(...loadFailures(runner.ctx.state.getFiles()))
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
