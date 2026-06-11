import {
  allowAcurastHostname,
  createSwitchboardRuntime,
  type AcurastRuntimeStd,
  type SwitchboardRuntime,
  type SwitchboardRuntimeOptions,
  type SwitchboardRuntimePrepareResult
} from "@proof-computer/switchboard-runtime";

export interface SlipwayRuntimeEnvAccessor {
  get(name: string): string | undefined;
  require?(name: string): string;
}

export interface SlipwayRuntimeLogOptions {
  severity?: "debug" | "info" | "warn" | "error";
  labels?: Record<string, string>;
}

export interface SlipwaySwitchboardSlipwayHandle {
  env?: SlipwayRuntimeEnvAccessor;
  whenReady?: () => Promise<unknown> | unknown;
  log?: (
    event: string,
    details?: Record<string, unknown>,
    options?: SlipwayRuntimeLogOptions
  ) => Promise<void> | void;
  std?: AcurastRuntimeStd;
}

export interface SlipwaySwitchboardOptions {
  baseEnv?: Record<string, string | undefined>;
  initialConfig?: Record<string, string | number | boolean | null | undefined>;
  std?: AcurastRuntimeStd;
  fetchImpl?: typeof fetch;
  deploymentId?: string;
  allowInsecureHttp?: boolean;
  onError?: (error: unknown, event: string) => void;
}

export interface SlipwaySwitchboardHandle {
  readonly slipway: SlipwaySwitchboardSlipwayHandle;
  readonly switchboard: SwitchboardRuntime;
  prepare(): Promise<SwitchboardRuntimePrepareResult>;
  reportReady(details?: Record<string, unknown>): Promise<void>;
  stop(): Promise<void>;
}

type SwitchboardRuntimeOptionsWithOnLog = SwitchboardRuntimeOptions & {
  onLog?: (event: string, details: Record<string, unknown>) => void | Promise<void>;
};

export function attachSlipwaySwitchboard(
  slipway: SlipwaySwitchboardSlipwayHandle,
  options: SlipwaySwitchboardOptions = {}
): SlipwaySwitchboardHandle {
  const std = resolveAdapterStd(slipway, options.std);
  const forwardedDetails = new WeakSet<Record<string, unknown>>();
  const forwardSwitchboardLog = async (event: string, details: Record<string, unknown>): Promise<void> => {
    forwardedDetails.add(details);
    if (typeof slipway.log !== "function") {
      return;
    }
    try {
      await slipway.log.call(slipway, `switchboard.${event}`, details, {
        labels: { component: "switchboard" }
      });
    } catch (error) {
      options.onError?.(error, event);
    }
  };

  const switchboard = createSwitchboardRuntime({
    env: createSlipwaySwitchboardEnv(slipway, options.baseEnv),
    std,
    fetchImpl: options.fetchImpl,
    deploymentId: options.deploymentId,
    allowInsecureHttp: options.allowInsecureHttp,
    initialConfig: stringifyConfig(options.initialConfig),
    onError: options.onError,
    onLog: forwardSwitchboardLog
  } as SwitchboardRuntimeOptionsWithOnLog);
  wrapSwitchboardLogFallback(switchboard, forwardSwitchboardLog, forwardedDetails);

  return {
    slipway,
    switchboard,
    async prepare() {
      await waitForSlipwayReady(slipway);
      allowSwitchboardRuntimeHosts(switchboard, std);
      return switchboard.prepare();
    },
    async reportReady(details: Record<string, unknown> = {}) {
      await waitForSlipwayReady(slipway);
      allowSwitchboardRuntimeHosts(switchboard, std);
      await switchboard.reportReady(details);
    },
    async stop() {
      const stop = (switchboard as { stop?: () => Promise<void> | void }).stop;
      if (typeof stop === "function") {
        await stop.call(switchboard);
      }
    }
  };
}

export function createSlipwaySwitchboardEnv(
  slipway: SlipwaySwitchboardSlipwayHandle,
  baseEnv: Record<string, string | undefined> = process.env
): NodeJS.ProcessEnv {
  const target: Record<string, string | undefined> = { ...baseEnv };
  return new Proxy(target, {
    get(env, property, receiver) {
      if (typeof property !== "string") {
        return Reflect.get(env, property, receiver);
      }
      return slipwayEnvValue(slipway, property) ?? Reflect.get(env, property, receiver);
    },
    set(env, property, value, receiver) {
      return Reflect.set(env, property, value, receiver);
    },
    getOwnPropertyDescriptor(env, property) {
      if (typeof property !== "string") {
        return Reflect.getOwnPropertyDescriptor(env, property);
      }
      const value = slipwayEnvValue(slipway, property);
      if (value !== undefined) {
        return {
          configurable: true,
          enumerable: true,
          writable: true,
          value
        };
      }
      return Reflect.getOwnPropertyDescriptor(env, property);
    }
  }) as NodeJS.ProcessEnv;
}

function wrapSwitchboardLogFallback(
  switchboard: SwitchboardRuntime,
  forwardSwitchboardLog: (event: string, details: Record<string, unknown>) => Promise<void>,
  forwardedDetails: WeakSet<Record<string, unknown>>
): void {
  const originalLog = switchboard.log.bind(switchboard);
  (switchboard as { log: SwitchboardRuntime["log"] }).log = async (
    event: string,
    details: Record<string, unknown> = {}
  ) => {
    await originalLog(event, details);
    if (!forwardedDetails.has(details)) {
      await forwardSwitchboardLog(event, details);
    }
  };
}

async function waitForSlipwayReady(slipway: SlipwaySwitchboardSlipwayHandle): Promise<void> {
  if (typeof slipway.whenReady === "function") {
    await slipway.whenReady.call(slipway);
  }
}

function allowSwitchboardRuntimeHosts(switchboard: SwitchboardRuntime, std: AcurastRuntimeStd | undefined): void {
  for (const rawUrl of switchboardRuntimeUrls(switchboard)) {
    allowAcurastHostname(rawUrl, std);
  }
}

function switchboardRuntimeUrls(switchboard: SwitchboardRuntime): string[] {
  return uniqueStrings([
    switchboard.configValue("SWITCHBOARD_RELAY_URL"),
    switchboard.configValue("PROOF_INGRESS_RELAY_URL"),
    switchboard.configValue("RELAY_URL"),
    switchboard.configValue("GATEWAY_UPSTREAM_ADMISSION_URL"),
    switchboard.configValue("SWITCHBOARD_GATEWAY_UPSTREAM_ADMISSION_URL"),
    switchboard.configValue("PROOF_INGRESS_GATEWAY_UPSTREAM_ADMISSION_URL")
  ]);
}

function resolveAdapterStd(
  slipway: SlipwaySwitchboardSlipwayHandle,
  explicitStd: AcurastRuntimeStd | undefined
): AcurastRuntimeStd | undefined {
  return explicitStd ?? slipway.std ?? (globalThis as { _STD_?: AcurastRuntimeStd })._STD_;
}

function slipwayEnvValue(slipway: SlipwaySwitchboardSlipwayHandle, name: string): string | undefined {
  if (typeof slipway.env?.get !== "function") {
    return undefined;
  }
  for (const candidate of switchboardEnvNameCandidates(name)) {
    const value = slipway.env.get(candidate);
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function switchboardEnvNameCandidates(name: string): string[] {
  if (name.startsWith("SWITCHBOARD_")) {
    return uniqueStrings([name, `PROOF_INGRESS_${name.slice("SWITCHBOARD_".length)}`]);
  }
  if (name.startsWith("PROOF_INGRESS_")) {
    return uniqueStrings([name, `SWITCHBOARD_${name.slice("PROOF_INGRESS_".length)}`]);
  }
  return [name];
}

function stringifyConfig(
  config: SlipwaySwitchboardOptions["initialConfig"]
): Record<string, string> | undefined {
  if (!config) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(config)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)])
  );
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0))];
}
