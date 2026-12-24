import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useUpdateStore } from "../app/store/update";

beforeEach(() => {
  useUpdateStore.setState({ versionType: "tag", remoteVersion: "previous", lastUpdate: 0 });
});
afterEach(() => vi.restoreAllMocks());

test("HTTP failure keeps the previous remote version", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify([{ name: "v9.0.0" }]), { status: 403 }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});

  await useUpdateStore.getState().getLatestVersion(true);

  expect(useUpdateStore.getState().remoteVersion).toBe("previous");
});

test("malformed response keeps the previous remote version", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ message: "unexpected response" })),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});

  await useUpdateStore.getState().getLatestVersion(true);

  expect(useUpdateStore.getState().remoteVersion).toBe("previous");
});

test.each([
  ["tag", [{ name: "v9.0.0" }], "v9.0.0"],
  [
    "date",
    [{ commit: { author: { date: "2026-10-13T00:00:00Z" } } }],
    String(Date.parse("2026-10-13T00:00:00Z")),
  ],
] as const)(
  "%s check updates the remote version on success",
  async (versionType, response, expected) => {
    useUpdateStore.setState({ versionType });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(response)));

    await useUpdateStore.getState().getLatestVersion(true);

    expect(useUpdateStore.getState().remoteVersion).toBe(expected);
  },
);
