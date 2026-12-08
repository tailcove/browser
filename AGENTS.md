# AGENTS.md

Notes for coding assistants (Cursor, Claude Code, Copilot, Codex and others). The first part is for adding this
package to a website or front-end app. The second is for working on the package itself.

## Adding Tailcove to a front end

1. Install it with the project's package manager:

   ```bash
   npm install @tailcove/browser
   ```

2. It needs the source's **browser key**, not the server ingest token. The person creates one in Tailcove under the
   source's **Settings** and lists the site's origins there. Ask them for it if you don't have it; never invent one.
   A browser key is public by design (it ships in the bundle), so it can go in front-end config, for example
   `VITE_TAILCOVE_KEY` or `NEXT_PUBLIC_TAILCOVE_KEY`.

3. Set it up once, where the app starts. Pick the framework's adapter:

   **React**: wrap the app in `TailcoveProvider` and an `ErrorBoundary` from `@tailcove/browser/react`.

   **Vue**: `app.use(TailcovePlugin, { key })` with `TailcovePlugin` from `@tailcove/browser/vue`. It chains any
   `errorHandler` the app already has.

   **SvelteKit**: in `src/hooks.client.ts`,
   `export const handleError = createTailcoveHandleError({ key })` from `@tailcove/browser/svelte`.

   **Next.js**: `init({ key })` from `@tailcove/browser/nextjs` in `instrumentation-client.ts`, and
   `reportGlobalError(tailcove, error)` in `app/global-error.tsx`. Server code (route handlers, server components)
   needs `@tailcove/node` instead.

   **Anything else**:

   ```ts
   import { init } from '@tailcove/browser';

   export const tailcove = init({
       key: import.meta.env.VITE_TAILCOVE_KEY,
       captureWindowErrors: true,
       captureUnhandledRejections: true,
   });
   ```

4. Nothing is captured automatically until it's turned on. Turn on `captureWindowErrors` and
   `captureUnhandledRejections` unless the person says otherwise; leave `captureConsoleErrors` off unless asked.

5. Trigger one test error and ask the person to check it arrives in Tailcove's Live tail and Issues.

### Rules

- Never put a server ingest token in front-end code. Only the browser key belongs there.
- If the site's origin isn't in the key's allowed origins, Tailcove refuses the requests. Tell the person which origin
  to add (local dev included, for example `http://localhost:5173`).
- Keep the message the same every time and put the changing values in the context
  (`tailcove.error('checkout failed', { orderId })`), so errors group into one issue.

The README lists every option (`context`, `secretKeys`, `beforeSend`, `consoleSampleRate` and the rest).

## Working on this package

```bash
npm install
npm test
npm run typecheck
npm run build
```

- Source is in `src/`, tests in `test/` (Vitest). Every change comes with a test.
- Framework adapters are optional peers; the core has to work with none of them installed.
- Delivery must never throw into the page: failures go to `onError` or are dropped. Unload uses `sendBeacon`, falling
  back to `fetch` with `keepalive`.
- Changes go through a pull request to `main`. A new version is tagged and published automatically after a green
  `main`.
