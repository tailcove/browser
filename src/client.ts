import { pageContext } from './context.js';
import { normalizeLevel } from './levels.js';
import {
    registerForLifecycleFlush,
    unregisterFromLifecycleFlush,
} from './lifecycle.js';
import { MASK_FAILED, maskLine, maskText, secretKeySet } from './mask.js';
import { sendViaBeacon, sendViaFetch } from './transport.js';
import type { LogContext, LogLevel, LogLine, TailcoveOptions } from './types.js';

const DEFAULT_ENDPOINT = 'https://ingest.tailcove.dev/api/v1/browser/logs';
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_BATCH_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 2000;

/**
 * Batches log/error lines in memory and ships them to a Tailcove source's
 * browser ingest endpoint — up to `batchSize` lines or `batchIntervalMs`,
 * whichever comes first, mirroring the other clients' thresholds (scaled
 * down: 20/2s rather than 50/2s, since a browser tab produces far less
 * volume than a server process). Never throws: every public method
 * swallows its own failures and reports them to `onError` if one was
 * given, otherwise drops them silently.
 */
export class Tailcove {
    private readonly endpoint: string;
    private readonly key: string;
    private readonly batchSize: number;
    private readonly batchIntervalMs: number;
    private readonly timeoutMs: number;
    private readonly globalContext: LogContext;
    private readonly enabled: boolean;
    private readonly onError?: (error: unknown) => void;
    private readonly maskSecrets: boolean;
    private readonly secretKeys: Set<string>;
    private readonly beforeSend?: (line: LogLine) => LogLine | null;

    private buffer: LogLine[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: TailcoveOptions) {
        this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
        this.key = options.key;
        this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
        this.batchIntervalMs =
            options.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.globalContext = options.context ?? {};
        this.enabled = options.enabled ?? true;
        this.onError = options.onError;
        this.maskSecrets = options.maskSecrets !== false;
        this.secretKeys = secretKeySet(options.secretKeys);
        this.beforeSend = options.beforeSend;

        registerForLifecycleFlush(this);
    }

    log(level: LogLevel, message: string, context: LogContext = {}): void {
        if (!this.enabled) {
            return;
        }

        try {
            const line = this.prepare({
                message,
                level: normalizeLevel(level),
                context: { ...this.globalContext, ...context },
                host:
                    typeof window !== 'undefined'
                        ? window.location.hostname
                        : '',
                ts: new Date().toISOString(),
            });

            if (line === null) {
                return;
            }

            this.buffer.push(line);

            if (this.buffer.length === 1) {
                this.scheduleFlush();
            }

            if (this.buffer.length >= this.batchSize) {
                void this.flush();
            }
        } catch (error) {
            this.handleError(error);
        }
    }

    debug(message: string, context?: LogContext): void {
        this.log('debug', message, context);
    }

    info(message: string, context?: LogContext): void {
        this.log('info', message, context);
    }

    notice(message: string, context?: LogContext): void {
        this.log('notice', message, context);
    }

    warning(message: string, context?: LogContext): void {
        this.log('warning', message, context);
    }

    /** Alias for warning() — console.warn is the naming a JS/browser caller expects. */
    warn(message: string, context?: LogContext): void {
        this.warning(message, context);
    }

    error(message: string, context?: LogContext): void {
        this.log('error', message, context);
    }

    critical(message: string, context?: LogContext): void {
        this.log('critical', message, context);
    }

    alert(message: string, context?: LogContext): void {
        this.log('alert', message, context);
    }

    emergency(message: string, context?: LogContext): void {
        this.log('emergency', message, context);
    }

    /** Sends whatever is buffered right now via a normal fetch. Safe to call directly. Never throws. */
    async flush(): Promise<void> {
        const batch = this.takeBuffer();

        if (batch === null) {
            return;
        }

        try {
            await sendViaFetch(this.endpoint, this.key, batch, this.timeoutMs);
        } catch (error) {
            this.handleError(error);
        }
    }

    /**
     * Forces a flush using the beacon-first strategy — called on page
     * unload/hide, where a batching timer or an in-flight fetch would
     * otherwise be cancelled before it completes. sendBeacon is what
     * actually needs to fire here, not the regular flush() path: a
     * scheduled setTimeout or a fetch already in flight has no guarantee
     * of running to completion once the page starts unloading.
     */
    flushOnUnload(): void {
        const batch = this.takeBuffer();

        if (batch === null) {
            return;
        }

        const sent = sendViaBeacon(this.endpoint, this.key, batch);

        if (!sent) {
            void sendViaFetch(this.endpoint, this.key, batch, this.timeoutMs).catch(
                (error) => this.handleError(error),
            );
        }
    }

    private takeBuffer(): LogLine[] | null {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }

        if (this.buffer.length === 0) {
            return null;
        }

        const batch = this.buffer;
        this.buffer = [];

        return batch;
    }

    /**
     * Flushes and stops participating in the shared unload/visibilitychange
     * flush (see lifecycle.ts). Call this if you're tearing a client down
     * before the page itself unloads (e.g. a framework adapter unmounting).
     */
    destroy(): void {
        this.flushOnUnload();
        unregisterFromLifecycleFlush(this);
    }

    /**
     * Masks what the app passed in (unless maskSecrets is off), adds the
     * client's own page fields underneath it, then runs beforeSend. The
     * page fields aren't walked, so they arrive as the client made them;
     * only the URL's text is masked, because a query string can carry a
     * reset token. Returns null when the hook drops the line. If masking
     * itself fails, the line goes out with a placeholder message and no
     * context rather than unmasked; if the hook throws or returns something
     * that isn't a line, the masked line is sent as it was.
     */
    private prepare(line: LogLine): LogLine | null {
        const page = pageContext();

        if (this.maskSecrets) {
            try {
                const masked = maskLine(line, this.secretKeys);

                if (typeof page.url === 'string') {
                    page.url = maskText(page.url, this.secretKeys);
                }

                line = { ...masked, context: { ...page, ...masked.context } };
            } catch (error) {
                this.handleError(error);
                line = { ...line, message: MASK_FAILED, context: {} };
            }
        } else {
            line = { ...line, context: { ...page, ...line.context } };
        }

        if (!this.beforeSend) {
            return line;
        }

        try {
            // A copy, so a hook that edits the line and then throws can't
            // change what is sent.
            const result = this.beforeSend({
                ...line,
                context: { ...line.context },
            });

            if (result === null) {
                return null;
            }

            if (
                typeof result === 'object' &&
                typeof result.message === 'string'
            ) {
                return result;
            }

            this.handleError(
                new TypeError(
                    'tailcove: beforeSend must return the line or null',
                ),
            );
        } catch (error) {
            this.handleError(error);
        }

        return line;
    }

    private scheduleFlush(): void {
        if (this.timer) {
            return;
        }

        this.timer = setTimeout(() => {
            void this.flush();
        }, this.batchIntervalMs);
    }

    private handleError(error: unknown): void {
        try {
            this.onError?.(error);
        } catch {
            // onError itself must never be able to throw back into the caller.
        }
    }
}
