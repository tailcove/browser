import { afterEach, describe, expect, it, vi } from 'vitest';
import { installAutoCapture } from '../src/capture.js';
import { Tailcove } from '../src/client.js';
import { reportGlobalError } from '../src/nextjs.js';
import type { LogLine } from '../src/types.js';
import { linesFromCall, stubFetchOk } from './helpers.js';

const STRIPE_KEY = 'sk_live_51Hx2abcDEF123ghiJKL';

window.addEventListener('error', (event) => {
    event.preventDefault();
});

async function sentLines(
    client: Tailcove,
    fetchMock: ReturnType<typeof stubFetchOk>,
): Promise<LogLine[]> {
    await client.flush();

    return fetchMock.mock.calls.length === 0
        ? []
        : (linesFromCall(fetchMock) as LogLine[]);
}

describe('secret masking in the client', () => {
    const originalConsoleError = console.error;

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        console.error = originalConsoleError;
        window.history.replaceState(null, '', '/');
    });

    it('masks the message and context by default, page url included', async () => {
        const fetchMock = stubFetchOk();
        window.history.replaceState(null, '', '/reset?token=abc123&step=2');
        const client = new Tailcove({ key: 'k' });

        client.error('GET /login?token=abc123', {
            request: {
                headers: { Authorization: 'Bearer abc', Accept: 'json' },
                cookies: { sid: 'x', theme: 'dark' },
            },
            user: {
                id: 7,
                DB_PASSWORD: 1234,
                has_password: true,
                api_key: null,
            },
            note: `key ${STRIPE_KEY} here`,
            max_tokens: 300,
        });

        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('GET /login?token=[redacted]');
        expect(line.context).toMatchObject({
            url: expect.stringContaining('/reset?token=[redacted]&step=2'),
            request: {
                headers: { Authorization: '[redacted]', Accept: 'json' },
                cookies: '[redacted]',
            },
            user: {
                id: 7,
                DB_PASSWORD: '[redacted]',
                has_password: true,
                api_key: null,
            },
            note: 'key [key] here',
            max_tokens: 300,
        });
    });

    it("doesn't change the caller's context object", async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k' });
        const context = { account: { password: 'hunter2' } };

        client.info('signed in', context);
        const [line] = await sentLines(client, fetchMock);

        expect(context.account.password).toBe('hunter2');
        expect(line.context.account).toEqual({ password: '[redacted]' });
    });

    it("sends session ids and the client's own page fields intact", async () => {
        const fetchMock = stubFetchOk();
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
            'Mozilla/5.0 (token=abc123) Test/1.0',
        );
        const client = new Tailcove({
            key: 'k',
            context: { session_id: 'sess_01jbx5q8k7' },
        });

        client.info('page view', { sessionId: 'abc123' });
        const [line] = await sentLines(client, fetchMock);

        expect(line.context).toMatchObject({
            session_id: 'sess_01jbx5q8k7',
            sessionId: 'abc123',
            userAgent: 'Mozilla/5.0 (token=abc123) Test/1.0',
            viewport: { width: window.innerWidth, height: window.innerHeight },
        });
    });

    it('masks the global context too', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k', context: { apiToken: 'abc' } });

        client.info('hello');
        const [line] = await sentLines(client, fetchMock);

        expect(line.context.apiToken).toBe('[redacted]');
    });

    it('sends everything unchanged with maskSecrets: false', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k', maskSecrets: false });

        client.error('token=abc123', { password: 'hunter2', note: STRIPE_KEY });
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('token=abc123');
        expect(line.context).toMatchObject({
            password: 'hunter2',
            note: STRIPE_KEY,
        });
    });

    it('masks extra keys from secretKeys, in the context and in text', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k', secretKeys: ['customer_ssn'] });

        client.info('lookup customer_ssn=123-45-6789 done', {
            customer_ssn: '123-45-6789',
            customer: 'ada',
        });
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('lookup customer_ssn=[redacted] done');
        expect(line.context).toMatchObject({
            customer_ssn: '[redacted]',
            customer: 'ada',
        });
    });

    it('a captured console.error carrying a token is masked', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k' });

        installAutoCapture(client, { captureConsoleErrors: true });
        console.error(
            'request failed: Authorization: Bearer abc.def',
            `retry with ${STRIPE_KEY}`,
        );

        const [line] = await sentLines(client, fetchMock);
        const exception = line.context.exception as { message: string };

        expect(line.message).toBe(
            'request failed: Authorization: [redacted] retry with [key]',
        );
        expect(exception.message).toBe(
            'request failed: Authorization: [redacted]',
        );
    });

    it('a captured window error has its message and trace masked', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k' });
        const error = new TypeError(`bad key ${STRIPE_KEY}`);
        error.stack = [
            `TypeError: bad key ${STRIPE_KEY}`,
            '    at load (https://app.example/main.js?token=abc123:10:5)',
            '    at https://app.example/vendor.js:1:1',
        ].join('\n');

        installAutoCapture(client, { captureWindowErrors: true });
        window.dispatchEvent(new ErrorEvent('error', { error }));

        const [line] = await sentLines(client, fetchMock);
        const exception = line.context.exception as {
            message: string;
            location: string;
            trace: string[];
        };

        expect(line.message).toBe('bad key [key]');
        expect(exception.message).toBe('bad key [key]');
        expect(exception.trace[0]).toBe(
            'at load (https://app.example/main.js?token=[redacted])',
        );
        expect(exception.trace[1]).toBe('at https://app.example/vendor.js:1:1');
        expect(exception.location).not.toContain('abc123');
    });

    it('the Next.js helper is masked too', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({ key: 'k' });

        reportGlobalError(client, new Error('session_token=abc123 expired'));
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('session_token=[redacted] expired');
    });

    it('sends a placeholder, never the raw line, when masking itself fails', async () => {
        const fetchMock = stubFetchOk();
        const onError = vi.fn();
        const client = new Tailcove({ key: 'k', onError });
        const hostile = {};
        Object.defineProperty(hostile, 'boom', {
            enumerable: true,
            get() {
                throw new Error('getter blew up');
            },
        });

        client.error('password=hunter2', { hostile });
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('[redacted: masking failed]');
        expect(line.context).toEqual({});
        expect(onError).toHaveBeenCalledTimes(1);
    });
});

describe('beforeSend', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('runs after masking and can change the line', async () => {
        const fetchMock = stubFetchOk();
        const seen: string[] = [];
        const client = new Tailcove({
            key: 'k',
            beforeSend: (line) => {
                seen.push(line.message);

                return {
                    ...line,
                    message: `${line.message}!`,
                    context: { ...line.context, release: '1.2.3' },
                };
            },
        });

        client.info('token=abc123');
        const [line] = await sentLines(client, fetchMock);

        expect(seen).toEqual(['token=[redacted]']);
        expect(line.message).toBe('token=[redacted]!');
        expect(line.context.release).toBe('1.2.3');
    });

    it('drops the line when it returns null', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({
            key: 'k',
            beforeSend: (line) =>
                line.message.startsWith('noise') ? null : line,
        });

        client.info('noise from an extension');
        client.info('kept');
        const lines = await sentLines(client, fetchMock);

        expect(lines.map((line) => line.message)).toEqual(['kept']);
    });

    it('a throwing hook loses nothing: the masked line is sent as it was and onError hears about it', async () => {
        const fetchMock = stubFetchOk();
        const onError = vi.fn();
        const failure = new Error('hook blew up');
        const client = new Tailcove({
            key: 'k',
            onError,
            beforeSend: (line) => {
                line.message = 'changed';
                line.context.extra = 'changed';
                throw failure;
            },
        });

        client.info('password=hunter2');
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('password=[redacted]');
        expect(line.context.extra).toBeUndefined();
        expect(onError).toHaveBeenCalledWith(failure);
    });

    it('a hook that returns something other than a line is reported and the line still goes out', async () => {
        const fetchMock = stubFetchOk();
        const onError = vi.fn();
        const client = new Tailcove({
            key: 'k',
            onError,
            beforeSend: (() => undefined) as unknown as (
                line: LogLine,
            ) => LogLine | null,
        });

        client.info('hello');
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('hello');
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it('still runs with maskSecrets: false', async () => {
        const fetchMock = stubFetchOk();
        const client = new Tailcove({
            key: 'k',
            maskSecrets: false,
            beforeSend: (line) => ({
                ...line,
                message: line.message.replace('hunter2', '***'),
            }),
        });

        client.info('password=hunter2');
        const [line] = await sentLines(client, fetchMock);

        expect(line.message).toBe('password=***');
    });
});
