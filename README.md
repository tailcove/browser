<a href="https://tailcove.dev/docs/sending-logs/browser"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/browser-dark.svg"><source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/browser-light.svg"><img alt="@tailcove/browser: Tailcove for Browser. Version, runtime support, size and license." src="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/browser-dark.svg" width="100%"></picture></a>

<p align="center">
  <a href="https://tailcove.dev/docs/sending-logs/browser">Documentation</a> &nbsp;·&nbsp;
  <a href="https://tailcove.dev/register">Get started free</a> &nbsp;·&nbsp;
  <a href="https://www.npmjs.com/package/@tailcove/browser">View on npm</a> &nbsp;·&nbsp;
  <a href="https://github.com/tailcove/browser/issues/new/choose">Report a bug</a>
</p>

<h3 align="center">Send logs and frontend errors from the browser to Tailcove.</h3>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/features-browser-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/features-browser-light.svg">
  <img alt="@tailcove/browser features" src="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/features-browser-dark.svg" width="100%">
</picture>

## Install

**With a bundler**

```bash
npm install @tailcove/browser
```

**With a plain `<script>` tag (no build step)**

```html
<script src="https://unpkg.com/@tailcove/browser/dist/tailcove.umd.global.js"></script>
```

## Quick start

**1. Get a browser key.** In your [Tailcove dashboard](https://tailcove.dev), open your source's **Settings** tab and create a browser key. Add the websites that may use it under allowed origins.

> A browser key is **meant to be public**. It ships in your front-end code, so don't treat it like a password. Access is controlled by the allowed origins you set. This is different from the server-side ingest token used by `@tailcove/node`, which must stay secret.

**2. Send your first log.**

```ts
import { init } from '@tailcove/browser';

const tailcove = init({ key: 'your-browser-key' });

tailcove.error('checkout failed', { orderId: 99 });
```

With the script tag, the same code looks like this:

```html
<script>
  const tailcove = Tailcove.init({ key: 'your-browser-key' });
  tailcove.error('checkout failed');
</script>
```

**3. Open Tailcove.** Your lines appear in search and live tail within a couple of seconds.

Level helpers are `debug`, `info`, `notice`, `warning` (with `warn` as a console-style alias), `error`, `critical`, `alert` and `emergency`. You can also call `log(level, message, context)` directly.

## Catch errors automatically

Nothing is captured until you ask for it. A client that records everything by default is a noisy one, so each switch is off to begin with:

```ts
const tailcove = init({
    key: 'your-browser-key',
    captureWindowErrors: true,        // uncaught errors (window.onerror)
    captureUnhandledRejections: true, // unhandled promise rejections
    captureConsoleErrors: true,       // console.error(...) calls
    consoleSampleRate: 0.1,           // keep 10% of console.error calls
});
```

Captured errors use the same structured shape as every Tailcove client (`class`, `message`, `location`, `trace`). A browser `TypeError` therefore groups into the same issue as a matching error from your server.

`location` comes from the first stack frame, so it is only meaningful for unminified builds. Source map support is not included yet.

## Secrets are masked before sending

Passwords, tokens and keys are masked in the browser, before a line is queued, so they never cross the network. It's on by default and covers everything the client sends: your own calls, captured errors with their stack traces, console errors and the page URL.

A context field whose name says it holds a secret, such as `password`, `api_key`, `Authorization`, `cookies` or `csrf_token`, becomes `[redacted]`. `null` and booleans are kept, so `has_password: true` still comes through. In the message and in every string in the context, the value after a secret name is masked too: `/reset?token=abc123` is sent as `/reset?token=[redacted]`, and the same goes for `"password": "..."` and `Authorization: Bearer ...`. Keys with a known format become `[key]` wherever they appear. That covers JWTs, AWS access key ids, Stripe secret keys, GitHub, Slack and Google API tokens, and private key blocks.

Add your own field names with `secretKeys`, or turn masking off with `maskSecrets: false`.

To change or drop lines yourself, pass `beforeSend`. It runs after masking and gets the line that's about to be queued. Return the line to send it, or `null` to drop it:

```ts
const tailcove = init({
    key: 'your-browser-key',
    secretKeys: ['customer_ssn'],
    beforeSend(line) {
        if (line.message.startsWith('ResizeObserver loop')) {
            return null; // harmless browser noise
        }

        return { ...line, context: { ...line.context, release: '2026.11.29' } };
    },
});
```

If `beforeSend` throws, the error goes to `onError` and the masked line is sent as it was, so a bug in the hook doesn't cost you the log.

## Options

| Option | Default | What it does |
|---|---|---|
| `key` | — | Your source's browser key. **Required.** |
| `endpoint` | `https://ingest.tailcove.dev/api/v1/browser/logs` | The ingest URL. Only change this if you self-host. |
| `batchSize` | `20` | Send once this many lines are buffered. |
| `batchIntervalMs` | `2000` | Send once this many milliseconds have passed since the first buffered line. |
| `timeoutMs` | `2000` | How long a delivery attempt may take before giving up. |
| `context` | `{}` | Fields added to every line. Per-call context wins if keys clash. |
| `enabled` | `true` | Set `false` to turn the client off. Nothing is buffered or sent. |
| `onError` | — | Called with the error when a batch fails to send or `beforeSend` throws. Without it, failures are dropped silently. |
| `captureWindowErrors` | `false` | Capture uncaught errors. |
| `captureUnhandledRejections` | `false` | Capture unhandled promise rejections. |
| `captureConsoleErrors` | `false` | Capture `console.error(...)` calls. |
| `consoleSampleRate` | `1` | Fraction of `console.error` calls kept when `captureConsoleErrors` is on. |
| `traceLimit` | `10` | Stack frames kept for each captured error. |
| `maskSecrets` | `true` | Mask passwords, tokens and keys before a line is queued. Set `false` to send lines exactly as logged. |
| `secretKeys` | `[]` | Extra field names to treat as secret, like `customer_ssn`. Case, `-`, `_`, `.` and spaces are ignored. |
| `beforeSend` | — | Called with each line after masking. Return the line, changed or not, or `null` to drop it. |

## What gets added automatically

| Field | Value |
|---|---|
| `url` | `window.location.href` |
| `userAgent` | `navigator.userAgent` |
| `viewport` | `{ width, height }` |

Add your own fields to every line with the `context` option, for example `userId` or `plan`.

## Frameworks

### React

```tsx
import { ErrorBoundary, TailcoveProvider } from '@tailcove/browser/react';

function App() {
    return (
        <TailcoveProvider options={{ key: 'your-browser-key' }}>
            <ErrorBoundary fallback={<p>Something went wrong.</p>}>
                <YourApp />
            </ErrorBoundary>
        </TailcoveProvider>
    );
}
```

`ErrorBoundary` also takes an explicit `client` prop, and `fallback` can be a function, `(error) => ...`, if you want to show the error.

### Vue

```ts
import { createApp } from 'vue';
import TailcovePlugin from '@tailcove/browser/vue';

const app = createApp(App);
app.use(TailcovePlugin, { key: 'your-browser-key' });
```

The plugin hooks `app.config.errorHandler` and chains any handler you already registered.

### Svelte (SvelteKit)

```ts
// src/hooks.client.ts
import { createTailcoveHandleError } from '@tailcove/browser/svelte';

export const handleError = createTailcoveHandleError({ key: 'your-browser-key' });
```

### Next.js

```ts
// instrumentation-client.ts
import { init } from '@tailcove/browser/nextjs';

export const tailcove = init({ key: 'your-browser-key' });
```

```tsx
// app/global-error.tsx
'use client';
import { useEffect } from 'react';
import { reportGlobalError } from '@tailcove/browser/nextjs';
import { tailcove } from '../instrumentation-client';

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
    useEffect(() => reportGlobalError(tailcove, error), [error]);

    return (
        <html>
            <body>Something went wrong.</body>
        </html>
    );
}
```

`@tailcove/browser/nextjs` runs in the browser only. A full-stack Next.js app wants this package for the browser bundle and [`@tailcove/node`](https://github.com/tailcove/node) for route handlers, server components and middleware.

## How delivery works

Normal calls are batched and sent with `fetch`. When the tab is hidden or the page is leaving (`visibilitychange` to `hidden`, or `pagehide`), the client flushes with `navigator.sendBeacon` instead, because a request already in flight or a timer that has not fired can be cut off while the page unloads, but a beacon is not. If `sendBeacon` is unavailable or rejects the payload, it falls back to `fetch` with `keepalive: true`.

Several clients on one page share a single set of unload listeners. To remove a client early, for example when a framework adapter unmounts, call `client.destroy()`. It flushes first, then detaches.

Network errors and non-2xx responses never throw into your page. They go to `onError` if you set one, and are dropped otherwise.

## Help and feedback

- **Docs:** [tailcove.dev/docs/sending-logs/browser](https://tailcove.dev/docs/sending-logs/browser)
- **Bugs and feature requests:** [open an issue](https://github.com/tailcove/browser/issues/new/choose)
- **Security problems:** please email **security@tailcove.dev** instead of opening a public issue.

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/footer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/footer-light.svg">
  <img alt="Tailcove." src="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/footer-dark.svg" width="100%">
</picture>

<p align="center">
  <a href="https://tailcove.dev/docs/sending-logs/browser">Documentation</a> &nbsp;·&nbsp;
  <a href="https://tailcove.dev/register">Get started free</a> &nbsp;·&nbsp;
  <a href="https://github.com/tailcove/browser/issues/new/choose">Report a bug</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT License</a>
</p>

<p align="center">
  <sub>More Tailcove libraries: <a href="https://github.com/tailcove/laravel">Laravel</a> &nbsp;·&nbsp; <a href="https://github.com/tailcove/node">Node.js</a> &nbsp;·&nbsp; <a href="https://github.com/tailcove/python">Python</a> &nbsp;·&nbsp; <a href="https://github.com/tailcove/agent">Agent</a></sub>
</p>
