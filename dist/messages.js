/**
 * What a run's output says when an address got no verdict: our own fixed text per code, never the API's message, the
 * key or the address. An item without `status` is never a verdict: a timeout, a lost connection or a refusal says
 * nothing about whether the address can receive mail.
 */
const MAY_HAVE_BEEN_USED = 'The request may still have reached the service and used a credit.';
const TEXT = {
    timeout: `No answer in time, so the address was not checked; this says nothing about whether it can receive mail. ${MAY_HAVE_BEEN_USED}`,
    connection_error: `The email-validation.org API could not be reached, so the address was not checked; this says nothing about whether it can receive mail. ${MAY_HAVE_BEEN_USED}`,
    unexpected_response: `The API gave an answer this task could not read, so the address was not checked. ${MAY_HAVE_BEEN_USED}`,
    internal_error: `The API had an internal error, so the address was not checked. ${MAY_HAVE_BEEN_USED}`,
    unauthorized: 'The API key was refused (wrong or revoked), so the address was not checked. Set a valid key in EV_API_KEY.',
    insufficient_credits: 'The email-validation.org account has no credits left, so the address was not checked and nothing was charged. Add credits in the dashboard.',
    forbidden: 'This API key or account may not validate addresses (for example the key lacks the "Validate addresses" permission), so the address was not checked.',
    forbidden_origin: 'This API key may not be used from here, so the address was not checked. Use a server key.',
    key_daily_cap: 'This API key has reached its daily limit of checks, so the address was not checked. The limit resets the next day.',
    rate_limited: 'Too many checks in a short time, and the wait allowed for this run ran out, so the address was not checked. Nothing was charged.',
    service_unavailable: 'The service stayed busy or unavailable for longer than this run may wait, so the address was not checked. Nothing was charged.',
    invalid_request: 'The API refused the request as malformed, so the address was not checked.',
    not_an_address: 'This value is not an email address (empty, not text, a link, or without one @), so nothing was sent.',
    not_sent: 'The run stopped before this address was sent (see `stopped`), so it was not checked and nothing was charged. Run the list again with the same listId to check what is left.',
    chunk_failed: `The run that checked this part of the list failed or was cancelled before it reported back, so its addresses have no answer, and the list stopped there. ${MAY_HAVE_BEEN_USED}`,
    chunk_not_started: 'The run for this part of the list expired or was cancelled before it started, so nothing of it was sent or charged, and the list stopped there. Run the list again with the same listId to check what is left.',
    not_configured: 'The task has no usable API key (EV_API_KEY, a server key of email-validation.org: not a browser key), so nothing was sent.',
};
// a 429 or 503 is never charged; codes that only a changed key or account can fix are not worth sending again as is
const RETRYABLE = new Set(['internal_error', 'rate_limited', 'service_unavailable', 'not_sent', 'chunk_not_started']);
export function itemError(code, extra = {}) {
    const status = extra.httpStatus ?? null;
    const unread = code === 'timeout' || code === 'connection_error' || code === 'unexpected_response' || code === 'chunk_failed';
    // no answer, an unreadable one, or a 5xx that is not a 503 (an edge 502/504 can follow a request that was charged)
    const maybePaid = unread || (status !== null && status >= 500 && status !== 503);
    return {
        code,
        message: TEXT[code] ?? `The API answered with an error (${code}), so the address was not checked.`,
        can_retry: RETRYABLE.has(code) && !maybePaid, // what may have been paid is never marked for another try
        may_have_used_credit: maybePaid,
        retry_after_seconds: extra.retryAfterSeconds ?? null,
        http_status: status,
        request_id: extra.requestId ?? null,
    };
}
