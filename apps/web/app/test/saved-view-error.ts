/** The answer to a user write that is saved but could not be shown, and its uk catalog text (#1880). */
export const SAVED_VIEW_ERROR = {
  response: {
    status: 500,
    data: {
      statusCode: 500,
      code: 'USER_SAVED_VIEW_UNAVAILABLE',
      message: 'server fallback text',
    },
  },
}
export const SAVED_VIEW_TEXT =
  // eslint-disable-next-line lingui/no-unlocalized-strings -- the catalog text a test expects, not UI copy
  'Зміни збережено, але оновлені дані не вдалося показати. Оновіть сторінку.'
