import type { LogContext, LogLine } from './types.js';

/**
 * Secret masking, run on every entry before it is queued, so a password,
 * token or private key never leaves the page. It follows the same rules
 * and placeholders as the Tailcove server and the other clients:
 *
 * - in the context, a key that names a secret (`password`, `api_key`,
 *   `Authorization`, `cookies`, ...) loses its whole value to `[redacted]`,
 *   unless the value is null or a boolean;
 * - in the message and every string in the context, credentials known by
 *   their shape (JWTs, AWS key ids, Stripe, GitHub, Slack and Google keys,
 *   private key blocks) become `[key]`, then the value after a secret key
 *   name (`password=...`, `"token": "..."`, `Authorization: ...`) becomes
 *   `[redacted]`.
 *
 * Every scan is a single pass with hand-written loops and bounded lookups,
 * so no input can make it backtrack, and a text that holds none of the
 * hint substrings is returned after two quick regex tests.
 */

export const REDACTED = '[redacted]';
export const MASK_FAILED = '[redacted: masking failed]';

const KEY = '[key]';
const MAX_KEY = 64;
const MAX_SECRET = 512;
const MAX_RUN = 4096;
const MAX_PEM = 16_384;
const MAX_DEPTH = 32;
const PEM_BEGIN = '-----BEGIN ';

const SECRET_KEYS = [
    'pwd',
    'pass',
    'passphrase',
    'auth',
    'cookies',
    'setcookie',
    'jwt',
    'credentials',
    'credential',
    'dsn',
    'connectionstring',
];

const SECRET_SUFFIXES = [
    'password',
    'passwd',
    'secret',
    'token',
    'apikey',
    'privatekey',
    'secretkey',
    'accesskey',
    'secretaccesskey',
    'authorization',
    'cookie',
    'signature',
];

/** Headers whose value is taken after a bare `Name: `. */
const CREDENTIAL_HEADERS = [
    'authorization',
    'proxyauthorization',
    'cookie',
    'setcookie',
    'xapikey',
    'apikey',
    'xauthtoken',
];

/** A secret key name holds one of these, case aside. Plain literals only, so the test is linear. */
const SECRET_HINTS =
    /pass|pwd|secret|token|key|auth|cookie|jwt|session|credential|dsn|connection|signature/i;

/** Every key shape starts with one of these (case-sensitive). */
const KEY_HINTS =
    /eyJ|AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA|AIza|sk_live_|sk_test_|rk_live_|rk_test_|whsec_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox|-----BEGIN /;

/** An AWS access key id: a four-letter kind and 16 upper-case letters or digits. */
const AWS_KEY_ID = /^A(?:KIA|SIA|GPA|IDA|ROA|NPA|NVA|IPA)[A-Z0-9]{16}$/;

/** Stripe secret and restricted keys, Stripe webhook secrets, GitHub tokens. Runs are at most 4096 long. */
const PREFIXED_KEY =
    /^(?:[sr]k_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{30,})$/;

const ALNUM_UNDERSCORE = /^[A-Za-z0-9_]+$/;
const ALNUM_DASH = /^[A-Za-z0-9-]+$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const HAS_ALNUM = /[A-Za-z0-9]/;

/** A–Z, a–z, 0–9, `_`, `-` and `.`: the characters of a key name and of a credential run. */
function isWordChar(code: number): boolean {
    return (
        (code >= 97 && code <= 122) ||
        (code >= 65 && code <= 90) ||
        (code >= 48 && code <= 57) ||
        code === 95 ||
        code === 45 ||
        code === 46
    );
}

export function normalizeKey(key: string): string {
    return key.toLowerCase().replace(/[-_. ]/g, '');
}

/** Normalizes the `secretKeys` option once, at construction. */
export function secretKeySet(keys: readonly string[] | undefined): Set<string> {
    const set = new Set<string>();

    for (const key of keys ?? []) {
        if (typeof key === 'string') {
            const name = normalizeKey(key);

            if (name !== '') {
                set.add(name);
            }
        }
    }

    return set;
}

/**
 * Whether a key names a secret, compared without case, `-`, `_`, `.` or
 * spaces: `DB_PASSWORD`, `x-api-key` and `Set-Cookie` do; `max_tokens`,
 * `token_count` and `password_changed_at` don't.
 */
export function isSecretKey(key: string, extra?: ReadonlySet<string>): boolean {
    if (key === '' || key.length > MAX_KEY) {
        return false;
    }

    const name = normalizeKey(key);

    if (
        SECRET_KEYS.includes(name) ||
        (extra !== undefined && extra.has(name))
    ) {
        return true;
    }

    for (const suffix of SECRET_SUFFIXES) {
        if (name.endsWith(suffix)) {
            return true;
        }
    }

    return false;
}

/** Runs the text rules in order: keys, then secrets. */
export function maskText(text: string, extra?: ReadonlySet<string>): string {
    return text === '' ? text : maskSecretValues(maskKeys(text), extra);
}

/**
 * `key=value`, `"key": "value"` and `Authorization: value` where the key
 * names a secret: the value becomes `[redacted]`. A bare `key: value` in
 * prose ("password: too short") is left alone.
 */
export function maskSecretValues(
    text: string,
    extra?: ReadonlySet<string>,
): string {
    // Extra key names can't be hinted by substring (separators are ignored
    // when matching), so a client with any of them always scans.
    if ((extra === undefined || extra.size === 0) && !SECRET_HINTS.test(text)) {
        return text;
    }

    const length = text.length;
    let out = '';
    let offset = 0;
    let i = 0;

    while (i < length) {
        while (i < length && !isWordChar(text.charCodeAt(i))) {
            i++;
        }

        if (i >= length) {
            break;
        }

        const start = i;

        while (i < length && isWordChar(text.charCodeAt(i))) {
            i++;
        }

        if (i - start > MAX_KEY) {
            continue;
        }

        const before = start > 0 ? text[start - 1] : '';
        const keyQuoted = before === '"' || before === "'";
        let j = i;

        if (keyQuoted && text[j] === before) {
            j++;
        }

        while (text[j] === ' ') {
            j++;
        }

        const delimiter = text[j];

        if (delimiter !== '=' && delimiter !== ':') {
            continue;
        }

        const key = text.slice(start, i);

        if (!isSecretKey(key, extra)) {
            continue;
        }

        j++;

        while (text[j] === ' ') {
            j++;
        }

        const quote = text[j] === '"' || text[j] === "'" ? text[j] : '';
        const header = CREDENTIAL_HEADERS.includes(normalizeKey(key));

        if (delimiter === ':' && !keyQuoted && quote === '' && !header) {
            continue;
        }

        const valueStart = quote === '' ? j : j + 1;

        // Already masked (by an earlier pass or by the app): left as it is,
        // so masking twice changes nothing.
        const placeholder = text.startsWith(REDACTED, valueStart)
            ? REDACTED
            : text.startsWith(KEY, valueStart)
              ? KEY
              : '';

        if (placeholder !== '') {
            i = Math.max(i, valueStart + placeholder.length);

            continue;
        }

        let valueEnd = valueStart;

        if (quote !== '') {
            while (
                valueEnd < length &&
                valueEnd - valueStart < MAX_SECRET &&
                text[valueEnd] !== quote
            ) {
                valueEnd +=
                    text[valueEnd] === '\\' && valueEnd + 1 < length ? 2 : 1;
            }
        } else {
            const stop = header ? ' \t\r\n,;&"\'' : ' \t\r\n,;&"\'}])';

            if (header) {
                const scheme = text
                    .slice(valueStart, valueStart + 7)
                    .toLowerCase();

                if (scheme.startsWith('bearer ')) {
                    valueEnd += 7;
                } else if (scheme.startsWith('basic ')) {
                    valueEnd += 6;
                }
            }

            while (
                valueEnd < length &&
                valueEnd - valueStart < MAX_SECRET &&
                !stop.includes(text[valueEnd])
            ) {
                valueEnd++;
            }
        }

        valueEnd = Math.min(valueEnd, length);

        if (valueEnd > valueStart) {
            out += text.slice(offset, valueStart) + REDACTED;
            offset = valueEnd;
        }

        i = Math.max(i, valueEnd);
    }

    return offset === 0 ? text : out + text.slice(offset);
}

/** Credentials known by their shape, and private key blocks, become `[key]`. */
export function maskKeys(text: string): string {
    if (!KEY_HINTS.test(text)) {
        return text;
    }

    text = maskPemBlocks(text);

    const length = text.length;
    let out = '';
    let offset = 0;
    let i = 0;

    while (i < length) {
        while (i < length && !isWordChar(text.charCodeAt(i))) {
            i++;
        }

        if (i >= length) {
            break;
        }

        const start = i;

        while (i < length && isWordChar(text.charCodeAt(i))) {
            i++;
        }

        let end = i;

        // A full stop or a dash that ends a sentence is not part of the key.
        while (
            end > start &&
            (text[end - 1] === '.' || text[end - 1] === '-')
        ) {
            end--;
        }

        if (end - start > MAX_RUN) {
            continue;
        }

        // An unsigned JWT ends in its own dot (an empty signature): give it back.
        if (
            end < i &&
            end - start < MAX_RUN &&
            text[end] === '.' &&
            text.startsWith('eyJ', start) &&
            countDots(text, start, end) === 1
        ) {
            end++;
        }

        if (end - start >= 16 && isKnownKey(text.slice(start, end))) {
            out += text.slice(offset, start) + KEY;
            offset = end;
        }
    }

    return offset === 0 ? text : out + text.slice(offset);
}

function countDots(text: string, start: number, end: number): number {
    let dots = 0;

    for (let k = start; k < end; k++) {
        if (text.charCodeAt(k) === 46) {
            dots++;
        }
    }

    return dots;
}

/** Base64url with at least one letter or digit (a part of only `-` and `_` doesn't count). */
function isBase64Url(part: string): boolean {
    return BASE64URL.test(part) && HAS_ALNUM.test(part);
}

function isKnownKey(run: string): boolean {
    const length = run.length;

    // A JWT: three base64url parts, the first two at least 10 long, the signature possibly empty.
    if (run.startsWith('eyJ')) {
        const parts = run.split('.');

        return (
            parts.length === 3 &&
            parts[0].length >= 10 &&
            parts[1].length >= 10 &&
            isBase64Url(parts[0]) &&
            isBase64Url(parts[1]) &&
            (parts[2] === '' || isBase64Url(parts[2]))
        );
    }

    if (AWS_KEY_ID.test(run) || PREFIXED_KEY.test(run)) {
        return true;
    }

    // A Google API key: AIza and 35 more.
    if (length === 39 && run.startsWith('AIza')) {
        return isBase64Url(run.slice(4));
    }

    if (run.startsWith('github_pat_')) {
        const rest = run.slice(11);

        return (
            rest.length >= 40 &&
            ALNUM_UNDERSCORE.test(rest) &&
            HAS_ALNUM.test(rest)
        );
    }

    // A Slack token: xoxb-, xoxp-, xoxa-, xoxr-, xoxs-.
    if (
        run.startsWith('xox') &&
        length >= 15 &&
        'bpars'.includes(run[3]) &&
        run[4] === '-'
    ) {
        const rest = run.slice(5);

        return ALNUM_DASH.test(rest) && HAS_ALNUM.test(rest);
    }

    return false;
}

/** `-----BEGIN … PRIVATE KEY-----` up to its END line, or up to 16 KiB when it has none. */
function maskPemBlocks(text: string): string {
    let out = '';
    let offset = 0;
    let begin: number;

    while ((begin = text.indexOf(PEM_BEGIN, offset)) !== -1) {
        const afterBegin = begin + PEM_BEGIN.length;
        const header = text.slice(afterBegin, afterBegin + 80).indexOf('-----');
        const headerEnd = afterBegin + header;

        if (
            header === -1 ||
            !text.slice(begin, headerEnd).endsWith('PRIVATE KEY')
        ) {
            out += text.slice(offset, afterBegin);
            offset = afterBegin;

            continue;
        }

        const bodyStart = headerEnd + 5;
        const body = text.slice(bodyStart, bodyStart + MAX_PEM);
        const endAt = body.indexOf('-----END ');
        const close = endAt === -1 ? -1 : body.indexOf('-----', endAt + 9);

        out += text.slice(offset, begin) + KEY;
        offset = close === -1 ? bodyStart + body.length : bodyStart + close + 5;
    }

    return offset === 0 ? text : out + text.slice(offset);
}

/**
 * Returns a masked copy of the context; the caller's objects are never
 * changed. Plain objects and arrays are walked up to 32 levels deep (deeper
 * levels are left as they are). Anything that serializes itself (a Date,
 * anything with `toJSON`) or a boxed primitive is left alone, so the wire
 * format doesn't change. Shared and circular references are walked once.
 */
export function maskContext(
    context: LogContext,
    extra?: ReadonlySet<string>,
): LogContext {
    return maskValue(context, extra, 1, new Map()) as LogContext;
}

function maskValue(
    value: unknown,
    extra: ReadonlySet<string> | undefined,
    depth: number,
    seen: Map<object, unknown>,
): unknown {
    if (typeof value === 'string') {
        return maskText(value, extra);
    }

    if (
        typeof value !== 'object' ||
        value === null ||
        depth > MAX_DEPTH ||
        !isWalkable(value)
    ) {
        return value;
    }

    const done = seen.get(value);

    if (done !== undefined) {
        return done;
    }

    if (Array.isArray(value)) {
        const copy: unknown[] = [];
        seen.set(value, copy);

        for (let k = 0; k < value.length; k++) {
            copy.push(maskValue(value[k], extra, depth + 1, seen));
        }

        return copy;
    }

    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);

    for (const key of Object.keys(source)) {
        const item = source[key];

        // Null, undefined, booleans and functions say nothing secret
        // (`has_password: true`), and the last two never reach the wire.
        copy[key] =
            item != null &&
            typeof item !== 'boolean' &&
            typeof item !== 'function' &&
            isSecretKey(key, extra)
                ? REDACTED
                : maskValue(item, extra, depth + 1, seen);
    }

    return copy;
}

function isWalkable(value: object): boolean {
    if (Array.isArray(value)) {
        return true;
    }

    return (
        typeof (value as { toJSON?: unknown }).toJSON !== 'function' &&
        !(value instanceof String) &&
        !(value instanceof Number) &&
        !(value instanceof Boolean)
    );
}

/** Masks an entry's message and context. Throws only on an internal error; the client handles that. */
export function maskLine(line: LogLine, extra?: ReadonlySet<string>): LogLine {
    return {
        ...line,
        message:
            typeof line.message === 'string'
                ? maskText(line.message, extra)
                : line.message,
        context: maskContext(line.context, extra),
    };
}
