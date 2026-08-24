import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import { NewSessionComposerTextareaController } from "./composer.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function skillCatalog(name: string) {
  return {
    commands: [
      {
        name,
        textAliases: [`/${name}`],
        description: `${name} skill`,
        source: "skill",
        scope: "text",
        acceptsArgs: false,
        skillModelVisible: true,
      },
    ],
  };
}

function skillNames(controller: NewSessionComposerTextareaController) {
  return controller
    .getCommandCatalog()
    .filter((command) => command.source === "skill")
    .map((command) => command.name);
}

function mockClient(request: ReturnType<typeof vi.fn>) {
  return { request } as unknown as GatewayBrowserClient;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("new-session command catalog ownership", () => {
  it("reuses a fresh owner catalog and revalidates it after the cache window", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const request = vi
      .fn()
      .mockResolvedValueOnce(skillCatalog("first"))
      .mockResolvedValueOnce(skillCatalog("refreshed"));
    const client = mockClient(request);
    const controller = new NewSessionComposerTextareaController();

    await controller.refreshCommandCatalog(client, "agent-a", 1);
    await controller.refreshCommandCatalog(client, "agent-a", 1);
    expect(request).toHaveBeenCalledOnce();
    expect(skillNames(controller)).toEqual(["first"]);

    now += 60_001;
    await controller.refreshCommandCatalog(client, "agent-a", 1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(skillNames(controller)).toEqual(["refreshed"]);
  });

  it("clears a warm catalog as soon as the selected agent changes", async () => {
    const request = vi.fn().mockResolvedValue(skillCatalog("skill_a"));
    const client = mockClient(request);
    const controller = new NewSessionComposerTextareaController();

    await controller.refreshCommandCatalog(client, "agent-a", 1);
    expect(skillNames(controller)).toEqual(["skill_a"]);

    controller.syncCommandOwner(client, "agent-b", 1);
    expect(skillNames(controller)).toEqual([]);
  });

  it("keeps the newest catalog across an A to B to A request race", async () => {
    const firstA = deferred<ReturnType<typeof skillCatalog>>();
    const agentB = deferred<ReturnType<typeof skillCatalog>>();
    const secondA = deferred<ReturnType<typeof skillCatalog>>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => firstA.promise)
      .mockImplementationOnce(() => agentB.promise)
      .mockImplementationOnce(() => secondA.promise);
    const client = mockClient(request);
    const controller = new NewSessionComposerTextareaController();

    const firstRequest = controller.refreshCommandCatalog(client, "agent-a", 1);
    const secondRequest = controller.refreshCommandCatalog(client, "agent-b", 1);
    const thirdRequest = controller.refreshCommandCatalog(client, "agent-a", 1);
    secondA.resolve(skillCatalog("skill_a_2"));
    await thirdRequest;
    firstA.resolve(skillCatalog("skill_a_1"));
    agentB.resolve(skillCatalog("skill_b"));
    await Promise.all([firstRequest, secondRequest]);

    expect(skillNames(controller)).toEqual(["skill_a_2"]);
  });

  it("ignores a delayed catalog from the previous connection epoch", async () => {
    const oldConnection = deferred<ReturnType<typeof skillCatalog>>();
    const newConnection = deferred<ReturnType<typeof skillCatalog>>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => oldConnection.promise)
      .mockImplementationOnce(() => newConnection.promise);
    const client = mockClient(request);
    const controller = new NewSessionComposerTextareaController();

    const oldRequest = controller.refreshCommandCatalog(client, "agent-a", 1);
    const freshRequest = controller.refreshCommandCatalog(client, "agent-a", 2);
    newConnection.resolve(skillCatalog("fresh"));
    await freshRequest;
    oldConnection.resolve(skillCatalog("stale"));
    await oldRequest;

    expect(skillNames(controller)).toEqual(["fresh"]);
  });

  it("retries after a failed catalog request", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("catalog unavailable"))
      .mockResolvedValueOnce(skillCatalog("recovered"));
    const client = mockClient(request);
    const controller = new NewSessionComposerTextareaController();

    await controller.refreshCommandCatalog(client, "agent-a", 1);
    expect(skillNames(controller)).toEqual([]);
    await controller.refreshCommandCatalog(client, "agent-a", 1);

    expect(request).toHaveBeenCalledTimes(2);
    expect(skillNames(controller)).toEqual(["recovered"]);
  });
});
