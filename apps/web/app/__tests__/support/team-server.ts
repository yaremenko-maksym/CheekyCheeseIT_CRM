/**
 * The small server of the teams screen: a write changes what the next read says. It imports nothing
 * of the app: a test mocks `@/lib/axios` with `http`, and a factory that waits for a module that
 * itself waits for `@/lib/axios` never ends, without any test timeout.
 */
import type { Role, TeamDto } from '@crm/shared'

export const T0 = '2026-01-14T10:00:00.000Z'

export const person = (id: string, role: Role, displayName: string) => ({
  id: `m-${id}`,
  userId: id,
  role,
  displayName,
  email: `${id}@example.com`,
  avatarUrl: null,
  avatarDocumentId: null,
  techStack: null,
  technicalRoles: [],
  joinedAt: T0,
  leftAt: null,
})

export const ALPHA = {
  id: 'alpha',
  name: 'Альфа',
  type: 'SENIOR',
  notes: 'Щопонеділка о 10:00',
  seniorSharePercentOverride: 30,
  createdAt: T0,
  updatedAt: T0,
  archivedAt: null,
  members: [
    person('oleksii', 'SENIOR', 'Олексій Коваленко'),
    person('oksana', 'HR', 'Оксана Бойко'),
    person('taras', 'HR', 'Тарас Мельничук'),
    person('ihor', 'JUNIOR', 'Ігор Сидоренко'),
  ],
} as unknown as TeamDto
export const BETA = {
  ...ALPHA,
  id: 'beta',
  name: 'Бета',
  type: 'DROP',
  notes: null,
  seniorSharePercentOverride: null,
  members: [
    person('denys', 'DROP', 'Денис Мороз'),
    person('yuliia', 'SENIOR', 'Юлія Гнатюк'),
    person('oksana', 'HR', 'Оксана Бойко'),
  ],
} as unknown as TeamDto

const USERS = [
  person('oleksii', 'SENIOR', 'Олексій Коваленко'),
  person('oksana', 'HR', 'Оксана Бойко'),
  person('roman', 'SENIOR', 'Роман Шевчук'),
  person('sofiia', 'JUNIOR', 'Софія Ткаченко'),
  person('marta', 'HR', 'Марта Гай'),
].map((user) => ({ ...user, id: user.userId }))

const PROJECTS = [
  {
    id: 'p1',
    name: 'Портал для клієнтів',
    companyName: 'Приклад Логістика',
    archivedAt: null,
    seniorId: 'oleksii',
    dropId: null,
    logoDocumentId: null,
    logoExternalUrl: null,
    members: [{ userId: 'ihor', role: 'JUNIOR', leftAt: null }],
  },
]

/** What the server has; a test may replace any of it. A thrown value is the answer too. */
export const server = {
  teams: [] as TeamDto[],
  users: USERS as unknown[],
  projects: PROJECTS as unknown[],
  /** By «METHOD /path»: what this request does instead of its usual answer. */
  answers: {} as Record<string, () => unknown>,
}
export const calls: { method: string; url: string; body?: unknown }[] = []
export const writes = () => calls.filter(({ method }) => method !== 'GET')
export const reads = (url: string) =>
  calls.filter((call) => call.method === 'GET' && call.url === url).length

export const httpError = (status: number, data: unknown = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } })
/** The request was sent and nothing came back. */
export const noAnswer = () => Object.assign(new Error('Network Error'), { isAxiosError: true })

function usual(method: string, url: string, body: unknown): unknown {
  const [, root, id, part, userId] = url.split('/')
  if (url === '/projects') return server.projects
  if (url === '/users') return server.users
  if (root === 'teams' && !id) return server.teams
  if (root?.startsWith('teams?')) return server.teams
  const team = server.teams.find((one) => one.id === id)
  if (!team) throw httpError(404)
  const change = (patch: Partial<TeamDto>) => {
    server.teams = server.teams.map((one) => (one.id === id ? { ...one, ...patch } : one))
    return {}
  }
  if (method === 'PATCH') return change(body as Partial<TeamDto>)
  if (part === 'archive-impact') return { type: 'team', teamType: team.type, teamName: team.name }
  if (method === 'DELETE' && part === 'members')
    return change({ members: team.members.filter((m) => m.userId !== userId) })
  if (method === 'POST' && part === 'members') {
    const added = USERS.find((user) => user.id === (body as { userId: string }).userId)!
    return change({ members: [...team.members, { ...added, id: `m-${added.id}` }] as never })
  }
  if (method === 'POST' && part === 'rotate-senior') {
    const next = USERS.find((user) => user.id === (body as { newSeniorId: string }).newSeniorId)!
    const others = team.members.filter((m) => m.role !== 'SENIOR')
    return change({ members: [...others, { ...next, id: `m-${next.id}` }] as never })
  }
  if (method === 'POST' && part === 'unarchive') return change({ archivedAt: null })
  return team
}

async function answer(method: string, url: string, body?: unknown) {
  calls.push({ method, url, ...(body !== undefined && { body }) })
  // No answer comes in the task of its request: the page had time to draw and to move the focus.
  await new Promise((resolve) => setTimeout(resolve))
  const special = server.answers[`${method} ${url}`]
  return { data: await (special ? special() : usual(method, url, body)) }
}
export const http = {
  get: (url: string) => answer('GET', url),
  delete: (url: string) => answer('DELETE', url),
  patch: (url: string, body: unknown) => answer('PATCH', url, body),
  post: (url: string, body?: unknown) => answer('POST', url, body),
}

export function resetServer() {
  calls.length = 0
  server.teams = [ALPHA, BETA]
  server.users = USERS
  server.projects = PROJECTS
  server.answers = {}
}
