/**
 * Can this machine start the resume sandbox? It is `/bin/sh` with `ulimit`, as on the Linux
 * production image. Native Windows has neither, and the parser never runs without its limits,
 * so only the cases that start a real sandboxed process skip there: `it.skipIf(!REAL_SANDBOX)`.
 * `real-sandbox.spec.ts` keeps the switch on everywhere else, CI included.
 */
export const REAL_SANDBOX = process.platform !== 'win32'
