/**
 * Ready-made Trigger.dev tasks that check email addresses with the email-validation.org API.
 *
 * `emailValidationTasks()` makes three tasks with `schemaTask` (Trigger.dev SDK 4.x): export all three from a
 * file in your Trigger.dev `dirs` so they are indexed.
 * - `validateEmail`: one address. One request; never retried by Trigger.dev (`retry.maxAttempts: 1`), because a check
 *   that got no answer may have been charged. A 429 or 503 (never charged) is waited out with `wait.for` and sent
 *   again. A refused key, an empty account, a key without the permission or at its daily cap ends the run with
 *   `AbortTaskRunError` (no retries).
 * - `validateList`: a list, in parts of `chunkSize` addresses, each part a `validateListChunk` run started with
 *   `triggerAndWait` and an idempotency key made from that part's addresses. A retried list run, or a new run with the
 *   same `listId`, gets the finished parts back from Trigger.dev instead of checking them again, so no address is paid
 *   twice; it checks only what is left. The list run itself sends nothing, so it may retry.
 * - `validateListChunk`: one part, address by address, on a queue of its own (`listConcurrencyLimit`, default 1), so
 *   lists wait their turn instead of tripping the rate limit. Never retried by Trigger.dev, never expired in its queue
 *   (`ttl: 0`), and a `maxDuration` long enough for every check of the part to run to its timeout, so the project's
 *   default never kills a part halfway (its checks paid, its answers lost).
 *
 * Docs used: https://trigger.dev/docs/tasks/schemaTask, /docs/errors-retrying, /docs/idempotency, /docs/wait-for,
 * /docs/triggering, /docs/queue-concurrency (the package notes, "Trigger.dev conventions").
 */
import { createHash } from 'node:crypto';
import { DEFAULT_BASE_URL, EU_BASE_URL } from '@email-validation/sdk';
import { AbortTaskRunError, idempotencyKeys, logger, metadata, runs, schemaTask, wait, } from '@trigger.dev/sdk';
import { BROWSER_KEY, checkAddress, checkedOrigin, memoKeyOf } from './check.js';
import { itemError } from './messages.js';
import { asAddress, listEntries, parseChunk, parseValidateEmail, parseValidateList, } from './payload.js';
export { DEFINITE, USER_AGENT } from './check.js';
export { MAX_LIST } from './payload.js';
export { VERSION } from './version.js';
function whole(value, fallback, min, max, name) {
    const v = value ?? fallback;
    if (!Number.isInteger(v) || v < min || v > max) {
        throw new TypeError(`email-validation: ${name} must be a whole number from ${min} to ${max}`);
    }
    return v;
}
// a refused key, an empty account, a missing permission, the daily cap: only a person can fix these
const ABORT_CODES = new Set(['unauthorized', 'insufficient_credits', 'forbidden', 'forbidden_origin', 'key_daily_cap']);
function abortMessage(error) {
    const http = error.http_status === null ? '' : ` HTTP ${error.http_status}`;
    const request = error.request_id === null ? '' : `, request ${error.request_id}`;
    return `email-validation: ${error.code} (${http.trim() || 'no request'}${request}). ${error.message}`;
}
function toStop(error) {
    return {
        code: error.code,
        message: error.message,
        http_status: error.http_status,
        request_id: error.request_id,
        retry_after_seconds: error.retry_after_seconds,
    };
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** Seconds a part may run: every check to its timeout, plus a margin (waits do not count towards it). */
export function chunkMaxDuration(chunkSize, timeoutMs) {
    return Math.ceil((chunkSize * timeoutMs) / 1000) + 60;
}
/** Seconds a single check may run: one request to its timeout, plus a margin. */
export function emailMaxDuration(timeoutMs) {
    return Math.ceil(timeoutMs / 1000) + 30;
}
/** Margin between the service's own check timeout and the time a run waits for its answer. */
export const TIMEOUT_MARGIN_MS = 2000;
async function partEnd(runId) {
    const run = await runs.retrieve(runId);
    const started = run.status !== 'EXPIRED' && (run.startedAt !== undefined || run.attemptCount > 0);
    return { canceled: run.status === 'CANCELED', started, parentRunId: run.relatedRuns.parent?.id ?? null };
}
/** A chunk's output as the list run reads it back (it may come from an earlier run, through an idempotency key). */
function readChunk(value) {
    if (typeof value !== 'object' || value === null)
        return null;
    const v = value;
    if (typeof v.parentRunId !== 'string' || !Array.isArray(v.items) || !Array.isArray(v.remaining))
        return null;
    if (v.items.some((i) => typeof i !== 'object' || i === null || typeof i.email !== 'string'))
        return null;
    if (v.remaining.some((e) => typeof e !== 'string'))
        return null;
    return { parentRunId: v.parentRunId, items: v.items, stopped: v.stopped ?? null, remaining: v.remaining };
}
export function emailValidationTasks(options = {}) {
    const prefix = options.idPrefix ?? 'email-validation';
    if (typeof prefix !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(prefix)) {
        throw new TypeError('email-validation: idPrefix must be 1 to 64 letters, digits, ".", "_" or "-"');
    }
    if (options.region !== undefined && options.region !== 'us' && options.region !== 'eu') {
        throw new TypeError('email-validation: region must be "us" or "eu"');
    }
    if (options.region !== undefined && options.baseUrl !== undefined) {
        throw new TypeError('email-validation: pass region or baseUrl, not both');
    }
    const origin = options.baseUrl !== undefined
        ? checkedOrigin(String(options.baseUrl))
        : options.region === 'eu'
            ? EU_BASE_URL
            : DEFAULT_BASE_URL;
    const checkTimeout = whole(options.checkTimeout, 10, 5, 15, 'checkTimeout');
    const timeoutMs = whole(options.timeoutMs, 15_000, 1, 60_000, 'timeoutMs');
    const minTimeoutMs = checkTimeout * 1000 + TIMEOUT_MARGIN_MS;
    if (timeoutMs < minTimeoutMs) {
        // an answer that comes after the run gave up was still charged: the run must wait longer than the service may take
        throw new TypeError(`email-validation: timeoutMs must be at least checkTimeout × 1000 + 2000 (${minTimeoutMs})`);
    }
    const maxWaitSeconds = whole(options.maxWaitSeconds, 3600, 0, 86_400, 'maxWaitSeconds');
    const chunkSize = whole(options.chunkSize, 50, 1, 1000, 'chunkSize');
    const concurrencyLimit = whole(options.concurrencyLimit, 10, 1, 1000, 'concurrencyLimit');
    const listConcurrencyLimit = whole(options.listConcurrencyLimit, 1, 1, 1000, 'listConcurrencyLimit');
    if (options.fetch !== undefined && typeof options.fetch !== 'function') {
        throw new TypeError('email-validation: fetch must be a function');
    }
    // read when a run starts: Trigger.dev indexes tasks without the environment's variables
    let cached = null;
    function settings() {
        const given = options.apiKey ?? process.env.EV_API_KEY;
        const key = typeof given === 'string' ? given.trim() : '';
        if (key === '' || /\s/.test(key) || BROWSER_KEY.test(key)) {
            throw new AbortTaskRunError(abortMessage(itemError('not_configured')));
        }
        if (cached?.key !== key) {
            cached = { key, settings: { apiKey: key, origin, checkTimeout, timeoutMs, fetch: options.fetch } };
        }
        return cached.settings;
    }
    const waitFor = (seconds) => wait.for({ seconds });
    const validateEmail = schemaTask({
        id: `${prefix}.validate-email`,
        description: 'Checks one email address with the email-validation.org API.',
        schema: parseValidateEmail,
        // one attempt: a check that got no answer may have been charged, so Trigger.dev never sends it again
        retry: { maxAttempts: 1 },
        // the project's default maxDuration could kill the run after the check was charged, before its answer is kept
        maxDuration: emailMaxDuration(timeoutMs),
        queue: { concurrencyLimit },
        run: async (payload, { signal }) => {
            const client = settings();
            const email = asAddress(payload.email);
            if (email === null)
                return { email: null, checked: false, error: itemError('not_an_address') };
            const outcome = await checkAddress(client, email, {
                fresh: payload.fresh === true,
                budget: { seconds: maxWaitSeconds },
                wait: waitFor,
                signal,
            });
            if (outcome.stop && ABORT_CODES.has(outcome.item.error.code)) {
                throw new AbortTaskRunError(abortMessage(outcome.item.error));
            }
            return outcome.item;
        },
    });
    const validateListChunk = schemaTask({
        id: `${prefix}.validate-list-chunk`,
        description: 'Checks one part of a list for validate-list (started by it, with an idempotency key).',
        schema: parseChunk,
        // never sent twice: a part whose run failed is reported as failed, not checked again by Trigger.dev
        retry: { maxAttempts: 1 },
        // long enough for every check of the part to reach its timeout (waits do not count): a part killed halfway has
        // paid for its checks and lost their answers
        maxDuration: chunkMaxDuration(chunkSize, timeoutMs),
        // parts wait behind listConcurrencyLimit, across all lists: a project's ttl must not expire them in that queue
        // (the platform's own limits still apply; a part that expired is reported as not sent)
        ttl: 0,
        queue: { concurrencyLimit: listConcurrencyLimit },
        run: async (payload, { signal }) => {
            const client = settings();
            const budget = { seconds: maxWaitSeconds };
            const items = [];
            for (let i = 0; i < payload.emails.length; i += 1) {
                // cancelled or past its maxDuration: nothing more is sent
                if (signal.aborted)
                    throw signal.reason;
                const email = payload.emails[i];
                const outcome = await checkAddress(client, email, {
                    fresh: payload.fresh === true,
                    budget,
                    wait: waitFor,
                    signal,
                });
                if (outcome.stop) {
                    return {
                        parentRunId: payload.parentRunId,
                        items,
                        stopped: toStop(outcome.item.error),
                        remaining: payload.emails.slice(i),
                    };
                }
                items.push(outcome.item);
            }
            return { parentRunId: payload.parentRunId, items, stopped: null, remaining: [] };
        },
    });
    const validateList = schemaTask({
        id: `${prefix}.validate-list`,
        description: 'Checks a list of email addresses with the email-validation.org API, part by part, resumable.',
        schema: parseValidateList,
        // it sends nothing itself: a retry gets the finished parts back through their idempotency keys
        retry: { maxAttempts: 3, factor: 2, minTimeoutInMs: 1000, maxTimeoutInMs: 30_000, randomize: true },
        run: async (payload, { ctx }) => {
            settings(); // stops before any part starts when there is no usable key
            const entries = listEntries(payload);
            const listId = payload.listId ?? null;
            const fresh = payload.fresh === true;
            const addresses = entries.map((entry) => asAddress(entry));
            const unique = new Map();
            for (const address of addresses) {
                if (address !== null && !unique.has(memoKeyOf(address)))
                    unique.set(memoKeyOf(address), address);
            }
            // in a fixed order, so the same addresses in another order make the same parts (and reuse them)
            const all = [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, address]) => address);
            // the settings that change an answer: a part checked with others is not reused
            const fingerprint = sha256(JSON.stringify([origin, fresh, checkTimeout])).slice(0, 32);
            const results = new Map();
            let stopped = null;
            let failed = false;
            for (let start = 0; start < all.length && stopped === null; start += chunkSize) {
                let pending = all.slice(start, start + chunkSize);
                let after = '';
                while (pending.length > 0 && stopped === null) {
                    // the part's addresses as a hash (never the addresses themselves); a listId makes it reusable by a later run
                    const idempotencyKey = await idempotencyKeys.create(['email-validation-list', listId ?? '', fingerprint, sha256(JSON.stringify(pending)), after], { scope: listId === null ? 'run' : 'global' });
                    const run = await validateListChunk.triggerAndWait({ emails: pending, fresh, parentRunId: ctx.run.id }, { idempotencyKey });
                    const out = run.ok ? readChunk(run.output) : null;
                    if (out === null) {
                        // an output this version cannot read: the part ran
                        const end = run.ok ? { canceled: false, started: true, parentRunId: ctx.run.id } : await partEnd(run.id);
                        if (end.canceled && end.parentRunId !== ctx.run.id) {
                            // cancelled in an earlier run: Trigger.dev keeps a cancelled run's key, so it would come back cancelled
                            // for 30 days. Check the part again under a key of its own (its answers were lost with that run).
                            after = run.id;
                            continue;
                        }
                        // a part that never started sent nothing; one that did may have paid for some of its checks
                        const code = end.started ? 'chunk_failed' : 'chunk_not_started';
                        for (const email of pending) {
                            const error = itemError(end.started ? 'chunk_failed' : 'not_sent');
                            results.set(memoKeyOf(email), { email, checked: false, error });
                        }
                        // what failed this part (maxDuration, memory, a cancel) would fail the next one: stop the list here
                        failed = true;
                        stopped = toStop(itemError(code));
                        logger.warn('email-validation: a part of the list failed', { addresses: pending.length, code });
                        break;
                    }
                    for (const item of out.items)
                        results.set(memoKeyOf(item.email), item);
                    if (out.stopped !== null && out.remaining.length > 0) {
                        if (out.parentRunId === ctx.run.id) {
                            stopped = out.stopped;
                            break;
                        }
                        // stopped in an earlier run (say before credits were added): check what it left, as a new part
                        after = run.id;
                        pending = out.remaining;
                        continue;
                    }
                    pending = [];
                }
                metadata.set('email-validation', { addresses: all.length, answered: results.size });
            }
            if (stopped !== null)
                logger.warn('email-validation: the list stopped', { code: stopped.code, request_id: stopped.request_id });
            const counts = {
                valid: 0,
                invalid: 0,
                catch_all: 0,
                unknown: 0,
                disposable: 0,
                not_checked: 0,
                not_an_address: 0,
            };
            const items = entries.map((input, index) => {
                const address = addresses[index] ?? null;
                let item;
                if (address === null)
                    item = { email: null, checked: false, error: itemError('not_an_address') };
                else
                    item = results.get(memoKeyOf(address)) ?? { email: address, checked: false, error: itemError('not_sent') };
                if (item.checked)
                    counts[item.result.status] += 1;
                else if (item.error.code === 'not_an_address')
                    counts.not_an_address += 1;
                else
                    counts.not_checked += 1;
                return { index, input, ...structuredClone(item), ...(address === null ? {} : { email: address }) };
            });
            logger.info('email-validation: list done', { ...counts, complete: stopped === null && !failed });
            return {
                list_id: listId,
                total: entries.length,
                unique_addresses: all.length,
                complete: stopped === null && !failed,
                stopped,
                counts,
                items,
            };
        },
    });
    return { validateEmail, validateList, validateListChunk };
}
