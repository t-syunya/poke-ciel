import { expect, it, vi } from "vitest";
import type { DamageMaster } from "../packages/battle-engine/src/damage";
import { bindPinnedEngine } from "../packages/battle-engine/src/pinned-engine";
import { createWorkerBatch } from "../packages/battle-engine/src/worker-batch";
import { installCalculationWorker as installExactWorker } from "../packages/battle-engine/src/worker-bootstrap";
import {
  startCalculationWorker,
  startMatchupWorker,
} from "../packages/battle-engine/src/worker-browser";
import { createCalculationClient } from "../packages/battle-engine/src/worker-client";
import { installCalculationWorker } from "../packages/battle-engine/src/worker-install";
import { createCalculationHandler } from "../packages/battle-engine/src/worker-runtime";
import { connectCalculationWorker } from "../packages/battle-engine/src/worker-transport";
import {
  acceptsResponse,
  type CalculationResult,
  type Context,
  type WorkerResponse,
  workerRequestSchema,
} from "../packages/domain/src/index";
import build from "./fixtures/domain/build-v1.json";

it("a production worker refuses a version absent from its own bundle", () => {
  let listener: (event: MessageEvent) => void = () => {};
  const post = vi.fn();
  const close = vi.fn();
  installExactWorker(
    {
      addEventListener: (_type, callback) => {
        listener = callback;
      },
      postMessage: post,
      close,
    },
    new Map([["m02-v2", bindPinnedEngine]]),
  );
  listener(
    new MessageEvent("message", {
      data: {
        kind: "initialize-calculation",
        versions: { ...calculationVersions, engineVersion: "m02-v1" },
        master: bootstrapMaster,
      },
    }),
  );
  expect(post).toHaveBeenCalledExactlyOnceWith({
    kind: "calculation-initialization-failed",
  });
  expect(close).toHaveBeenCalledOnce();
});

it("message-task scheduling allows cancellation before calculation", async () => {
  const calculate = vi.fn(unsupported);
  const responses: WorkerResponse[] = [];
  const handle = createCalculationHandler(calculate, (response) =>
    responses.push(response),
  );
  const job = request();
  handle(job);
  expect(calculate).not.toHaveBeenCalled();
  handle({
    ...job,
    kind: "cancel",
    payload: { targetRequestId: job.requestId },
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(calculate).not.toHaveBeenCalled();
  expect(responses.map((response) => response.kind)).toEqual([
    "progress",
    "cancelled",
  ]);
});

const versions = {
  rulesetId: "synthetic",
  dataVersion: "fixture1",
  engineVersion: "m02-v2",
  inferenceVersion: "fixture1",
  metaVersion: null,
};
const calculationVersions = {
  rulesetId: versions.rulesetId,
  dataVersion: versions.dataVersion,
  engineVersion: versions.engineVersion,
};
const state = {
  currentHp: null,
  ranks: {
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
    accuracy: null,
    evasion: null,
  },
  status: "healthy",
  abilityId: null,
  itemId: null,
};
const screens = { reflect: false, lightScreen: false, auroraVeil: null };
function request(id = build.id) {
  return workerRequestSchema.parse({
    protocolVersion: 1,
    requestId: id,
    revision: 0,
    versions,
    kind: "calculate",
    payload: {
      versions: {
        rulesetId: versions.rulesetId,
        dataVersion: versions.dataVersion,
        engineVersion: versions.engineVersion,
      },
      attacker: build,
      defender: build,
      attackerState: state,
      defenderState: state,
      moveId: "synthetic",
      weather: null,
      terrain: null,
      attackerScreens: screens,
      defenderScreens: screens,
      critical: "unknown",
    },
  });
}
const unsupported = (context: Context): CalculationResult => ({
  status: "unsupported",
  versions: context.versions,
  reason: "fixture",
});

const bootstrapMaster: DamageMaster = {
  dataVersion: versions.dataVersion,
  rulesets: [
    {
      id: versions.rulesetId,
      verified: true,
      unsupported: [],
      species: [],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
  species: [],
  moves: [],
  types: [],
};

it("reuses a script URL per engine while creating isolated Workers", () => {
  const workers: { terminate: ReturnType<typeof vi.fn> }[] = [];
  const urls: (string | URL)[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      terminate = vi.fn();
      postMessage = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      constructor(url: string | URL) {
        urls.push(url);
        workers.push(this);
      }
    },
  );
  try {
    for (const engineVersion of ["m02-v1", "m02-v1", "m02-v2"]) {
      const host = startCalculationWorker(
        bootstrapMaster,
        { ...calculationVersions, engineVersion },
        vi.fn(),
        vi.fn(),
      );
      host.dispose();
    }
    expect(urls[0]).toBe(urls[1]);
    expect(urls[0]).not.toBe(urls[2]);
    expect(new Set(workers).size).toBe(3);
    for (const worker of workers)
      expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("boots a dedicated worker, binds once and routes a serial batch through domain messages", async () => {
  vi.useFakeTimers();
  try {
    const events = new EventTarget();
    let listener: (event: MessageEvent) => void = () => {};
    const close = vi.fn();
    installCalculationWorker({
      addEventListener: (_type, callback) => {
        listener = callback;
      },
      postMessage: (data) =>
        setTimeout(
          () => events.dispatchEvent(new MessageEvent("message", { data })),
          0,
        ),
      close,
    });
    const worker = {
      postMessage: vi.fn((data) =>
        setTimeout(() => listener(new MessageEvent("message", { data })), 0),
      ),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      terminate: vi.fn(),
    };
    const progress = vi.fn();
    const batch = createWorkerBatch((job) => client.submit(job), progress);
    const client = startCalculationWorker(
      bootstrapMaster,
      calculationVersions,
      batch.message,
      batch.crash,
      () => worker as unknown as Worker,
      { distribution: "unconditional" },
    );
    expect(worker.postMessage).toHaveBeenCalledWith({
      kind: "initialize-calculation",
      master: bootstrapMaster,
      versions: calculationVersions,
      distribution: "unconditional",
    });
    const jobs = [request(), request("00000000-0000-4000-8000-000000000002")];
    const result = batch.run(jobs);
    const first = jobs[0];
    if (first) first.revision = 100;
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({
      status: "completed",
      total: 2,
      results: [{ status: "unsupported" }, { status: "unsupported" }],
    });
    expect(progress.mock.calls).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
    expect(close).not.toHaveBeenCalled();
    client.dispose();
    client.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects bootstrap mismatches before constructing a worker and reports initialization failure", () => {
  const create = vi.fn();
  expect(() =>
    startCalculationWorker(
      bootstrapMaster,
      calculationVersions,
      vi.fn(),
      vi.fn(),
      create,
      { distribution: "invalid" as "conditional" },
    ),
  ).toThrow(RangeError);
  expect(create).not.toHaveBeenCalled();
  expect(() =>
    startCalculationWorker(
      bootstrapMaster,
      { ...calculationVersions, dataVersion: "other" },
      vi.fn(),
      vi.fn(),
      create,
    ),
  ).toThrow();
  expect(create).not.toHaveBeenCalled();
  let listener: (event: MessageEvent) => void = () => {};
  const post = vi.fn();
  const close = vi.fn();
  installCalculationWorker({
    addEventListener: (_type, callback) => {
      listener = callback;
    },
    postMessage: post,
    close,
  });
  listener(new MessageEvent("message", { data: request() }));
  listener(
    new MessageEvent("message", {
      data: {
        kind: "initialize-calculation",
        master: bootstrapMaster,
        versions,
      },
    }),
  );
  expect(post).toHaveBeenCalledExactlyOnceWith({
    kind: "calculation-initialization-failed",
  });
  expect(close).toHaveBeenCalledTimes(1);
});

it("closes exactly once when bootstrap notifications fail and ignores subsequent work", () => {
  for (const validBootstrap of [false, true]) {
    let listener: (event: MessageEvent) => void = () => {};
    const post = vi.fn(() => {
      throw new Error("Transport unavailable");
    });
    const close = vi.fn();
    installCalculationWorker({
      addEventListener: (_type, callback) => {
        listener = callback;
      },
      postMessage: post,
      close,
    });
    const initialization = {
      kind: "initialize-calculation",
      master: bootstrapMaster,
      versions: calculationVersions,
    };
    expect(() =>
      listener(
        new MessageEvent("message", {
          data: validBootstrap ? initialization : null,
        }),
      ),
    ).toThrow("Transport unavailable");
    expect(close).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(validBootstrap ? 2 : 1);
    expect(post).toHaveBeenLastCalledWith({
      kind: "calculation-initialization-failed",
    });
    listener(new MessageEvent("message", { data: initialization }));
    listener(new MessageEvent("message", { data: request() }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(validBootstrap ? 2 : 1);
  }
});

it("batch preserves indexed partial completion, ignores stale results and cancels without dispatching further requests", async () => {
  const post = vi.fn(() => true);
  const progress = vi.fn();
  const batch = createWorkerBatch(post, progress);
  const first = request();
  const second = request("00000000-0000-4000-8000-000000000002");
  const result = batch.run([first, second]);
  expect(() => batch.run([])).toThrow("already running");
  const response = {
    ...first,
    kind: "result",
    payload: unsupported(first.payload as Context),
  };
  expect(batch.message({ ...response, revision: 1 })).toBe(false);
  expect(batch.message(null)).toBe(false);
  expect(batch.message(response)).toBe(true);
  expect(batch.message(response)).toBe(false);
  expect(batch.cancel()).toBe(true);
  expect(batch.cancel()).toBe(false);
  expect(post.mock.calls.at(-1)).toEqual([
    {
      ...second,
      kind: "cancel",
      payload: { targetRequestId: second.requestId },
    },
  ]);
  batch.message({
    ...second,
    kind: "cancelled",
    payload: { targetRequestId: second.requestId },
  });
  expect(await result).toMatchObject({
    status: "cancelled",
    total: 2,
    results: [unsupported(first.payload as Context)],
  });
  expect(batch.cancel()).toBe(false);
});

it.each([
  0, 1, 2,
])("batch rejects a sparse input with a hole at index %i", (hole) => {
  const post = vi.fn(() => true);
  const progress = vi.fn();
  const batch = createWorkerBatch(post, progress);
  const inputs = Array.from({ length: 3 }, (_, i) =>
    request(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
  );
  delete inputs[hole];

  expect(() => batch.run(inputs)).toThrow();
  expect(post).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
});

it("batch validates bounds, unique IDs and kinds; resolves empty, transport errors and crashes", async () => {
  const post = vi.fn(() => true);
  const batch = createWorkerBatch(post, vi.fn());
  expect(await batch.run([])).toEqual({
    status: "completed",
    results: [],
    total: 0,
  });
  expect(() => batch.run(Array(145).fill(request()))).toThrow();
  expect(() => batch.run([request(), request()])).toThrow();
  expect(() =>
    batch.run([
      { ...request(), kind: "cancel", payload: { targetRequestId: build.id } },
    ]),
  ).toThrow();
  const full = batch.run(
    Array.from({ length: 144 }, (_, i) =>
      request(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
    ),
  );
  batch.crash();
  expect(await full).toMatchObject({ status: "failed", total: 144 });
  post.mockReturnValueOnce(false);
  expect(await batch.run([request()])).toMatchObject({ status: "failed" });
  post.mockImplementationOnce(() => {
    throw new Error("private");
  });
  expect(await batch.run([request()])).toMatchObject({ status: "failed" });
  const error = batch.run([request()]);
  batch.message({
    ...request(),
    kind: "error",
    payload: { code: "CALCULATION_FAILED", retryable: false },
  });
  expect(await error).toMatchObject({ status: "failed" });
});

it("browser batch maps cancellation to the active client, releases pending work on disposal and initialization failure", async () => {
  for (const end of ["cancel", "dispose", "initialize-failed"]) {
    const events = new EventTarget();
    const worker = {
      postMessage: vi.fn(),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      terminate: vi.fn(),
    };
    const host = startMatchupWorker(
      bootstrapMaster,
      calculationVersions,
      vi.fn(),
      () => worker as unknown as Worker,
    );
    const job = request();
    const result = host.run([job]);
    if (end === "cancel") {
      expect(host.cancel()).toBe(true);
      expect(worker.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "cancel",
        payload: { targetRequestId: job.requestId },
      });
      events.dispatchEvent(
        new MessageEvent("message", {
          data: {
            ...job,
            kind: "cancelled",
            payload: { targetRequestId: job.requestId },
          },
        }),
      );
    } else if (end === "dispose") host.dispose();
    else
      events.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "calculation-initialization-failed" },
        }),
      );
    expect(await result).toMatchObject({
      status: end === "cancel" ? "cancelled" : "failed",
    });
    host.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(() => host.run([])).toThrow("disposed");
  }
});

it("batch can cancel at a progress boundary before another request is dispatched", async () => {
  const post = vi.fn(() => true);
  const batch = createWorkerBatch(post, (completed) => {
    if (completed === 1) batch.cancel();
  });
  const first = request();
  const result = batch.run([
    first,
    request("00000000-0000-4000-8000-000000000002"),
  ]);
  batch.message({
    ...first,
    kind: "result",
    payload: unsupported(first.payload as Context),
  });
  expect(await result).toMatchObject({
    status: "cancelled",
    results: [unsupported(first.payload as Context)],
  });
  expect(post).toHaveBeenCalledTimes(1);
});

it("host sends cancellation with the active identity and waits for acknowledgement", () => {
  const post = vi.fn();
  const receive = vi.fn();
  const failed = vi.fn();
  const client = createCalculationClient(post, receive, failed);
  expect(client.cancel()).toBe(false);
  const job = request();
  client.submit(job);
  job.revision = 99;
  expect(client.cancel()).toBe(true);
  expect(post.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: "cancel",
    revision: 0,
    versions,
    payload: { targetRequestId: job.requestId },
  });
  expect(
    client.message({
      ...request(),
      kind: "cancelled",
      payload: { targetRequestId: job.requestId },
    }),
  ).toBe(true);
  expect(client.cancel()).toBe(false);
  client.submit(request());
  post.mockImplementationOnce(() => {
    throw new Error("private");
  });
  expect(client.cancel()).toBe(false);
  expect(failed).toHaveBeenCalledExactlyOnceWith("POST_FAILED");
  client.dispose();
  expect(client.cancel()).toBe(false);
});

it("browser transport routes events, releases listeners and terminates on crash or disposal", () => {
  for (const terminal of ["error", "messageerror", "dispose"]) {
    const events = new EventTarget();
    const worker = {
      postMessage: vi.fn(),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: vi.fn(events.removeEventListener.bind(events)),
      terminate: vi.fn(),
    };
    const receive = vi.fn();
    const failed = vi.fn();
    const client = connectCalculationWorker(worker, receive, failed);
    client.submit(request());
    events.dispatchEvent(
      new MessageEvent("message", {
        data: {
          ...request(),
          kind: "progress",
          payload: { explored: 0, unexplored: 1, cutoffReason: null },
        },
      }),
    );
    expect(receive).toHaveBeenCalledTimes(1);
    expect(client.cancel()).toBe(true);
    if (terminal === "dispose") client.dispose();
    else events.dispatchEvent(new Event(terminal));
    client.dispose();
    events.dispatchEvent(new Event("error"));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.removeEventListener).toHaveBeenCalledTimes(3);
    expect(failed).toHaveBeenCalledTimes(terminal === "dispose" ? 0 : 1);
    expect(client.submit(request())).toBe(false);
    expect(client.cancel()).toBe(false);
  }
});
it("browser transport closes on idle crashes and failed calculation or cancellation sends", () => {
  for (const terminal of ["error", "messageerror", "submit", "cancel"]) {
    const events = new EventTarget();
    const worker = {
      postMessage: vi.fn(),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: vi.fn(events.removeEventListener.bind(events)),
      terminate: vi.fn(),
    };
    const failed = vi.fn();
    const receive = vi.fn();
    const client = connectCalculationWorker(worker, receive, failed);
    if (terminal === "cancel") client.submit(request());
    if (terminal === "submit" || terminal === "cancel") {
      worker.postMessage.mockImplementationOnce(() => {
        throw new Error("private send failure");
      });
      expect(
        terminal === "submit" ? client.submit(request()) : client.cancel(),
      ).toBe(false);
    } else events.dispatchEvent(new Event(terminal));
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      terminal === "submit" || terminal === "cancel"
        ? "POST_FAILED"
        : "WORKER_CRASHED",
    );
    expect(client.submit(request())).toBe(false);
    expect(client.cancel()).toBe(false);
    events.dispatchEvent(new Event("error"));
    client.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.removeEventListener).toHaveBeenCalledTimes(3);
    expect(receive).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
  }
});

it("browser host rejects malformed or mismatched ready versions and releases a pending batch", async () => {
  for (const readyVersions of [
    null,
    { ...calculationVersions, engineVersion: "other" },
    { ...calculationVersions, dataVersion: "other" },
    { ...calculationVersions, rulesetId: "other" },
  ]) {
    const events = new EventTarget();
    const worker = {
      postMessage: vi.fn(),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      terminate: vi.fn(),
    };
    const host = startMatchupWorker(
      bootstrapMaster,
      calculationVersions,
      vi.fn(),
      () => worker as unknown as Worker,
    );
    const result = host.run([request()]);
    events.dispatchEvent(
      new MessageEvent("message", {
        data: { kind: "calculation-ready", versions: readyVersions },
      }),
    );
    expect(await result).toMatchObject({ status: "failed", results: [] });
    expect(await host.run([request()])).toMatchObject({ status: "failed" });
    host.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }
});

function harness(calculate = vi.fn(unsupported)) {
  const responses: WorkerResponse[] = [];
  const tasks: (() => void)[] = [];
  const handle = createCalculationHandler(
    calculate,
    (response) => responses.push(response),
    (task) => tasks.push(task),
  );
  return {
    handle,
    responses,
    calculate,
    flush: () => {
      for (const task of tasks.splice(0)) task();
    },
  };
}

it("defers computation, validates responses, and rejects stale request identities", () => {
  const h = harness();
  const first = request();
  const second = request("00000000-0000-4000-8000-000000000002");
  expect(h.handle(first)).toBe(true);
  expect(h.handle(second)).toBe(true);
  expect(h.calculate).not.toHaveBeenCalled();
  h.flush();
  expect(h.responses.map((r) => r.kind)).toEqual([
    "progress",
    "progress",
    "result",
    "result",
  ]);
  const result = h.responses[2];
  expect(acceptsResponse(first, result)).toBe(true);
  expect(acceptsResponse(second, result)).toBe(false);
  expect(acceptsResponse({ ...first, revision: 1 }, result)).toBe(false);
});

it("cancels only the matching queued revision and versions, without running it", () => {
  const h = harness();
  const job = request();
  h.handle(job);
  const cancel = {
    ...job,
    kind: "cancel",
    payload: { targetRequestId: job.requestId },
  };
  h.handle({ ...cancel, revision: 1 });
  expect(h.responses).toHaveLength(1);
  h.handle({ ...cancel, versions: { ...versions, engineVersion: "other" } });
  expect(h.responses).toHaveLength(1);
  h.handle(cancel);
  h.flush();
  expect(h.calculate).not.toHaveBeenCalled();
  expect(h.responses.map((r) => r.kind)).toEqual(["progress", "cancelled"]);
  expect(acceptsResponse(job, h.responses[1])).toBe(true);
  h.handle(cancel);
  expect(h.responses).toHaveLength(2);
});

it("rejects malformed messages and duplicate jobs, snapshots input, bounds the queue", () => {
  const h = harness();
  expect(h.handle(null)).toBe(false);
  expect(h.handle({ ...request(), protocolVersion: 2 })).toBe(false);
  const job = request();
  expect(h.handle(job)).toBe(true);
  expect(h.handle(job)).toBe(false);
  job.revision = 9;
  for (let n = 2; n <= 145; n++)
    h.handle(request(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`));
  expect(h.responses.at(-1)).toMatchObject({
    kind: "error",
    payload: { code: "QUEUE_FULL" },
  });
  h.flush();
  expect(h.calculate).toHaveBeenCalledTimes(144);
  expect(h.responses.filter((r) => r.kind === "result")[0]?.revision).toBe(0);
});

it("converts calculation failures and invalid result versions to protocol errors and recovers", () => {
  const calculate = vi
    .fn(unsupported)
    .mockImplementationOnce(() => {
      throw new Error("private detail");
    })
    .mockImplementationOnce((context) => ({
      ...unsupported(context),
      versions: { ...context.versions, engineVersion: "wrong" },
    }));
  const h = harness(calculate);
  const job = request();
  for (let n = 0; n < 3; n++) {
    h.handle(job);
    h.flush();
  }
  expect(h.responses.map((r) => r.kind)).toEqual([
    "progress",
    "error",
    "progress",
    "error",
    "progress",
    "result",
  ]);
  expect(JSON.stringify(h.responses)).not.toContain("private detail");
});

it("reports scheduling failure and releases the job for retry", () => {
  const post = vi.fn();
  const handle = createCalculationHandler(unsupported, post, () => {
    throw new Error("scheduler");
  });
  expect(handle(request())).toBe(true);
  expect(handle(request())).toBe(true);
  expect(post.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: "error",
    payload: { code: "SCHEDULING_FAILED", retryable: true },
  });
});

it("aborts running asynchronous jobs and discards late settlement after ID reuse", async () => {
  const responses: WorkerResponse[] = [];
  const jobs: {
    signal: AbortSignal;
    resolve: (result: CalculationResult) => void;
    reject: (error: Error) => void;
  }[] = [];
  const tasks: (() => void)[] = [];
  const handle = createCalculationHandler(
    (_context, signal) =>
      new Promise<CalculationResult>((resolve, reject) => {
        jobs.push({ signal, resolve, reject });
      }),
    (response) => responses.push(response),
    (task) => tasks.push(task),
  );
  const job = request();
  const cancel = {
    ...job,
    kind: "cancel",
    payload: { targetRequestId: job.requestId },
  };
  handle(job);
  tasks.shift()?.();
  handle({ ...cancel, revision: 1 });
  expect(jobs[0]?.signal.aborted).toBe(false);
  handle(cancel);
  expect(jobs[0]?.signal.aborted).toBe(true);
  handle(job);
  tasks.shift()?.();
  jobs[0]?.resolve(unsupported(job.payload as Context));
  await Promise.resolve();
  expect(responses.map((response) => response.kind)).toEqual([
    "progress",
    "cancelled",
    "progress",
  ]);
  expect(handle(job)).toBe(false);
  jobs[1]?.resolve(unsupported(job.payload as Context));
  await Promise.resolve();
  expect(responses.at(-1)?.kind).toBe("result");
  handle(job);
  tasks.shift()?.();
  handle(cancel);
  jobs[2]?.reject(new Error("private late failure"));
  await Promise.resolve();
  expect(responses.at(-1)?.kind).toBe("cancelled");
  expect(JSON.stringify(responses)).not.toContain("private");
});

it("converts asynchronous rejection and invalid versions to errors and releases jobs", async () => {
  const responses: WorkerResponse[] = [];
  const tasks: (() => void)[] = [];
  let attempt = 0;
  const handle = createCalculationHandler(
    async (context) => {
      attempt++;
      if (attempt === 1) throw new Error("private failure");
      if (attempt === 2)
        return {
          ...unsupported(context),
          versions: { ...context.versions, engineVersion: "wrong" },
        };
      return unsupported(context);
    },
    (response) => responses.push(response),
    (task) => tasks.push(task),
  );
  for (let n = 0; n < 3; n++) {
    expect(handle(request())).toBe(true);
    tasks.shift()?.();
    await Promise.resolve();
  }
  expect(responses.map((response) => response.kind)).toEqual([
    "progress",
    "error",
    "progress",
    "error",
    "progress",
    "result",
  ]);
  expect(JSON.stringify(responses)).not.toContain("private");
});

it("host discards superseded, malformed, wrong-version and duplicate terminal responses", () => {
  const receive = vi.fn();
  const failed = vi.fn();
  const client = createCalculationClient(vi.fn(), receive, failed);
  const first = request();
  const next = request("00000000-0000-4000-8000-000000000002");
  const response = (job: ReturnType<typeof request>) => ({
    ...job,
    kind: "result",
    payload: unsupported(job.payload as Context),
  });
  client.submit(first);
  client.submit(next);
  next.revision = 9;
  expect(client.message(response(first))).toBe(false);
  expect(client.message(null)).toBe(false);
  const result = response({ ...next, revision: 0 });
  expect(client.message({ ...result, revision: 1 })).toBe(false);
  expect(
    client.message({
      ...result,
      versions: { ...versions, dataVersion: "other" },
    }),
  ).toBe(false);
  expect(
    client.message({
      ...result,
      kind: "progress",
      payload: { explored: 0, unexplored: 1, cutoffReason: null },
    }),
  ).toBe(true);
  expect(client.message(result)).toBe(true);
  expect(client.message(result)).toBe(false);
  expect(receive).toHaveBeenCalledTimes(2);
  expect(failed).not.toHaveBeenCalled();
});

it("host releases pending work on crash or send failure and closes on disposal", () => {
  const failed = vi.fn();
  const client = createCalculationClient(vi.fn(), vi.fn(), failed);
  client.submit(request());
  client.crash();
  client.crash();
  expect(failed).toHaveBeenCalledExactlyOnceWith("WORKER_CRASHED");
  expect(client.submit(request())).toBe(false);
  const broken = createCalculationClient(
    () => {
      throw new Error("private");
    },
    vi.fn(),
    failed,
  );
  expect(broken.submit(request())).toBe(false);
  expect(failed).toHaveBeenLastCalledWith("POST_FAILED");
  broken.crash();
  expect(failed).toHaveBeenCalledTimes(2);
  const disposed = createCalculationClient(vi.fn(), vi.fn(), failed);
  disposed.submit(request());
  disposed.dispose();
  disposed.crash();
  expect(disposed.message(null)).toBe(false);
  expect(disposed.submit(request())).toBe(false);
  expect(failed).toHaveBeenCalledTimes(2);
});
