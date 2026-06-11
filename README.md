# @proof-computer/slipway-switchboard

Thin adapter for Slipway-managed Switchboard ingress Applications.

Use this package only when a job has already bootstrapped
`@proof-computer/slipway-runtime` and also needs Switchboard ingress. Plain
Switchboard jobs should keep importing `@proof-computer/switchboard-runtime`
directly. Plain Slipway jobs should not ship Switchboard runtime code.

The adapter accepts a structural Slipway handle. It does not import
`@proof-computer/slipway-runtime` at runtime, so local package rename/tag work
does not block adapter tests.

## Install

The intended dependency source for the first release is the GitHub tag:

```json
{
  "dependencies": {
    "@proof-computer/slipway-switchboard": "github:proof-computer/slipway-switchboard-js#v0.1.0"
  }
}
```

npmjs publication is a later release step. The package tarball intentionally
contains only `dist`, `README.md`, `SECURITY.md`, and package metadata.

## When To Use It

Use this adapter when all of these are true:

- The job is launched by Slipway and boots `@proof-computer/slipway-runtime`.
- The Application exposes Switchboard ingress.
- Switchboard config should be resolved from Slipway runtime-env or
  Lockbox-delivered env values.
- Switchboard lifecycle logs should flow into Slipway logging.
- Route readiness must not be reported before the Slipway runtime is ready.

Do not use this adapter for:

- Non-Slipway Switchboard deployments.
- Non-Switchboard Slipway jobs.
- Host-side deployment, funding, wallet, or control-plane workflows.

## Minimal Flow

```ts
import { bootstrapSlipwayRuntime } from "@proof-computer/slipway-runtime";
import { attachSlipwaySwitchboard } from "@proof-computer/slipway-switchboard";

const slipway = await bootstrapSlipwayRuntime({
  component: "webserver"
});

const ingress = attachSlipwaySwitchboard(slipway);

try {
  const prepared = await ingress.prepare();

  // Start the local HTTP/HTTPS server here. When Switchboard runtime returns
  // TLS material, pass prepared.tlsOptions to your server.
  await startServer(prepared);

  await ingress.reportReady({ port: 3000 });
} finally {
  await ingress.stop();
  await slipway.flush();
  slipway.stop();
}
```

Ordering matters:

1. Bootstrap Slipway runtime.
2. Attach this adapter.
3. Call `prepare()`.
4. Start the local server.
5. Call `reportReady()` only after the server is listening.
6. Call adapter `stop()`, then flush/stop the Slipway runtime during shutdown.

`prepare()` and `reportReady()` both await `slipway.whenReady()` first. If
Slipway readiness rejects, Switchboard readiness is not reported.

## API

```ts
const handle = attachSlipwaySwitchboard(slipway, options);
```

`slipway` is structural:

```ts
interface SlipwaySwitchboardSlipwayHandle {
  env?: { get(name: string): string | undefined; require?(name: string): string };
  whenReady?: () => Promise<unknown> | unknown;
  log?: (
    event: string,
    details?: Record<string, unknown>,
    options?: { severity?: "debug" | "info" | "warn" | "error"; labels?: Record<string, string> }
  ) => Promise<void> | void;
  std?: AcurastRuntimeStd;
}
```

Options:

- `baseEnv`: fallback env for Switchboard config. Defaults to `process.env`.
- `initialConfig`: explicit Switchboard config overrides. Values are stringified.
- `std`: explicit Acurast `_STD_` override. Defaults to `slipway.std`, then
  global `_STD_`.
- `fetchImpl`: fetch override for Switchboard runtime.
- `deploymentId`: optional Switchboard deployment id override.
- `allowInsecureHttp`: passed through to Switchboard runtime.
- `onError`: receives adapter log-forwarding errors and Switchboard runtime
  errors.

Returned handle:

```ts
interface SlipwaySwitchboardHandle {
  readonly slipway: SlipwaySwitchboardSlipwayHandle;
  readonly switchboard: SwitchboardRuntime;
  prepare(): Promise<SwitchboardRuntimePrepareResult>;
  reportReady(details?: Record<string, unknown>): Promise<void>;
  stop(): Promise<void>;
}
```

`stop()` delegates to the underlying Switchboard runtime when it exposes a
`stop()` method. It does not stop the Slipway runtime.

## Env Alias Bridging

Switchboard runtime reads config from a proxy env created by
`createSlipwaySwitchboardEnv(slipway, baseEnv)`. The proxy checks
`slipway.env.get()` before the fallback env, so values delivered through
Slipway runtime-env or Lockbox can satisfy Switchboard config lookup.

The adapter bridges the two Switchboard env families:

- `SWITCHBOARD_*`
- `PROOF_INGRESS_*`

Examples:

- `SWITCHBOARD_RELAY_URL` can be supplied by
  `PROOF_INGRESS_RELAY_URL`.
- `PROOF_INGRESS_INTENT_ID` can be supplied by
  `SWITCHBOARD_INTENT_ID`.
- `SWITCHBOARD_LOG_CONTEXT` can be supplied by
  `PROOF_INGRESS_LOG_CONTEXT`.

`options.initialConfig` remains the strongest explicit Switchboard override.

## Logging

Switchboard runtime logs are forwarded to Slipway logging as:

```text
switchboard.<event>
```

The adapter passes `{ labels: { component: "switchboard" } }` to
`slipway.log()` for forwarded records. If the underlying
`@proof-computer/switchboard-runtime` build supports its `onLog` hook, the
adapter uses that. It also wraps the runtime `log()` method as a fallback so
older internal log calls still reach Slipway logging once.

Forwarding errors are observability failures. They are sent to
`options.onError` and do not replace Switchboard runtime behavior.

## Host Allowlisting

Before `prepare()` and `reportReady()`, the adapter attempts to allowlist
Switchboard relay and gateway hosts through Acurast
`_STD_.net.addAllowedHostnames()` when available.

It derives hostnames from current Switchboard config values:

- `SWITCHBOARD_RELAY_URL`
- `PROOF_INGRESS_RELAY_URL`
- `RELAY_URL`
- `GATEWAY_UPSTREAM_ADMISSION_URL`
- `SWITCHBOARD_GATEWAY_UPSTREAM_ADMISSION_URL`
- `PROOF_INGRESS_GATEWAY_UPSTREAM_ADMISSION_URL`

Allowlisting is a bootstrap helper. The Switchboard runtime still owns TLS,
certificate, registration, admission, and route-readiness behavior.

## Webserver Example Flow

`examples/acurast-webserver` adapts Acurast's webserver example to the
Slipway-managed Switchboard path:

1. Bootstrap `@proof-computer/slipway-runtime`.
2. Attach `@proof-computer/slipway-switchboard`.
3. Call `prepare()`.
4. Start the local server after prepare.
5. Call `reportReady()` after listen succeeds.
6. Let Switchboard runtime submit relay-pull upstream admission and readiness
   through its own config.

The example is source-only, tested with deterministic fakes, and is not
included in the npm package tarball.

## Boundary

- This package does not make Switchboard depend on Slipway.
- This package does not make Slipway depend on Switchboard.
- This package does not report readiness before Slipway required runtime
  capabilities are ready.
- This package does not add new Switchboard route authority. Gateway
  admission, TLS, certificates, registration, and route readiness remain in
  `@proof-computer/switchboard-runtime`.
- The Slipway runtime status currently reports its own `switchboard`
  capability as `off`; adapter state is available through
  `handle.switchboard`.

## Package Gates

```sh
npm test
npm run build
npm run pack:dry-run
```
