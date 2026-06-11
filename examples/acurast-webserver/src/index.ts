import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https, { type ServerOptions } from "node:https";
import { pathToFileURL } from "node:url";

export interface SlipwayRuntimeEnvAccessor {
  get(name: string): string | undefined;
  require?(name: string): string;
}

export interface SlipwayRuntimeHandle {
  env: SlipwayRuntimeEnvAccessor;
  status(): {
    ready?: unknown;
    applicationId?: unknown;
    deploymentId?: unknown;
    revision?: unknown;
  };
  whenReady(): Promise<unknown>;
  log(event: string, details?: Record<string, unknown>, options?: SlipwayRuntimeLogOptions): Promise<void> | void;
  flush?(): Promise<unknown>;
  stop(): void;
}

export type BootstrapSlipwayRuntime = (options?: Record<string, unknown>) => Promise<SlipwayRuntimeHandle>;

export interface AcurastRuntimeStdLike {
  net?: {
    addAllowedHostnames?: (hostnames: string[]) => unknown;
  };
}

export interface SlipwayRuntimeLogOptions {
  severity?: "debug" | "info" | "warn" | "error";
  labels?: Record<string, string>;
}

export interface SlipwaySwitchboardHandle {
  switchboard?: {
    setRuntimeConfig?: (values: Record<string, string | undefined>) => void;
  };
  prepare(): Promise<{ certificates?: unknown[]; tlsOptions?: ServerOptions }>;
  reportReady(details?: Record<string, unknown>): Promise<void>;
  stop(): Promise<void>;
}

export type AttachSlipwaySwitchboard = (
  slipway: SlipwayRuntimeHandle,
  options?: Record<string, unknown>
) => SlipwaySwitchboardHandle;

export interface AcurastWebserverExampleOptions {
  bootstrapSlipwayRuntime?: BootstrapSlipwayRuntime;
  attachSlipwaySwitchboard?: AttachSlipwaySwitchboard;
  runtimeOptions?: Record<string, unknown>;
  switchboardOptions?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  stdout?: (line: string) => void;
  port?: number;
  host?: string;
  std?: AcurastRuntimeStdLike;
}

export interface AcurastWebserverExampleHandle {
  server: http.Server | https.Server;
  port: number;
  protocol: "http" | "https";
  prepareResult: { certificates?: unknown[]; tlsOptions?: ServerOptions };
  stop(): Promise<void>;
}

const DYNAMIC_IMPORT = new Function("specifier", "return import(specifier)") as <T>(
  specifier: string
) => Promise<T>;

export async function runAcurastWebserverExample(
  options: AcurastWebserverExampleOptions = {}
): Promise<AcurastWebserverExampleHandle> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const stdout = options.stdout ?? console.log;
  const std = resolveStd(options);
  const bootstrapSlipwayRuntime =
    options.bootstrapSlipwayRuntime ?? await loadBootstrapSlipwayRuntime();
  const attachSlipwaySwitchboard =
    options.attachSlipwaySwitchboard ?? await loadAttachSlipwaySwitchboard();
  const slipway = await bootstrapSlipwayRuntime({
    component: "acurast-webserver",
    fetchImpl,
    ...options.runtimeOptions
  });
  let ingress: SlipwaySwitchboardHandle | undefined;
  let server: http.Server | https.Server | undefined;
  let stopped = false;

  try {
    ingress = attachSlipwaySwitchboard(slipway, {
      fetchImpl,
      std,
      ...options.switchboardOptions
    });
    const prepareResult = await ingress.prepare();
    const port = options.port ?? numberFromEnv(slipway.env.get("PORT"), 3000);
    const host = options.host ?? slipway.env.get("HOST") ?? "0.0.0.0";
    server = createServer(prepareResult.tlsOptions, slipway);
    await listen(server, port, host);
    const actualPort = actualServerPort(server);
    ingress.switchboard?.setRuntimeConfig?.({
      PORT: String(actualPort),
      GATEWAY_UPSTREAM_PORT: String(actualPort)
    });
    await slipway.log("example.webserver.listening", {
      host,
      port: actualPort,
      protocol: prepareResult.tlsOptions ? "https" : "http",
      certificateCount: prepareResult.certificates?.length ?? 0
    });
    await ingress.reportReady({
      example: "acurast-webserver",
      port: actualPort,
      protocol: prepareResult.tlsOptions ? "https" : "http"
    });
    stdout(JSON.stringify({
      ok: true,
      example: "acurast-webserver",
      port: actualPort,
      protocol: prepareResult.tlsOptions ? "https" : "http",
      readyReported: true
    }));

    const startedServer = server;
    return {
      server: startedServer,
      port: actualPort,
      protocol: prepareResult.tlsOptions ? "https" : "http",
      prepareResult,
      async stop() {
        if (stopped) return;
        stopped = true;
        await closeServer(startedServer);
        await ingress?.stop();
        await slipway.flush?.();
        slipway.stop();
      }
    };
  } catch (error) {
    if (server) {
      await closeServer(server).catch(() => undefined);
    }
    await ingress?.stop().catch(() => undefined);
    await slipway.flush?.().catch(() => undefined);
    slipway.stop();
    throw error;
  }
}

async function loadBootstrapSlipwayRuntime(): Promise<BootstrapSlipwayRuntime> {
  const module = await DYNAMIC_IMPORT<{ bootstrapSlipwayRuntime?: BootstrapSlipwayRuntime }>(
    "@proof-computer/slipway-runtime"
  );
  if (typeof module.bootstrapSlipwayRuntime !== "function") {
    throw new Error("@proof-computer/slipway-runtime did not export bootstrapSlipwayRuntime");
  }
  return module.bootstrapSlipwayRuntime;
}

async function loadAttachSlipwaySwitchboard(): Promise<AttachSlipwaySwitchboard> {
  const module = await DYNAMIC_IMPORT<{ attachSlipwaySwitchboard?: AttachSlipwaySwitchboard }>(
    "@proof-computer/slipway-switchboard"
  );
  if (typeof module.attachSlipwaySwitchboard !== "function") {
    throw new Error("@proof-computer/slipway-switchboard did not export attachSlipwaySwitchboard");
  }
  return module.attachSlipwaySwitchboard;
}

function createServer(
  tlsOptions: ServerOptions | undefined,
  slipway: SlipwayRuntimeHandle
): http.Server | https.Server {
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    if (request.url === "/healthz") {
      writeJson(response, 200, {
        ok: true,
        runtime: runtimeSummary(slipway)
      });
      return;
    }
    if (request.url === "/" || request.url === undefined) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<h1>Hello from Acurast via Slipway and Switchboard</h1>");
      return;
    }
    writeJson(response, 404, { ok: false, error: "not_found" });
  };
  return tlsOptions ? https.createServer(tlsOptions, handler) : http.createServer(handler);
}

function writeJson(response: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function runtimeSummary(runtime: SlipwayRuntimeHandle): Record<string, unknown> {
  const status = runtime.status();
  return {
    ready: status.ready,
    applicationId: status.applicationId,
    deploymentId: status.deploymentId,
    revision: status.revision
  };
}

function listen(server: http.Server | https.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function actualServerPort(server: http.Server | https.Server): number {
  const address = server.address();
  if (typeof address === "object" && address && typeof address.port === "number") {
    return address.port;
  }
  throw new Error("Webserver did not report a TCP port");
}

function numberFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function resolveStd(options: AcurastWebserverExampleOptions): AcurastRuntimeStdLike | undefined {
  return options.std ??
    (options.runtimeOptions?.std as AcurastRuntimeStdLike | undefined) ??
    (globalThis as { _STD_?: AcurastRuntimeStdLike })._STD_;
}

function isDirectRun(): boolean {
  return Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);
}

if (isDirectRun()) {
  runAcurastWebserverExample().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
