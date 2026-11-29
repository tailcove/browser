import { describe, expect, it } from 'vitest';
import {
    isSecretKey,
    maskContext,
    maskKeys,
    maskSecretValues,
    maskText,
    secretKeySet,
} from '../src/mask.js';

// The shared vectors every Tailcove client passes, word for word.
const secretVectors: Array<[string, string]> = [
    [
        'GET /reset?email=a&token=abc123&x=1',
        'GET /reset?email=a&token=[redacted]&x=1',
    ],
    [
        'level=info db_password=hunter2 user=ada',
        'level=info db_password=[redacted] user=ada',
    ],
    [
        '{"user":"ada","password":"hunter 2","ok":true}',
        '{"user":"ada","password":"[redacted]","ok":true}',
    ],
    ['{"api_key": 12345, "n": 1}', '{"api_key": [redacted], "n": 1}'],
    ['{"secret":"a\\"b","n":1}', '{"secret":"[redacted]","n":1}'],
    ['Authorization: Bearer abc.def', 'Authorization: [redacted]'],
    ['Cookie: session=abc; theme=dark', 'Cookie: [redacted]; theme=dark'],
    ['X-Api-Key: k_123', 'X-Api-Key: [redacted]'],
    [
        'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG',
        'AWS_SECRET_ACCESS_KEY=[redacted]',
    ],
    ['password: too short', 'password: too short'],
    ['max_tokens=300 token_count=12', 'max_tokens=300 token_count=12'],
    ['notpassword=1 xpassword', 'notpassword=[redacted] xpassword'],
];

const keyVectors: Array<[string, string]> = [
    [
        'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl.',
        'jwt [key].',
    ],
    ['eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NSJ9.', '[key]'],
    ['key AKIAIOSFODNN7EXAMPLE used', 'key [key] used'],
    [
        'sk_live_51Hx2abcDEF123ghiJKL and whsec_abcdefghij1234567890XYZ',
        '[key] and [key]',
    ],
    ['ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789', '[key]'],
    [
        'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ',
        '[key]',
    ],
    ['xoxb-1234567890-abcdefghij', '[key]'],
    ['AIzaSyA1234567890abcdefghijklmnopqrstuv', '[key]'],
    [
        'k=-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nIBAAK\n-----END RSA PRIVATE KEY----- done',
        'k=[key] done',
    ],
    [
        '-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----',
        '-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----',
    ],
    ['pk_live_51Hx2abcDEF123ghiJKL', 'pk_live_51Hx2abcDEF123ghiJKL'],
    [
        'eyJ is not a token, AKIA too short, sk_live_x',
        'eyJ is not a token, AKIA too short, sk_live_x',
    ],
];

describe('isSecretKey', () => {
    it.each([
        'DB_PASSWORD',
        'x-api-key',
        'apiKey',
        'aws.secret_access_key',
        'Set-Cookie',
        'csrf_token',
        'client_secret',
        'privateKey',
        'pwd',
        'cookies',
    ])('treats %s as secret', (key) => {
        expect(isSecretKey(key)).toBe(true);
    });

    it.each([
        'max_tokens',
        'token_count',
        'password_changed_at',
        'user',
        'secretary',
        'tokens',
        'has_password_reset',
        'session_id',
        'sessionId',
        '',
    ])('does not treat "%s" as secret', (key) => {
        expect(isSecretKey(key)).toBe(false);
    });

    it('ignores names longer than 64 characters', () => {
        expect(isSecretKey(`${'a'.repeat(57)}password`)).toBe(false);
        expect(isSecretKey(`${'a'.repeat(56)}password`)).toBe(true);
    });

    it('matches extra keys as whole, normalized names', () => {
        const extra = secretKeySet(['customer_ssn']);

        expect(isSecretKey('Customer-SSN', extra)).toBe(true);
        expect(isSecretKey('customerssn', extra)).toBe(true);
        expect(isSecretKey('old_customer_ssn', extra)).toBe(false);
    });
});

describe('secrets on text', () => {
    it.each(secretVectors)('%s', (input, output) => {
        expect(maskSecretValues(input)).toBe(output);
        expect(maskText(input)).toBe(output);
    });
});

describe('keys on text', () => {
    it.each(keyVectors)('%s', (input, output) => {
        expect(maskKeys(input)).toBe(output);
        expect(maskText(input)).toBe(output);
    });
});

describe('masking twice changes nothing', () => {
    it.each([
        'GET /reset?token=[redacted]&x=1',
        'api_key=[key] next',
        '{"password":"[redacted]","n":1}',
        'Authorization: [redacted]',
    ])('leaves the already masked %s unchanged', (input) => {
        expect(maskText(input)).toBe(input);
    });

    it.each([...secretVectors, ...keyVectors])(
        'mask(mask(x)) == mask(x) for %s',
        (input) => {
            const once = maskText(input);

            expect(maskText(once)).toBe(once);
        },
    );

    it('holds for the context vector', () => {
        const once = maskContext({
            request: { headers: { Authorization: 'Bearer abc' } },
            note: 'key sk_live_51Hx2abcDEF123ghiJKL here, token=abc',
            api_key: 'x',
        });

        expect(maskContext(once)).toEqual(once);
    });
});

describe('maskContext', () => {
    it('masks the shared context vector', () => {
        const context = JSON.parse(
            '{"request":{"headers":{"Authorization":"Bearer abc","Accept":"json"},"cookies":{"sid":"x","theme":"dark"}},"user":{"id":7,"DB_PASSWORD":1234,"has_password":true,"api_key":null},"note":"key sk_live_51Hx2abcDEF123ghiJKL here","max_tokens":300}',
        ) as Record<string, unknown>;

        expect(maskText('GET /login?token=abc123')).toBe(
            'GET /login?token=[redacted]',
        );
        expect(JSON.stringify(maskContext(context))).toBe(
            '{"request":{"headers":{"Authorization":"[redacted]","Accept":"json"},"cookies":"[redacted]"},"user":{"id":7,"DB_PASSWORD":"[redacted]","has_password":true,"api_key":null},"note":"key [key] here","max_tokens":300}',
        );
    });

    it("never changes the caller's objects", () => {
        const headers = { Authorization: 'Bearer abc' };
        const list = ['token=abc'];
        const context = { request: { headers }, list };

        const masked = maskContext(context);

        expect(headers.Authorization).toBe('Bearer abc');
        expect(list[0]).toBe('token=abc');
        expect(masked).toEqual({
            request: { headers: { Authorization: '[redacted]' } },
            list: ['token=[redacted]'],
        });
    });

    it('walks lists, applying only the text rules to their items', () => {
        expect(
            maskContext({
                items: [
                    'password=x',
                    3,
                    { secret: 'y' },
                    ['sk_live_51Hx2abcDEF123ghiJKL'],
                ],
            }),
        ).toEqual({
            items: [
                'password=[redacted]',
                3,
                { secret: '[redacted]' },
                ['[key]'],
            ],
        });
    });

    it('leaves levels deeper than 32 as they are', () => {
        // levels[0] is the top of the context (level 1), the last one holds a password.
        const levels: Array<Record<string, unknown>> = [{ password: 'deep' }];

        for (let level = 0; level < 40; level++) {
            levels.unshift({ next: levels[0] });
        }

        let masked = maskContext(levels[0]);

        for (let level = 1; level <= 32; level++) {
            expect(masked).not.toBe(levels[level - 1]);
            masked = masked.next as Record<string, unknown>;
        }

        expect(masked).toBe(levels[32]);
        expect(levels[levels.length - 1].password).toBe('deep');
    });

    it('leaves values that serialize themselves alone', () => {
        const when = new Date('2026-01-01T00:00:00Z');
        const masked = maskContext({ when, api_token: when });

        expect(masked.when).toBe(when);
        expect(masked.api_token).toBe('[redacted]');
    });

    it('survives circular and shared references', () => {
        const shared = { token: 'x' };
        const circular: Record<string, unknown> = { a: shared, b: shared };
        circular.self = circular;

        const masked = maskContext(circular) as Record<
            string,
            Record<string, unknown>
        >;

        expect(masked.a).toEqual({ token: '[redacted]' });
        expect(masked.a).toBe(masked.b);
        expect(masked.self).toBe(masked);
    });

    it('stays cheap on a wide graph of shared objects', () => {
        // Each level points at the next one twice: walked naively that is 2^32 visits.
        let node: Record<string, unknown> = { token: 'x' };

        for (let level = 0; level < 32; level++) {
            node = { left: node, right: node };
        }

        const started = performance.now();
        maskContext(node);

        expect(performance.now() - started).toBeLessThan(1000);
    });
});

describe('hostile input', () => {
    const size = 200 * 1024;

    it.each([
        ['password=', 'password='.repeat(Math.ceil(size / 9))],
        ['"token": "', '"token": "'.repeat(Math.ceil(size / 10))],
        ['eyJ', 'eyJ'.repeat(Math.ceil(size / 3))],
        ['-----BEGIN ', '-----BEGIN '.repeat(Math.ceil(size / 11))],
        [
            '-----BEGIN RSA PRIVATE KEY-----',
            '-----BEGIN RSA PRIVATE KEY-----'.repeat(Math.ceil(size / 31)),
        ],
        ['eyJ with dots', 'eyJaaaaaaaaaa.'.repeat(Math.ceil(size / 14))],
        [
            'Authorization: Bearer ',
            'Authorization: Bearer '.repeat(Math.ceil(size / 22)),
        ],
    ])('finishes 200 KB of %s well under a second', (_name, input) => {
        const started = performance.now();
        maskText(input);
        maskContext({ value: input, password: input });

        expect(performance.now() - started).toBeLessThan(1000);
    });
});
