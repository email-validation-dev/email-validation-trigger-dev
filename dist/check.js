/**
 * One address through `POST /v1/validate`, with no Trigger.dev in it: the tasks (index.ts) add the run around it.
 *
 * The request goes through the official JavaScript SDK (`@email-validation/sdk`): one attempt per call (`maxRetries:
 * 0`), redirects never followed, the key only to our US or EU origin (plain http only to this machine, for local
 * testing), our User-Agent, and a deadline of `timeoutMs` around the whole call. On top of it, per account (the API
 * origin plus a hash of the key), shared by every run in this process:
 * - a pause: after a 429 or 503 (never charged) until `Retry-After` (30 s without one); after a 401, 402 or 403 or the
 *   key's daily cap, nothing more is sent for a while and those checks stop with the same code;
 * - one request at a time per address and settings (a second check of it joins the first);
 * - a short memo of definite verdicts, so a check repeated in this process does not pay twice. An `unknown`, a timeout
 *   or an error is never remembered and never replaces a remembered verdict.
 */
import { createHash } from 'node:crypto';
import { DEFAULT_BASE_URL, EmailValidation, EmailValidationError, EU_BASE_URL, SDK_VERSION, STATUSES, } from '@email-validation/sdk';
import { itemError } from './messages.js';
import { VERSION } from './version.js';
export const USER_AGENT = `email-validation-trigger-dev/${VERSION} (email-validation-js/${SDK_VERSION})`;
/** A browser key works only from the pages of its allowed origins, never from a server (or a Trigger.dev run). */
export const BROWSER_KEY = /^ev_live_[0-9A-Za-z]{22}browser[0-9A-Za-z]{50}$/;
const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/;
/** The four definite verdicts; `unknown` is an answer, not a verdict. */
export const DEFINITE = ['valid', 'invalid', 'catch_all', 'disposable'];
/** The API's codes for a refusal that ran no check and passes after a wait (`auto_retry`). */
export const RETRY_CODES = [
    'rate_limited',
    'abuse_throttled',
    'service_unavailable',
    'upstream_capacity',
];
/** Seconds a 429 or 503 pauses an account when the answer has no `Retry-After`. */
export const DEFAULT_PAUSE_SECONDS = 30;
/** Seconds a 401, 402 or 403 (or the key's daily cap) stops further checks of the account in this process. */
export const STOP_SECONDS = 60;
const MEMO_MS = 10 * 60 * 1000;
const MEMO_MAX = 1000;
export function checkedOrigin(baseUrl) {
    const url = baseUrl.replace(/\/+$/, '');
    if (url === DEFAULT_BASE_URL || url === EU_BASE_URL || LOOPBACK.test(url))
        return url;
    throw new TypeError(`email-validation: baseUrl must be ${DEFAULT_BASE_URL} or ${EU_BASE_URL} (plain http only to localhost, for local testing)`);
}
/** The transport the SDK gets: the configured origin only, our User-Agent, redirects never followed. */
export function taggedFetch(origin, base) {
    return (input, init = {}) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== new URL(origin).origin) {
            return Promise.reject(new TypeError('email-validation: refusing to send the API key to another host'));
        }
        const headers = new Headers(init.headers);
        headers.set('user-agent', USER_AGENT);
        return (base ?? globalThis.fetch)(url, { ...init, headers, redirect: 'manual' });
    };
}
// shared by every run in this process (Trigger.dev may reuse a process for several runs)
const ACCOUNTS = new Map();
/** Test hook: forgets every pause, in-flight check and remembered verdict. */
export function resetAccounts() {
    ACCOUNTS.clear();
}
/** The account a key belongs to, as a map key: the origin and a hash of the key (never the key itself). */
export function accountId(origin, apiKey) {
    return `${origin} ${createHash('sha256').update(apiKey).digest('hex').slice(0, 32)}`;
}
function account(id) {
    let found = ACCOUNTS.get(id);
    if (!found) {
        found = { pause: null, inFlight: new Map(), memo: new Map() };
        ACCOUNTS.set(id, found);
    }
    return found;
}
function isResult(value) {
    return (typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        STATUSES.includes(value.status));
}
/** True when `text` holds 12 or more characters of the key in a row: such a value is never kept. */
function sharesKey(text, key) {
    const run = 12;
    if (key.length < run)
        return key !== '' && text.includes(key);
    for (let i = 0; i + run <= key.length; i++)
        if (text.includes(key.slice(i, i + run)))
            return true;
    return false;
}
/** Our error code as sent (lowercase, digits, `_`), never cleaned into shape: anything else is no code. */
function codeOf(value, key) {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) && !sharesKey(value, key) ? value : '';
}
/** A request id of our shape (`req_` and letters or digits), else null. */
function requestIdOf(value, key) {
    return typeof value === 'string' && /^req_[A-Za-z0-9]{1,60}$/.test(value) && !sharesKey(value, key) ? value : null;
}
/** A copy of a value without any string or name that holds a run of the key (dropped from objects and arrays). */
function withoutKey(value, key) {
    if (typeof value === 'string')
        return sharesKey(value, key) ? undefined : value;
    if (Array.isArray(value))
        return value.map((v) => withoutKey(v, key)).filter((v) => v !== undefined);
    if (value === null || typeof value !== 'object')
        return value;
    const copy = {};
    for (const [name, v] of Object.entries(value)) {
        if (sharesKey(name, key))
            continue; // a name can quote the key too
        const kept = withoutKey(v, key);
        if (kept !== undefined)
            copy[name] = kept;
    }
    return copy;
}
/**
 * The API's result without anything that quotes the key (a broken or hostile proxy in front of our API): such a
 * field is dropped, the reason kept only in our shape and the request id only as ours.
 */
function keyFree(result, key) {
    const copy = withoutKey(result, key);
    copy.reason = typeof copy.reason === 'string' && /^[a-z_]{1,64}$/.test(copy.reason) ? copy.reason : '';
    if (copy.request_id !== undefined) {
        const id = requestIdOf(copy.request_id, key);
        if (id === null)
            delete copy.request_id;
        else
            copy.request_id = id;
    }
    if (copy.did_you_mean === undefined && result.did_you_mean !== undefined)
        copy.did_you_mean = null;
    return copy;
}
function isSdkError(error) {
    if (error instanceof EmailValidationError)
        return true;
    if (!(error instanceof Error))
        return false;
    const f = error;
    return typeof f.code === 'string' && typeof f.status === 'number';
}
/** The SDK error for a check this process gave up on (the SDK's own `timeout` shape). */
function timeoutError() {
    return Object.assign(new Error('The request timed out.'), {
        code: 'timeout',
        status: 0,
        requestId: null,
        retryAfterS: null,
    });
}
/** One request, one attempt, bounded by `timeoutMs` whatever the transport does. */
async function send(client, settings, email, fresh, signal) {
    const deadline = new AbortController();
    const linked = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let timer;
    const expired = new Promise((resolve) => {
        timer = setTimeout(() => {
            resolve('deadline');
            deadline.abort(new Error('email-validation: timeout'));
        }, settings.timeoutMs);
    });
    try {
        const answer = await Promise.race([
            client.validate(email, {
                timeout: settings.checkTimeout,
                ...(fresh ? { fresh: true } : {}),
                requestTimeoutMs: settings.timeoutMs,
                signal: linked,
            }),
            expired,
        ]);
        if (answer === 'deadline')
            return { ok: false, error: timeoutError() };
        if (!isResult(answer)) {
            // a 200 that is not a result (our API sends none) is never handed on as one
            return {
                ok: false,
                error: Object.assign(new Error('unexpected'), {
                    code: 'unexpected_response',
                    status: 200,
                    requestId: null,
                    retryAfterS: null,
                }),
            };
        }
        return { ok: true, result: keyFree(answer, settings.apiKey) };
    }
    catch (error) {
        if (signal?.aborted)
            throw signal.reason ?? error;
        if (deadline.signal.aborted)
            return { ok: false, error: timeoutError() };
        if (isSdkError(error))
            return { ok: false, error };
        throw error;
    }
    finally {
        clearTimeout(timer);
    }
}
const CLIENTS = new WeakMap();
function clientFor(settings) {
    let client = CLIENTS.get(settings);
    if (!client) {
        client = new EmailValidation({
            apiKey: settings.apiKey,
            baseUrl: settings.origin,
            timeoutMs: settings.timeoutMs,
            // one attempt per call: a 429/503 is waited out here, with Trigger.dev's checkpointed wait; nothing else is
            // ever sent twice, because a POST that got no answer may have been charged
            maxRetries: 0,
            fetch: taggedFetch(settings.origin, settings.fetch),
        });
        CLIENTS.set(settings, client);
    }
    return client;
}
function errorOf(error, key) {
    return itemError(codeOf(error.code, key) || 'unexpected_response', {
        httpStatus: error.status || null,
        requestId: requestIdOf(error.requestId, key),
        retryAfterSeconds: typeof error.retryAfterS === 'number' ? error.retryAfterS : null,
    });
}
/** Checks one address (already checked to look like one), waiting out 429/503 pauses within the run's budget. */
export async function checkAddress(settings, email, options) {
    const acct = account(accountId(settings.origin, settings.apiKey));
    const memoKey = memoKeyOf(email);
    if (!options.fresh) {
        const known = acct.memo.get(memoKey);
        if (known && known.expires > Date.now())
            return { stop: false, item: verdict(email, known.result) };
    }
    const flightKey = `${memoKey}\n${options.fresh}\n${settings.checkTimeout}\n${settings.timeoutMs}`;
    for (;;) {
        const pause = acct.pause;
        if (pause && pause.until > Date.now()) {
            if (pause.final)
                return { stop: true, item: { email, checked: false, error: { ...pause.error } } };
            const seconds = Math.max(1, Math.ceil((pause.until - Date.now()) / 1000));
            if (seconds > options.budget.seconds) {
                const code = pause.error.http_status === 503 ? 'service_unavailable' : 'rate_limited';
                return {
                    stop: true,
                    item: {
                        email,
                        checked: false,
                        error: itemError(code, {
                            httpStatus: pause.error.http_status,
                            requestId: pause.error.request_id,
                            retryAfterSeconds: seconds,
                        }),
                    },
                };
            }
            options.budget.seconds -= seconds;
            await options.wait(seconds);
            if (options.signal?.aborted)
                throw options.signal.reason;
            continue;
        }
        let pending = acct.inFlight.get(flightKey);
        const joined = pending !== undefined;
        if (!pending) {
            pending = send(clientFor(settings), settings, email, options.fresh, options.signal);
            acct.inFlight.set(flightKey, pending);
            const mine = pending;
            void mine
                .finally(() => {
                if (acct.inFlight.get(flightKey) === mine)
                    acct.inFlight.delete(flightKey);
            })
                .catch(() => { });
        }
        let answer;
        try {
            answer = await pending;
        }
        catch (error) {
            // the run that sent it was cancelled: its request may have been charged, so this one is not sent again
            if (!joined || options.signal?.aborted)
                throw error;
            return { stop: false, item: { email, checked: false, error: itemError('connection_error') } };
        }
        if (answer.ok) {
            if (DEFINITE.includes(answer.result.status))
                remember(acct, memoKey, answer.result);
            return { stop: false, item: verdict(email, answer.result) };
        }
        const error = errorOf(answer.error, settings.apiKey);
        const status = answer.error.status;
        if ((status === 429 && answer.error.code !== 'key_daily_cap') || status === 503) {
            // ours are never charged: pause the account, then send it again once the pause is over (the loop above waits)
            const seconds = error.retry_after_seconds ?? DEFAULT_PAUSE_SECONDS;
            const until = Date.now() + Math.max(1, seconds) * 1000;
            const current = acct.pause && acct.pause.until > Date.now() ? acct.pause : null;
            // a stop that is still on wins; otherwise the later of the two pauses
            if (!current?.final)
                acct.pause = { until: Math.max(until, current?.until ?? 0), final: false, error };
            // a proxy's answer (without our code and request id) does not say whether the check ran: it may have been
            // charged, so it is not sent again
            if (!RETRY_CODES.includes(error.code) || error.request_id === null) {
                const unclear = itemError('unexpected_response', { httpStatus: status, requestId: error.request_id });
                return { stop: false, item: { email, checked: false, error: unclear } };
            }
            continue;
        }
        if (status === 401 || status === 402 || status === 403 || answer.error.code === 'key_daily_cap') {
            acct.pause = { until: Date.now() + STOP_SECONDS * 1000, final: true, error };
            return { stop: true, item: { email, checked: false, error: { ...error } } };
        }
        return { stop: false, item: { email, checked: false, error } };
    }
}
function verdict(email, result) {
    return { email, checked: true, definite: DEFINITE.includes(result.status), result: structuredClone(result) };
}
function remember(acct, key, result) {
    acct.memo.delete(key);
    acct.memo.set(key, { result: structuredClone(result), expires: Date.now() + MEMO_MS });
    while (acct.memo.size > MEMO_MAX) {
        const oldest = acct.memo.keys().next().value;
        if (oldest === undefined)
            break;
        acct.memo.delete(oldest);
    }
}
/**
 * The same mailbox, as far as the memo and the list's de-duplication go: the domain in lower case, the part before the
 * `@` as it is (its case may name another mailbox). A domain that then holds a final sigma or is not in NFC keeps a key
 * of its own: as typed, with a space.
 */
export function memoKeyOf(email) {
    const at = email.lastIndexOf('@') + 1;
    const domain = email.slice(at).toLowerCase();
    const own = domain.includes('\u03c2') || domain !== domain.normalize('NFC');
    return email.slice(0, at) + (own ? `${email.slice(at)} ` : domain);
}
