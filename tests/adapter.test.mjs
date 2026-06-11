import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  attachSlipwaySwitchboard,
  createSlipwaySwitchboardEnv
} from "../dist/index.js";

describe("Slipway Switchboard adapter", () => {
  it("bridges Slipway env into Switchboard config lookup with aliases and explicit overrides", () => {
    const slipway = fakeSlipway({
      PROOF_INGRESS_RELAY_URL: "https://slipway-relay.example.test",
      SWITCHBOARD_INTENT_ID: "di_slipway",
      PROOF_INGRESS_LOG_CONTEXT: "slipway-context"
    });
    const env = createSlipwaySwitchboardEnv(slipway, {
      SWITCHBOARD_RELAY_URL: "https://base-relay.example.test",
      PROOF_INGRESS_INTENT_ID: "di_base",
      SWITCHBOARD_INTENT_TOKEN: "base-token"
    });

    assert.equal(env.SWITCHBOARD_RELAY_URL, "https://slipway-relay.example.test");
    assert.equal(env.PROOF_INGRESS_RELAY_URL, "https://slipway-relay.example.test");
    assert.equal(env.SWITCHBOARD_INTENT_ID, "di_slipway");

    const handle = attachSlipwaySwitchboard(slipway, {
      baseEnv: env,
      initialConfig: {
        SWITCHBOARD_INTENT_TOKEN: "override-token"
      }
    });

    assert.equal(handle.switchboard.configValue("SWITCHBOARD_RELAY_URL"), "https://slipway-relay.example.test");
    assert.equal(handle.switchboard.configValue("SWITCHBOARD_INTENT_ID"), "di_slipway");
    assert.equal(handle.switchboard.configValue("SWITCHBOARD_LOG_CONTEXT"), "slipway-context");
    assert.equal(handle.switchboard.configValue("SWITCHBOARD_INTENT_TOKEN"), "override-token");
  });

  it("waits for Slipway readiness before prepare and forwards Switchboard logs", async () => {
    const ready = deferred();
    const logs = [];
    const slipway = fakeSlipway({}, {
      whenReady: () => ready.promise,
      log: (event, details, options) => {
        logs.push({ event, details, options });
      }
    });
    const handle = attachSlipwaySwitchboard(slipway, {
      baseEnv: { SWITCHBOARD_AUTO_REGISTER: "false" }
    });

    let settled = false;
    const preparePromise = handle.prepare().then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);

    ready.resolve({ ready: true });
    await preparePromise;

    assert.equal(settled, true);
    assert.ok(logs.some((record) => record.event === "switchboard.process-start"));
    assert.ok(logs.some((record) => record.event === "switchboard.job-signer-unavailable"));
    assert.deepEqual(
      logs.find((record) => record.event === "switchboard.process-start")?.options,
      { labels: { component: "switchboard" } }
    );
  });

  it("attempts relay and gateway allowlisting before prepare and reportReady", async () => {
    const sequence = [];
    const std = {
      net: {
        addAllowedHostnames(hostnames) {
          sequence.push(`allow:${hostnames.join(",")}`);
        }
      }
    };
    const slipway = fakeSlipway({}, {
      log: (event) => {
        sequence.push(`log:${event}`);
      }
    });
    const handle = attachSlipwaySwitchboard(slipway, {
      std,
      baseEnv: {
        SWITCHBOARD_AUTO_REGISTER: "false",
        SWITCHBOARD_RELAY_URL: "https://relay.example.test",
        GATEWAY_UPSTREAM_ADMISSION_URL: "https://gateway.example.test/v1/upstream-admissions"
      },
      fetchImpl: async (url) => {
        sequence.push(`fetch:${new URL(String(url)).hostname}`);
        return jsonResponse({ ok: true });
      }
    });

    await handle.prepare();
    assert.ok(
      sequence.indexOf("allow:relay.example.test") <
        sequence.indexOf("log:switchboard.process-start")
    );

    sequence.length = 0;
    const readyHandle = attachSlipwaySwitchboard(slipway, {
      std,
      baseEnv: {
        SWITCHBOARD_RELAY_URL: "https://relay.example.test",
        SWITCHBOARD_INTENT_ID: "di_test",
        SWITCHBOARD_INTENT_TOKEN: "intent-token",
        GATEWAY_UPSTREAM_ADMISSION_URL: "https://gateway.example.test/v1/upstream-admissions"
      },
      fetchImpl: async (url) => {
        sequence.push(`fetch:${new URL(String(url)).hostname}`);
        return jsonResponse({ ok: true });
      }
    });

    await assert.rejects(
      () => readyHandle.reportReady(),
      /Missing JOB_SIGNER_PRIVATE_KEY and Acurast secp256k1 runtime signer/
    );
    assert.deepEqual(sequence.slice(0, 2), [
      "allow:relay.example.test",
      "allow:gateway.example.test"
    ]);
    assert.equal(sequence[2], "fetch:relay.example.test");
  });

  it("does not report ready when Slipway readiness rejects", async () => {
    const fetches = [];
    const slipway = fakeSlipway({}, {
      whenReady: async () => {
        throw new Error("slipway not ready");
      }
    });
    const handle = attachSlipwaySwitchboard(slipway, {
      baseEnv: {
        SWITCHBOARD_RELAY_URL: "https://relay.example.test",
        SWITCHBOARD_INTENT_ID: "di_test",
        SWITCHBOARD_INTENT_TOKEN: "intent-token"
      },
      fetchImpl: async (url) => {
        fetches.push(String(url));
        return jsonResponse({ ok: true });
      }
    });

    await assert.rejects(() => handle.reportReady(), /slipway not ready/);
    assert.deepEqual(fetches, []);
  });
});

function fakeSlipway(values = {}, options = {}) {
  return {
    env: {
      get(name) {
        return values[name];
      }
    },
    whenReady: options.whenReady ?? (() => ({ ready: true })),
    log: options.log
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
