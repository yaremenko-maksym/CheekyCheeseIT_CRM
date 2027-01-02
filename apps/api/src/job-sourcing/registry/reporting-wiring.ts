import type { JobSourceType } from '@crm/shared'
import type { ValidatedSourceConfig } from '../providers/reporting-provider'
import { ARBEITNOW_ADAPTER_VERSION } from '../providers/sources/arbeitnow.provider'
import { ASHBY_ADAPTER_VERSION } from '../providers/sources/ashby.provider'
import { djinniSpec } from '../providers/sources/djinni.provider'
import { euRemoteJobsSpec } from '../providers/sources/euremotejobs.provider'
import { GREENHOUSE_ADAPTER_VERSION } from '../providers/sources/greenhouse.provider'
import { HIMALAYAS_ADAPTER_VERSION } from '../providers/sources/himalayas.provider'
import { HN_ADAPTER_VERSION } from '../providers/sources/hn-hiring.provider'
import { JOBGETHER_ADAPTER_VERSION } from '../providers/sources/jobgether.provider'
import { JOBICY_ADAPTER_VERSION } from '../providers/sources/jobicy.provider'
import { JOOBLE_ADAPTER_VERSION } from '../providers/sources/jooble.provider'
import { REED_ADAPTER_VERSION } from '../providers/sources/reed.provider'
import { ADZUNA_ADAPTER_VERSION } from '../providers/sources/adzuna.provider'
import { CAREERJET_ADAPTER_VERSION } from '../providers/sources/careerjet.provider'
import { JSEARCH_ADAPTER_VERSION } from '../providers/sources/jsearch.provider'
import { LEVER_ADAPTER_VERSION, LEVER_HOSTS } from '../providers/sources/lever.provider'
import {
  NEXTLEVELJOBS_ADAPTER_VERSION,
  nextLevelJobsAllowedHosts,
} from '../providers/sources/nextleveljobs.provider'
import {
  LANDINGJOBS_ADAPTER_VERSION,
  landingJobsAllowedHosts,
} from '../providers/sources/landingjobs.provider'
import {
  JUSTJOIN_ADAPTER_VERSION,
  justJoinAllowedHosts,
} from '../providers/sources/justjoin.provider'
import { THEHUB_ADAPTER_VERSION, theHubAllowedHosts } from '../providers/sources/thehub.provider'
import {
  RELOCATEME_ADAPTER_VERSION,
  relocateMeAllowedHosts,
} from '../providers/sources/relocateme.provider'
import {
  REACTJOBS_ADAPTER_VERSION,
  reactJobsAllowedHosts,
} from '../providers/sources/reactjobs.provider'
import {
  REMOTEIO_ADAPTER_VERSION,
  remoteIoAllowedHosts,
} from '../providers/sources/remoteio.provider'
import {
  REMOTEFIRSTJOBS_ADAPTER_VERSION,
  remoteFirstJobsAllowedHosts,
} from '../providers/sources/remotefirstjobs.provider'
import {
  JOBSPRESSO_ADAPTER_VERSION,
  jobspressoAllowedHosts,
} from '../providers/sources/jobspresso.provider'
import { DICE_ADAPTER_VERSION, diceAllowedHosts } from '../providers/sources/dice.provider'
import { NOFLUFF_ADAPTER_VERSION, nofluffAllowedHosts } from '../providers/sources/nofluff.provider'
import { WORKINGNOMADS_ADAPTER_VERSION } from '../providers/sources/workingnomads.provider'
import { GERMANTECHJOBS_ADAPTER_VERSION } from '../providers/sources/germantechjobs.provider'
import { FOURDAYWEEK_ADAPTER_VERSION } from '../providers/sources/fourdayweek.provider'
import { JOBTECH_ADAPTER_VERSION } from '../providers/sources/jobtech.provider'
import { WEB3CAREER_ADAPTER_VERSION } from '../providers/sources/web3career.provider'
import { FINDWORK_ADAPTER_VERSION } from '../providers/sources/findwork.provider'
import {
  PERSONIO_ADAPTER_VERSION,
  personioAllowedHosts,
} from '../providers/sources/personio.provider'
import {
  RECRUITEE_ADAPTER_VERSION,
  recruiteeAllowedHosts,
} from '../providers/sources/recruitee.provider'
import { REMOTEOK_ADAPTER_VERSION } from '../providers/sources/remoteok.provider'
import { REMOTIVE_ADAPTER_VERSION } from '../providers/sources/remotive.provider'
import {
  SMARTRECRUITERS_ADAPTER_VERSION,
  smartrecruitersAllowedHosts,
} from '../providers/sources/smartrecruiters.provider'
import { THEIRSTACK_ADAPTER_VERSION } from '../providers/sources/theirstack.provider'
import {
  WORKABLE_ADAPTER_VERSION,
  workableAllowedHosts,
} from '../providers/sources/workable.provider'
import { wwrSpec } from '../providers/sources/wwr.provider'
import { pythonOrgSpec } from '../providers/sources/pythonorg.provider'
import { solidJobsSpec } from '../providers/sources/solidjobs.provider'
import { berlinStartupJobsSpec } from '../providers/sources/berlinstartupjobs.provider'
import { helloworldSpec } from '../providers/sources/helloworld.provider'
import {
  LARAJOBS_ADAPTER_VERSION,
  larajobsAllowedHosts,
} from '../providers/sources/larajobs.provider'
import type { ReportingWiring } from './registered-adapter'

/**
 * EACH REPORTING ADAPTER'S TRANSPORT DECLARATION (r5 Task 2.5 T6; PR #1138 SR-M-2): the version
 * stamped on its run rows and the EXACT hosts its requests may reach. The transport refuses any
 * other host, on the first request and on every redirect hop, before a byte is sent to it.
 *
 * Each host is the one the adapter's own code builds its request URLs on (its `ENDPOINT` / `HOST`
 * constant, or the exported `*AllowedHosts` of the adapters that already declared one), and
 * `reporting-wiring.spec.ts` asserts every request each adapter makes stays on its list.
 *
 * !! THIS IS DATA, NOT A REGISTRY, AND IT ACTIVATES NOTHING. `createProductionRegistry` registers
 * every type listed here with its entry; the claim also needs an activatable type and a ready
 * manifest entry. Wiring only lifts `TRANSPORT_NOT_WIRED` for a registered adapter.
 *
 * Deliberately NOT wired (no entry, so `TRANSPORT_NOT_WIRED` keeps them off):
 *  - `DOU_RSS`: the legacy contract, which does not go through this transport.
 *
 * `WORKINGNOMADS_API` was in that list while it was a blocked stub with no fetch path; task
 * sources-04 gave it a real adapter over `www.workingnomads.com/api/exposed_jobs/`, so it is wired
 * here like any other reporting type.
 */

/**
 * A tenant or regional adapter's own config field. The hosts a run may reach are built from it, so a
 * config without it is refused (the worker ends the run), never turned into an `undefined` host.
 */
function configText(config: ValidatedSourceConfig, key: 'board' | 'tld' | 'region'): string {
  const value: unknown = Reflect.get(config, key)
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`source config ${config.namespace} has no ${key}`)
  }
  return value
}

const isLeverRegion = (region: string): region is keyof typeof LEVER_HOSTS =>
  Object.hasOwn(LEVER_HOSTS, region)

function leverHost(config: ValidatedSourceConfig): string {
  const region = configText(config, 'region')
  if (!isLeverRegion(region)) throw new TypeError(`unknown Lever region ${region}`)
  return LEVER_HOSTS[region]
}

export const REPORTING_WIRING: Readonly<Partial<Record<JobSourceType, ReportingWiring>>> =
  Object.freeze({
    ARBEITNOW_API: {
      adapterVersion: ARBEITNOW_ADAPTER_VERSION,
      allowedHosts: ['www.arbeitnow.com'],
    },
    ASHBY_ATS: { adapterVersion: ASHBY_ADAPTER_VERSION, allowedHosts: ['api.ashbyhq.com'] },
    DJINNI_RSS: { adapterVersion: djinniSpec.adapterVersion, allowedHosts: ['djinni.co'] },
    EUREMOTEJOBS_RSS: {
      adapterVersion: euRemoteJobsSpec.adapterVersion,
      allowedHosts: ['euremotejobs.com'],
    },
    GREENHOUSE_ATS: {
      adapterVersion: GREENHOUSE_ADAPTER_VERSION,
      allowedHosts: ['boards-api.greenhouse.io'],
    },
    HIMALAYAS_API: { adapterVersion: HIMALAYAS_ADAPTER_VERSION, allowedHosts: ['himalayas.app'] },
    HN_HIRING: { adapterVersion: HN_ADAPTER_VERSION, allowedHosts: ['hn.algolia.com'] },
    JOBGETHER_API: { adapterVersion: JOBGETHER_ADAPTER_VERSION, allowedHosts: ['jobgether.com'] },
    JOBICY_API: { adapterVersion: JOBICY_ADAPTER_VERSION, allowedHosts: ['jobicy.com'] },
    JOOBLE_API: { adapterVersion: JOOBLE_ADAPTER_VERSION, allowedHosts: ['jooble.org'] },
    JSEARCH_API: {
      adapterVersion: JSEARCH_ADAPTER_VERSION,
      allowedHosts: ['jsearch.p.rapidapi.com'],
    },
    LEVER_ATS: {
      adapterVersion: LEVER_ADAPTER_VERSION,
      allowedHosts: (config) => [leverHost(config)],
    },
    THEHUB_HTML: {
      adapterVersion: THEHUB_ADAPTER_VERSION,
      allowedHosts: theHubAllowedHosts(),
    },
    JUSTJOIN_HTML: {
      adapterVersion: JUSTJOIN_ADAPTER_VERSION,
      allowedHosts: justJoinAllowedHosts(),
    },
    LANDINGJOBS_HTML: {
      adapterVersion: LANDINGJOBS_ADAPTER_VERSION,
      allowedHosts: landingJobsAllowedHosts(),
    },
    NEXTLEVELJOBS_HTML: {
      adapterVersion: NEXTLEVELJOBS_ADAPTER_VERSION,
      allowedHosts: nextLevelJobsAllowedHosts(),
    },
    RELOCATEME_HTML: {
      adapterVersion: RELOCATEME_ADAPTER_VERSION,
      allowedHosts: relocateMeAllowedHosts(),
    },
    REACTJOBS_HTML: {
      adapterVersion: REACTJOBS_ADAPTER_VERSION,
      allowedHosts: reactJobsAllowedHosts(),
    },
    REMOTEIO_HTML: {
      adapterVersion: REMOTEIO_ADAPTER_VERSION,
      allowedHosts: remoteIoAllowedHosts(),
    },
    REMOTEFIRSTJOBS_HTML: {
      adapterVersion: REMOTEFIRSTJOBS_ADAPTER_VERSION,
      allowedHosts: remoteFirstJobsAllowedHosts(),
    },
    JOBSPRESSO_HTML: {
      adapterVersion: JOBSPRESSO_ADAPTER_VERSION,
      allowedHosts: jobspressoAllowedHosts(),
    },
    DICE_HTML: { adapterVersion: DICE_ADAPTER_VERSION, allowedHosts: diceAllowedHosts() },
    NOFLUFF_HTML: { adapterVersion: NOFLUFF_ADAPTER_VERSION, allowedHosts: nofluffAllowedHosts() },
    PERSONIO_ATS: {
      adapterVersion: PERSONIO_ADAPTER_VERSION,
      allowedHosts: (config) =>
        personioAllowedHosts({
          board: configText(config, 'board'),
          tld: configText(config, 'tld'),
        }),
    },
    RECRUITEE_ATS: {
      adapterVersion: RECRUITEE_ADAPTER_VERSION,
      allowedHosts: (config) => recruiteeAllowedHosts({ board: configText(config, 'board') }),
    },
    REED_API: { adapterVersion: REED_ADAPTER_VERSION, allowedHosts: ['www.reed.co.uk'] },
    ADZUNA_API: { adapterVersion: ADZUNA_ADAPTER_VERSION, allowedHosts: ['api.adzuna.com'] },
    CAREERJET_API: {
      adapterVersion: CAREERJET_ADAPTER_VERSION,
      allowedHosts: ['search.api.careerjet.net'],
    },
    REMOTEOK_API: { adapterVersion: REMOTEOK_ADAPTER_VERSION, allowedHosts: ['remoteok.com'] },
    REMOTIVE_API: { adapterVersion: REMOTIVE_ADAPTER_VERSION, allowedHosts: ['remotive.com'] },
    SMARTRECRUITERS_ATS: {
      adapterVersion: SMARTRECRUITERS_ADAPTER_VERSION,
      allowedHosts: smartrecruitersAllowedHosts(),
    },
    THEIRSTACK_API: {
      adapterVersion: THEIRSTACK_ADAPTER_VERSION,
      allowedHosts: ['api.theirstack.com'],
    },
    WORKABLE_ATS: {
      adapterVersion: WORKABLE_ADAPTER_VERSION,
      allowedHosts: workableAllowedHosts(),
    },
    FOURDAYWEEK_API: { adapterVersion: FOURDAYWEEK_ADAPTER_VERSION, allowedHosts: ['4dayweek.io'] },
    GERMANTECHJOBS_API: {
      adapterVersion: GERMANTECHJOBS_ADAPTER_VERSION,
      allowedHosts: ['germantechjobs.de'],
    },
    JOBTECH_API: {
      adapterVersion: JOBTECH_ADAPTER_VERSION,
      allowedHosts: ['jobsearch.api.jobtechdev.se'],
    },
    WEB3CAREER_API: { adapterVersion: WEB3CAREER_ADAPTER_VERSION, allowedHosts: ['web3.career'] },
    FINDWORK_API: { adapterVersion: FINDWORK_ADAPTER_VERSION, allowedHosts: ['findwork.dev'] },
    WORKINGNOMADS_API: {
      adapterVersion: WORKINGNOMADS_ADAPTER_VERSION,
      allowedHosts: ['www.workingnomads.com'],
    },
    WWR_RSS: { adapterVersion: wwrSpec.adapterVersion, allowedHosts: ['weworkremotely.com'] },
    PYTHONORG_RSS: {
      adapterVersion: pythonOrgSpec.adapterVersion,
      allowedHosts: ['www.python.org'],
    },
    SOLIDJOBS_RSS: { adapterVersion: solidJobsSpec.adapterVersion, allowedHosts: ['solid.jobs'] },
    BERLINSTARTUPJOBS_RSS: {
      adapterVersion: berlinStartupJobsSpec.adapterVersion,
      allowedHosts: ['berlinstartupjobs.com'],
    },
    HELLOWORLD_RSS: {
      adapterVersion: helloworldSpec.adapterVersion,
      allowedHosts: ['www.helloworld.rs'],
    },
    LARAJOBS_RSS: {
      adapterVersion: LARAJOBS_ADAPTER_VERSION,
      allowedHosts: larajobsAllowedHosts(),
    },
  })
