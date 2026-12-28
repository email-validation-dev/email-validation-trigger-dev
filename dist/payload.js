/**
 * The tasks' payloads, checked value by value. These are `schemaTask` custom parsers (Trigger.dev docs, "schemaTask":
 * a function that returns the parsed payload or throws): `.trigger()` throws at once on a bad payload, and a run whose
 * payload does not parse fails with `TaskPayloadParsedError` and is not retried, so nothing is sent.
 */
/** The most entries one list run takes (after comma lists are split). Larger lists: our bulk API. */
export const MAX_LIST = 10_000;
/** The longest address the API takes (RFC 5321 path limit). */
const MAX_ADDRESS = 254;
const LIST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
// a link is never an address: `mailto:`, `https://…`, `//host/…`
const LINK = /^[a-z][a-z0-9+.-]*:|\/\//i;
function object(data, what) {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        throw new TypeError(`email-validation: the ${what} payload must be an object`);
    }
    return data;
}
function only(payload, keys, what) {
    for (const key of Object.keys(payload)) {
        if (!keys.includes(key))
            throw new TypeError(`email-validation: unknown field "${key}" in the ${what} payload`);
    }
}
function fresh(value) {
    if (value === undefined || value === null)
        return false;
    if (typeof value !== 'boolean')
        throw new TypeError('email-validation: fresh must be true or false');
    return value;
}
/** The address as sent: trimmed; `null` when the value is not one (not text, empty, a link, no single @). */
export function asAddress(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.trim();
    if (text === '' || text.length > MAX_ADDRESS || /\s/.test(text) || LINK.test(text))
        return null;
    const at = text.lastIndexOf('@');
    if (at <= 0 || at === text.length - 1 || text.indexOf('@') !== at)
        return null;
    return text;
}
export function parseValidateEmail(data) {
    const payload = object(data, 'validate-email');
    only(payload, ['email', 'fresh'], 'validate-email');
    if (typeof payload.email !== 'string')
        throw new TypeError('email-validation: email must be a string');
    return { email: payload.email, fresh: fresh(payload.fresh) };
}
/** The entries of a parsed list payload: one per value given, in order, `null` for a value that is not text. */
export function listEntries(payload) {
    const given = payload.emails;
    const entries = [];
    if (typeof given === 'string')
        entries.push(...split(given));
    else {
        for (const value of given) {
            // a comma list inside one entry is several entries; anything that is not text stays one entry with no address
            if (typeof value === 'string' && /[,;\r\n]/.test(value))
                entries.push(...split(value));
            else
                entries.push(typeof value === 'string' ? value : null);
            if (entries.length > MAX_LIST)
                break;
        }
    }
    return entries;
}
/** Splits text on commas, semicolons and line breaks; blank pieces are dropped. */
function split(text) {
    return text
        .split(/[,;\r\n]+/)
        .map((piece) => piece.trim())
        .filter((piece) => piece !== '');
}
export function parseValidateList(data) {
    const payload = object(data, 'validate-list');
    only(payload, ['emails', 'listId', 'fresh'], 'validate-list');
    if (typeof payload.emails !== 'string' && !Array.isArray(payload.emails)) {
        throw new TypeError('email-validation: emails must be an array of addresses or a comma separated string');
    }
    const entries = listEntries({ emails: payload.emails });
    if (entries.length === 0)
        throw new TypeError('email-validation: emails is empty');
    if (entries.length > MAX_LIST)
        throw new TypeError(`email-validation: at most ${MAX_LIST} addresses per run`);
    let listId = null;
    if (payload.listId !== undefined && payload.listId !== null) {
        if (typeof payload.listId !== 'string' || !LIST_ID.test(payload.listId)) {
            throw new TypeError('email-validation: listId must be 1 to 128 letters, digits, ".", "_", ":" or "-"');
        }
        listId = payload.listId;
    }
    return { emails: entries, listId, fresh: fresh(payload.fresh) };
}
export function parseChunk(data) {
    const payload = object(data, 'validate-list-chunk');
    only(payload, ['emails', 'fresh', 'parentRunId'], 'validate-list-chunk');
    const emails = payload.emails;
    if (!Array.isArray(emails) || emails.length === 0 || emails.length > 1000 || emails.some((e) => asAddress(e) !== e)) {
        throw new TypeError('email-validation: emails must be 1 to 1000 addresses');
    }
    if (typeof payload.parentRunId !== 'string' || payload.parentRunId === '') {
        throw new TypeError('email-validation: parentRunId must be a run id');
    }
    return { emails: emails, fresh: fresh(payload.fresh), parentRunId: payload.parentRunId };
}
