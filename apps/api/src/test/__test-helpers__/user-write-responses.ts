/**
 * Audit hardening §K: every non-GET handler mounted under `/api/users`, and what its answer is.
 *
 * `user-write-responses.inventory.unit.spec.ts` fails when a handler under `/api/users` is in
 * neither map, or a map names a handler that no longer exists; so a new write cannot ship
 * without a decision here. `user-write-responses.realdb.integration.spec.ts` drives every
 * `USER_WRITE_RESPONSES` entry over HTTP on real Postgres and compares the answer with the
 * shared schema and with the same caller's read.
 */

/**
 * - `profile`: the body is a user, `userProfileSchema` keys.
 * - `drop`: `createDropResponseSchema` (`{ user, teamId }`).
 * - `view`: `userWithPermissionsResponseSchema` (`{ user, permissions, data }`).
 */
export type UserWriteKind = 'profile' | 'drop' | 'view'

/** `Controller.method` -> the answer kind, for every handler that answers a user. */
export const USER_WRITE_RESPONSES: Record<string, UserWriteKind> = {
  'UsersController.createUser': 'profile',
  'UsersController.createDrop': 'drop',
  'UsersController.updateMe': 'profile',
  'UsersController.updateMeRequisites': 'profile',
  'UsersController.updateUser': 'profile',
  'UsersController.changeRole': 'profile',
  'UsersController.changeSalary': 'profile',
  'UsersController.setNote': 'profile',
  'UsersController.changeRequisites': 'profile',
  // A MANAGER gets `{ id, archivedAt }` only: the archived user may leave his read scope.
  'UsersController.archiveUser': 'profile',
  'UsersController.unarchiveUser': 'profile',
  'UsersController.approveSeniorShareChange': 'view',
  'UsersController.rejectSeniorShareChange': 'view',
  'UsersController.cancelSeniorShareChange': 'view',
}

/** `Controller.method` -> why it is not a user answer. */
export const NON_USER_WRITES: Record<string, string> = {
  'UsersController.archiveDrop': 'answers the count of archived projects',
  'UsersController.rejoinTeam': 'answers the team id',
  'UsersController.resendPersonalEmailInvite': 'answers a delivery flag',
  'UsersController.changePersonalEmail': 'answers a delivery flag',
  'ManagerShareSettingsController.setUserDefault': 'answers the id and the share percent',
  'SeniorAvailabilityController.set': 'answers the availability record',
  'UserCredentialsController.update': 'answers the credential record',
  ...Object.fromEntries(
    ['update', 'markReady', 'revert', 'reset', 'updateCustomValues'].map((m) => [
      `EmployeeContractsController.${m}`,
      'answers the employee contract',
    ]),
  ),
  ...Object.fromEntries(
    [
      'confirm',
      'editStaged',
      'ingestText',
      'regenerateStaged',
      'remove',
      'submit',
      'update',
      'updateFacts',
      'updateHeader',
      'updateLayout',
      'updateTemplate',
      'uploadSource',
    ].map((m) => [`SeniorResumesController.${m}`, 'answers the resume']),
  ),
}
