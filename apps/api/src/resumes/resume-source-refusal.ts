/**
 * The refusal of a malformed or oversized source file. `message` is a resume
 * error code encoded by `encodeResumeMessage` (backlog 443), safe to store in
 * `error_message`. A plain `RangeError` from a library is not this class, so it
 * never reaches a user.
 */
export class ResumeSourceRefusal extends RangeError {}
