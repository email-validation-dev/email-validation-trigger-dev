# email-validation.org tasks for Trigger.dev

Ready-made [Trigger.dev](https://trigger.dev/) tasks (SDK 4.x) that check email addresses with the
[email-validation.org](https://email-validation.org/) API in the background: one address, or a list of up to 10,000
that is checked part by part, can be retried or resumed, and never pays twice for an address it has an answer for.

ESM JavaScript with TypeScript types. The only dependency is our JavaScript SDK (`@email-validation/sdk`: one attempt
per check, the key only to our two hosts, redirects never followed); `@trigger.dev/sdk` (4.x) is a peer, your
project's own.

**Tested with:** a stand-in for `@trigger.dev/sdk` 4.x written from its types and docs (`schemaTask`'s parsing,
retries and `AbortTaskRunError`, `triggerAndWait`, idempotency keys, `ttl`, cancelling, `runs.retrieve`, `wait.for`)
and a stub of our API, on Node.js 24 with TypeScript 7.0.2. The source was also type-checked against the real
`@trigger.dev/sdk` 4.8.5, and the JavaScript and type declarations built against it are byte for byte the ones in the
package file. Setup guide: https://email-validation.org/docs/guides/trigger-dev/. It has not yet been run on Trigger.dev Cloud.
It has not yet been tried on a real production site.

## Install

1. Create an API key on the [API keys page](https://email-validation.org/app/api-keys/) (the default permission
   **Validate addresses** is enough; a daily credit cap is wise). Add it as `EV_API_KEY` on the Environment Variables
   page of your Trigger.dev project, for each environment that runs the tasks (for `trigger dev`, your `.env` file
   works too).
2. Install it (npm takes our SDK, its one dependency, from npm):

   ```bash
   npm install @email-validation/trigger-dev
   ```

## The pieces

`emailValidationTasks(options)` makes three tasks with `schemaTask`. Export all three from a file in one of the
`dirs` of your `trigger.config.ts` (the folders named `trigger` when `dirs` is not set):

```ts
// trigger/email-validation.ts
import { emailValidationTasks } from '@email-validation/trigger-dev';

export const { validateEmail, validateList, validateListChunk } = emailValidationTasks({ region: 'us' });
```

| Task (id) | Payload | Output |
|---|---|---|
| `validateEmail` (`email-validation.validate-email`) | `{ email: string, fresh?: boolean }` | one item (below) |
| `validateList` (`email-validation.validate-list`) | `{ emails: string[] \| string, listId?: string, fresh?: boolean }` | `{ list_id, total, unique_addresses, complete, stopped, counts, items }` |
| `validateListChunk` (`email-validation.validate-list-chunk`) | started by `validateList` only | one part's items |

An **item** is either a verdict, `{ email, checked: true, definite, result }` (`result` is the API's validation
result: `status`, `reason`, `action`, `did_you_mean`, …; `definite` is `false` for `unknown`, which is an answer, not a
verdict), or `{ email, checked: false, error }` with `error.code`, a fixed `message`, `can_retry`,
`may_have_used_credit`, `retry_after_seconds`, `http_status` and `request_id`. An item without `result` is never a
verdict: a timeout or a lost connection says nothing about whether the address can receive mail. List items also
carry `index` and `input` (the value as given).

Trigger them like any task, from your backend or from another task:

```ts
import { tasks } from '@trigger.dev/sdk';
import type { validateList } from './trigger/email-validation';

await tasks.trigger<typeof validateList>('email-validation.validate-list', {
  emails: signups.map((s) => s.email),
  listId: `signups-${day}`, // optional: makes the list resumable across runs
});
```

```ts
// inside a task of yours
const run = await validateEmail.triggerAndWait({ email: payload.email });
if (run.ok && run.output.checked && run.output.result.action === 'remove') { /* … */ }
```

If your own task may be retried, give its trigger an idempotency key so a retry of your task does not start (and pay
for) a second check. Make the key from your own record id, or a hash of the address, never the address itself: the
key's text can show in the Trigger.dev dashboard.

```ts
import { createHash } from 'node:crypto';
import { idempotencyKeys } from '@trigger.dev/sdk';

const hash = createHash('sha256').update(payload.email).digest('hex');
// scope `run` (the default): one check per run of your task, also across its retries
const run = await validateEmail.triggerAndWait(
  { email: payload.email },
  { idempotencyKey: await idempotencyKeys.create(['check-email', hash]) },
);
```

## Configuration

| Option | Default | |
|---|---|---|
| `apiKey` | `EV_API_KEY` | A **server** key (`ev_live_…`), read when a run starts, never when the tasks are defined. Set it on the Trigger.dev dashboard's Environment Variables page for each environment (in development `trigger dev` also reads your `.env` file). A browser key is refused (`not_configured`). |
| `region` | `us` | `eu` sends every check to `https://api-eu.email-validation.org` (EU data residency; the same key and credits). |
| `baseUrl` | | Instead of `region`: one of our two origins, or `http://localhost…` for local testing. Any other host is refused. |
| `checkTimeout` | `10` | Seconds the service may spend on a check, 5 to 15. |
| `timeoutMs` | `15000` | Milliseconds a run waits for one answer, up to 60000 and at least `checkTimeout` × 1000 + 2000 (a lower value is refused: an answer that comes after the run gave up was still charged). |
| `maxWaitSeconds` | `3600` | Seconds one run may spend waiting out 429/503 pauses, 0 to 86400. |
| `chunkSize` | `50` | Addresses per `validateListChunk` run, 1 to 1000. It sets the part's `maxDuration` (below). |
| `concurrencyLimit` | `10` | `validateEmail` runs at once (its queue). |
| `listConcurrencyLimit` | `1` | `validateListChunk` runs at once, across all lists (its queue). |
| `idPrefix` | `email-validation` | The tasks' id prefix (to make two sets, for example US and EU). |
| `fetch` | global `fetch` | A proxy, or a test's stub. |

Node.js 24 or later: the `engines` field asks for Node.js `>=24`, as our SDK's does. Set `runtime: "node-24"` (or a
later Node.js runtime) in `trigger.config.ts`; SDK 4.0.0 offers only `node` and `node-22`, so use a recent 4.x release.

**A run must never be cut short.** Trigger.dev kills a run that passes its `maxDuration` (the project's default from
`trigger.config.ts` when a task sets none; time spent waiting for our API counts, `wait.for` does not). A part killed
halfway has paid for the checks it sent and lost their answers. So the tasks set their own: `validateListChunk`
`maxDuration` = `chunkSize` × `timeoutMs` / 1000 + 60 seconds (810 with the defaults), `validateEmail` `timeoutMs` /
1000 + 30 (45). The parts also set `ttl: 0`: they wait their turn behind `listConcurrencyLimit` across all lists, so a
ttl from `trigger.config.ts` must not expire them in that queue. Trigger.dev's own limits still apply (runs in
development get a 10-minute ttl; Cloud expires a run queued for 14 days): a part that expires before it starts sent
nothing, and the list stops with `chunk_not_started` (below).

**Large lists.** One list is checked one address after another (a part checks its addresses in turn, and the list
waits for each part): about a second per address, so 10,000 addresses take hours, and Trigger.dev bills the compute
of the time each part spends waiting for our answers. `listConcurrencyLimit` lets several lists run at once; it does
not speed up one list. Large lists may be better sent to our bulk API (a key with the "Bulk lists" permission), which
checks a whole list as one job.

## What is never sent twice, and what waits

- **One attempt per check.** `validateEmail` and `validateListChunk` set `retry: { maxAttempts: 1 }`, and the SDK
  client sends each check once (`maxRetries: 0`): a `POST /v1/validate` that got no answer may have been charged, so
  it is reported (`timeout`, `connection_error`, a 5xx: `may_have_used_credit: true`), never sent again by itself.
- **401, 402, 403 and the key's daily cap end the run** with `AbortTaskRunError` (`validateEmail`; no retries): the
  message has the code and request id, never the key. In a list they stop the list: what was checked stays,
  `stopped` names the code, the addresses after it are `not_sent` (nothing charged).
- **Our 429 and 503 are never charged** (one without our error code and request id, a proxy's, may follow a check that
  ran: it is reported as `unexpected_response` and never sent again), so they are waited out with `wait.for({ seconds })` for `Retry-After` (30 s
  without one), then sent again, as long as the run's `maxWaitSeconds` lasts (on Trigger.dev Cloud a wait longer than
  5 seconds does not count towards compute; the run keeps its queue slot for the wait's first 60 seconds). A long list waits instead of failing; when the budget runs out, the list stops with
  `rate_limited` or `service_unavailable` (nothing charged) and can be resumed.
- **A list is checked in parts**, each a `validateListChunk` run started with `triggerAndWait` and an idempotency key
  made from a hash of that part's addresses and the settings (never the addresses themselves: the key's text can show
  in the dashboard). Trigger.dev hands back a finished run for a key it has seen instead of starting a new one:
  - a retried `validateList` run (scope `run`) gets its finished parts back and checks only the rest;
  - with a `listId` (scope `global`), a later run of the same list (for example after credits were added) reuses
    every finished part and checks only what a stop left over. The keys last 30 days (Trigger.dev's default).
  A part is the same part only for the same addresses with the same settings: resuming needs the same list (the
  order does not matter: the addresses are sorted before they are cut into parts), the same `chunkSize`, `region` or
  `baseUrl`, `fresh` and `checkTimeout`. Adding or removing an address can move every later part, which is then
  checked (and paid) again.
  `validateList` itself sends nothing, so it keeps Trigger.dev's retries (3 attempts).
- **A part that did not finish stops the list.** What failed one part (its `maxDuration`, memory, a cancel) would
  fail the next, so the list stops there: the part's addresses are `chunk_failed` (`may_have_used_credit: true`: it
  ran, and some of its checks may have been charged), the rest `not_sent`, `stopped.code` `chunk_failed`. A part that
  never started (expired or cancelled in its queue) sent nothing: its addresses are `not_sent`, `stopped.code`
  `chunk_not_started`. A later run of the same `listId` checks such a part again: Trigger.dev releases a failed or
  expired run's key; a cancelled run keeps its key, so the list run checks a part cancelled in an earlier run again
  under a key of its own. Either way, checks a failed or cancelled part had sent are sent (and paid) again, because
  their answers were lost with that run.
- **Per account** (our origin plus a hash of the key), shared by every run in one process: a pause after a 429/503;
  after a 401/402/403 or the daily cap, 60 seconds in which checks stop without a request; one request at a time per
  address (a second check of it joins the first); and a 10-minute memo of definite verdicts. `unknown`, a timeout or
  an error is never remembered and never replaces a remembered verdict. `fresh: true` always sends.
- On Trigger.dev Cloud each run usually gets a process of its own, so this sharing rarely crosses runs: with no
  credits left, every queued `validateEmail` run sends one (uncharged) request, gets the 402 and fails.
- In a list, the same address twice (the domain compared in lower case) is checked once.
- The keys of a part hold no account: two keys of different email-validation.org accounts in one Trigger.dev project,
  with the same `listId` and the same addresses, reuse each other's parts. Give each account's lists their own
  `listId`s.
- A list's output holds every address and its result: about 6 MB for 10,000 sandbox-sized results, under
  Trigger.dev's 10 MB output limit.

## Every value is checked

- `email` must be a string; `emails` an array or a string (split on commas, semicolons and line breaks, also inside an
  array entry), 1 to 10,000 entries; `listId` 1 to 128 of `A-Z a-z 0-9 . _ : -`; `fresh` `true` or `false`; no other
  field. A payload that does not parse makes `.trigger()` throw, and a run of it fails with `TaskPayloadParsedError`,
  not retried: nothing is sent.
- An entry that is not text (`null`, a number, an object, an array), empty, a link (`mailto:`, `https://…`, `//…`),
  with spaces, without exactly one `@` or longer than 254 characters is answered `not_an_address` and never sent.

## Privacy

The key goes only to our API origin, as `Authorization: Bearer`, with redirects never followed. It never appears in
an output, a log line, run metadata, an idempotency key or an error message. Logs and metadata hold counts and codes,
never an address. The payloads and outputs (addresses and results) are stored by Trigger.dev with your runs, under
your Trigger.dev project's retention.

## Trigger.dev conventions (docs read on 2026-12-06)

[`schemaTask`](https://trigger.dev/docs/tasks/schemaTask) with a custom parser function (parse errors are thrown at
trigger time and fail the run without retries), [`retry` and `AbortTaskRunError`](https://trigger.dev/docs/errors-retrying),
[idempotency keys](https://trigger.dev/docs/idempotency) (`idempotencyKeys.create(parts, { scope })`, `run` scope
hashed with the parent run id, `global` as is, 30-day TTL, a failed run's key cleared, a completed or cancelled one
kept), [`maxDuration`](https://trigger.dev/docs/runs/max-duration) (waits over 5 seconds and `triggerAndWait` do not
count) and `ttl` ([triggering](https://trigger.dev/docs/triggering); `ttl: 0` opts a task out of the project's),
[`runs.retrieve`](https://trigger.dev/docs/management/runs/retrieve) (the status and start of a part that came back
without an output), [`triggerAndWait`](https://trigger.dev/docs/triggering) (a result to check with `ok`; called in a
loop, never in `Promise.all`), [`wait.for`](https://trigger.dev/docs/wait-for),
[queues](https://trigger.dev/docs/queue-concurrency) (`queue: { concurrencyLimit }`: deprecated in favour of
`concurrency`, but it keeps working, and every 4.x takes it), [environment variables](https://trigger.dev/docs/deploy-environment-variables)
and the [config file](https://trigger.dev/docs/config/config-file) (`dirs`, `runtime`). SDK 3 is not supported: its
`triggerAndWait` takes no idempotency key, which the list needs.

## Licence

MIT: see [LICENSE](LICENSE) (copyright Email Validation LLC).
