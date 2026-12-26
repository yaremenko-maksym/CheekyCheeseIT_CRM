# Provider canary — what a red run means and who acts

The provider canary calls the providers listed below through the production client code, with a
read-only request. It validates the answer with the production schema. Code:
`apps/api/src/test/provider-canary/`. Workflows:

- `.github/workflows/provider-canary.yml`: daily. Etherscan (USDT explorer), Jev, Cloudflare Workers
  AI, OpenRouter (free model only), and the keyed job sources Jooble, Reed, Adzuna,
  web3.career and Findwork.
- `.github/workflows/provider-canary-weekly.yml`: weekly, Monday. JSearch (RapidAPI) and TheirStack.
  These two have small monthly quotas, and a daily request would eat into what production needs.

Not checked: Gemini and Groq, providers of the extraction worker's router. No Actions secret exists for them; adding `GEMINI_API_KEY` / `GROQ_API_KEY` and one step each would cover them.

Not checked: Careerjet. It accepts requests only from registered server addresses, and GitHub runners have changing ones, so a runner can never pass. The source's health in production is seen in the CRM's source list.

What a green check does not prove:

- OpenRouter proves the key, the catalogue and the free path only: that one of the free models, one per vendor and every vendor the catalogue lists, answers. Every canary chat call sends `data_collection: deny`, so a green run shows a free model that accepts that request, not the model production resolves. The free models that OpenRouter lists as keeping no data are tried first. Whether production runs its extraction on OpenRouter (`INFERENCE_EXTRACTION_PROVIDER=openrouter`) is not known from the repo.
- Etherscan proves the Actions key and the answer shape of the API, which the payout check uses when a key is set. `deploy.yml` writes the same secret into the production env when it is not empty; the canary does not read what the running server holds.

Each provider runs as its own step, with its own timeout and only its own secrets. One provider
failing never hides another. A check that ends `unreachable`, `timeout` or `provider_error` is tried
once more after 20 seconds, and the second result is final; no other class is retried. The last step,
**Verdict**, prints every result and fails the job if any provider failed or was not checked.

## Reading the Verdict step

The log is public, so it shows only classes, never a provider's message, a body, a header or a URL.

| Line                               | Meaning                                                                                                                                                                                                                 | Who acts                                                                                                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OK <id> (items: N)`               | The production client got an answer and the production schema accepted it. N counts job records; for `etherscan` and the model checks it is 1, the answer itself                                                        | nobody                                                                                                                                                               |
| `NOT CHECKED <id>: secret missing` | The Actions secret is absent or blank. It is not counted as a failure of the provider, but it **fails the job**: nobody is watching that provider                                                                       | owner: add the secret back, or have the check removed if the provider is retired                                                                                     |
| `FAILED <id>: rejected`            | The provider refused the credential (401/403, a ban signal, an anti-bot challenge)                                                                                                                                      | owner: rotate or re-issue the key, check the account                                                                                                                 |
| `FAILED <id>: rate_limited`        | 429 or the provider's own rate-limit answer. Counted as a failure: on a daily check a one-off clears before the alert fires, on the weekly one it always alerts. A persistent one means the quota is gone               | owner: check the quota or plan. If only the canary is hit, re-run it later                                                                                           |
| `FAILED <id>: unreachable`         | DNS, TLS or connection failure, twice in a row                                                                                                                                                                          | re-run later; if it persists, check the provider's status page. Owner if the provider is gone                                                                        |
| `FAILED <id>: timeout`             | No answer within the check's own limit, twice in a row                                                                                                                                                                  | as `unreachable`                                                                                                                                                     |
| `FAILED <id>: provider_error`      | The provider answered with an error status, twice in a row                                                                                                                                                              | re-run later; persistent = provider-side outage, watch it                                                                                                            |
| `FAILED <id>: schema_mismatch`     | The provider answered, but the production schema rejected it. **Production is failing the same way**                                                                                                                    | coder: fix the production adapter or schema (`apps/api/src/job-sourcing/providers/sources/`, `apps/api/src/inference/`, `apps/api/src/finance/etherscan.service.ts`) |
| `FAILED <id>: empty`               | A valid answer with nothing in it, where one item is always expected (a fixed public transaction, a broad job query, a free model in the catalogue). A model that extracts nothing is not this: its answer still counts | coder to look first: a query, filter or model choice drifted. Owner if the provider dropped a free tier                                                              |
| `FAILED <id>: unexpected`          | An error of a kind the canary does not classify                                                                                                                                                                         | coder: reproduce with the unit specs, then add a class                                                                                                               |
| `FAILED <id>: no_result`           | The provider step wrote no result: it crashed, was cancelled, or its output was garbled                                                                                                                                 | devops: read that step's own log                                                                                                                                     |
| `FAILED no provider was checked`   | Every secret is missing. A canary that looked at nothing is a failure, never a pass                                                                                                                                     | devops/owner: the secrets were removed or renamed                                                                                                                    |

The job sources and `openrouter` can report `rejected` (for `openrouter` also a 402, no credit left).
For `etherscan` a refused key or a spent quota shows as `unreachable`, and for `jev` and
`cloudflare-ai` a refused key shows as `provider_error`. So when one of these three stays red after a
re-run, the owner checks its key and quota first, then the provider's status page. For `jev` a reply
whose outer shape changed is also `provider_error`; only a wrong answer inside a valid reply is
`schema_mismatch`.

### The OpenRouter step lines

A failed `openrouter` check prints, after its result line, one line per step that failed:

```
provider=openrouter step=<catalog | zdr | model id> status=<HTTP status>
```

`zdr` is the read of OpenRouter's public list of the endpoints that keep no data: a failure of that read
only changes the order of the models, so its line never changes the result by itself.

There is one model line for each vendor asked, so a run where every model failed can print many lines. A
`timeout` result can print them too: before each model the check stops once two chat calls no longer fit
into its 440 s limit, and it keeps the lines of the models already asked. A `timeout` with only a `catalog` line
means the catalogue read timed out. A `timeout` with no line at all means the runner's own timer cut the
attempt (or an abort error escaped the check), which should not happen: some call did not stop at its
limit.

The table below is for `catalog` and model steps. For `step=zdr` read this instead: `200` means the list
came back unusable: not JSON, `data` not an array, no entry of a non-empty list fits the shape, or a body over the 4 MiB cap (the list is about 1.3 MB today), not a
refused key and not a missing model. `401`, `402` and `403` are not a refused key either: the list is read
without a key, so the chat calls still run in their usual order. `404` means the list read itself was not
found, again not a refused key and not a missing model. `429`, `5xx` and `0` (no answer in 15 s) mean the
list is down or limited; the check goes on in the catalogue's order.

`status` is the last HTTP status of that step's last call; `0` means that call got no HTTP answer
(network error or timeout). A retry (the check is tried twice on `provider_error`, `timeout` and `unreachable`) repeats
the lines, so one run can show the same steps twice. A passing check prints no step line. The line
never holds a key, header, URL, body or error text, and a model id that is not plain letters, digits
and `._:/-` (at most 80 characters, no `::`, no `://`) is printed as `step=invalid`. The result file and the
Verdict step are unchanged.

| Step line            | Usually means                                                                                                                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status=404`         | For a model step: the model may have no endpoint that accepts `data_collection: deny`, which every canary call sends, or the model is gone (both are candidates). Not a refused key                                                                       |
| `status=400`         | The request was refused. A 400 that names the model means the model is gone; otherwise the request shape or a model parameter changed                                                                                                                     |
| `status=429`         | Rate limit of the free tier                                                                                                                                                                                                                               |
| `status=5xx`         | OpenRouter or the model's host is failing                                                                                                                                                                                                                 |
| `status=401/402/403` | The key is refused or out of credit (class `rejected`)                                                                                                                                                                                                    |
| `status=200`         | HTTP answered, but the reply was not usable. The class on the result line says why: `schema_mismatch` (a wrong answer inside a valid reply), `provider_error` (broken outer shape, not JSON, or too large) or `timeout` (the body did not arrive in time) |
| `status=0`           | No answer: network error or timeout                                                                                                                                                                                                                       |

On an all-404 run, look first for a `zdr` line: it means the public list of zero-retention endpoints
could not be used. Then check, for each model that answered 404:

1. **The model is gone:** it is no longer in the catalogue, or another run got a 400 that names it.
2. **The model has no endpoint that accepts `data_collection: deny`**, which every canary call sends.
   Zero retention is a stricter control than `deny`, so a model on the list should have such an endpoint
   and this cause is unlikely for it. For a model that is not on the list the cause stays open: the list
   does not show endpoints that accept `deny` but keep data for a while.
3. **The privacy settings of the OpenRouter account:** check them when a listed model answers 404 and is
   still in the catalogue.

## How a red run reaches someone

There is no separate alert. `audit-nightly.yml` runs `scripts/devops/check-scheduled-workflows.py`,
which finds every workflow with a `schedule:`. It opens or updates the `scheduled-workflow-health`
issue when a workflow has been red for more than 2 days, or has not run within its interval plus
2 days. So:

- A daily red is alerted after about 2 days of red runs. A one-off red that clears the next day is
  not alerted.
- A weekly red stays red until the next Monday, so it is always alerted.
- The check reads only runs started by the schedule. A manual re-run shows whether the provider is
  back, but it does not clear the alert; the next scheduled run does.

## Re-running

Actions → **Provider canary** (or **Provider canary (weekly)**) → **Run workflow** on `main`. The job
runs only from `main`, never on a pull request. After rotating a key, run it once by hand rather than
wait for the schedule.

The first real run happens after the PR that added the canary is merged, through
`workflow_dispatch`. The unit specs never call a real provider. The fixed Etherscan transaction was
read from a public Ethereum node and never tried against the real Etherscan API: that first run is
its check. If only `etherscan` is red there, look at the transaction before the key.

## Cost

The smallest request each production client can make. These are the numbers for one attempt; a retry
doubles them:

- Etherscan: up to 3 calls against one fixed public transaction.
- Jev: 1 question.
- Cloudflare Workers AI: 1 prompt, up to 3 calls (two attempts plus one move to the second model).
  Whether they are free depends on the account's plan.
- OpenRouter: 1 catalog read, 1 read of OpenRouter's public list of the endpoints that keep no data
  (`/endpoints/zdr`, no key, 15 s at most), and usually 1 chat call, only on models whose id ends in
  `:free` and whose prompt price is zero. The models on that list are asked first: production sends
  `data_collection: deny`, and a model with no endpoint that accepts it may answer 404, so the listed
  models are asked first. Any failure of a model except a refused key (401, 402, 403) gives way to the
  next one, one model per vendor over the whole catalogue (8 vendors or so today, and the list changes
  often), with up to 2 chat calls each: about 16 chat calls at worst today, per attempt. A `provider_error` or
  `timeout` result repeats the whole attempt once after the wait, so about 32 at worst. Fast refusals
  cost nothing against the check's 440 s limit; before each model the check stops as `timeout`, with its
  step lines, once two chat calls no longer fit into what is left of it. A
  failed list read changes only the order (the catalogue's order is used) and adds a `zdr` line when the
  check fails.
- Daily job sources: 1 request each, against their 50/day budgets.
- JSearch and TheirStack: 1 request each (TheirStack: 1 record). At most 10 a month each: 5 Mondays,
  each retried. A manual run adds 1 or 2.

Production's own counters do not see these calls: neither the job-source quota meter nor the daily
Cloudflare counter.
