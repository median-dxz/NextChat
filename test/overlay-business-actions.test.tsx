import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import Locale from "../app/locales";

const controls = vi.hoisted(() => ({
  mobile: false,
  toPng: vi.fn(),
  download: vi.fn(),
}));
vi.mock("html-to-image", () => ({ toPng: controls.toPng, toBlob: vi.fn() }));
vi.mock("../app/icons/chatgpt.png", () => ({
  default: { src: "/chatgpt.png", width: 50, height: 50 },
}));
vi.mock("../app/components/mask", () => ({ MaskAvatar: () => null }));
vi.mock("../app/components/emoji", () => ({ Avatar: () => null }));
vi.mock("../app/components/home", () => ({ Loading: () => null }));
vi.mock("../app/store/prompt", () => ({ usePromptStore: () => ({ search: vi.fn() }) }));
vi.mock("../app/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/utils")>()),
  useMobileScreen: () => controls.mobile,
  downloadAs: controls.download,
}));

import { ImagePreviewer } from "../app/components/exporter";
import { ArtifactsShareButton } from "../app/components/artifacts";
import { ToastProvider, toastManager } from "../app/components/overlay-toast";
import { useChatStore } from "../app/store/chat";

afterEach(() => {
  act(() => toastManager.close());
  cleanup();
  vi.restoreAllMocks();
});

test.each([
  { label: "desktop closed", mobile: false, closeBeforeFinish: true, downloads: 1, previews: 0 },
  { label: "mobile closed", mobile: true, closeBeforeFinish: true, downloads: 0, previews: 0 },
  { label: "mobile open", mobile: true, closeBeforeFinish: false, downloads: 0, previews: 1 },
])(
  "image export handles async completion ($label)",
  async ({ mobile, closeBeforeFinish, downloads, previews }) => {
    controls.mobile = mobile;
    let complete!: (png: string) => void;
    controls.toPng.mockReturnValue(new Promise<string>((resolve) => (complete = resolve)));
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const openImage = vi.fn();
    const view = (active: boolean) => (
      <ToastProvider>
        <ImagePreviewer
          active={active}
          sessionId={useChatStore.getState().currentSession().id}
          onOpenImage={openImage}
          topic="Export"
          messages={[]}
          includeReasoning={false}
        />
      </ToastProvider>
    );

    const rendered = render(view(true));
    fireEvent.click(screen.getByRole("button", { name: Locale.Export.Download }));
    if (closeBeforeFinish) rendered.rerender(view(false));
    await act(async () => complete("data:image/png;base64,fixture"));

    expect(download).toHaveBeenCalledTimes(downloads);
    expect(openImage).toHaveBeenCalledTimes(previews);
    if (previews > 0) {
      expect(openImage).toHaveBeenCalledWith("data:image/png;base64,fixture");
    }
  },
);

test("share downloads the submitted HTML snapshot even if source code changes later", async () => {
  let code = "<html>submitted</html>";
  controls.download.mockResolvedValue(undefined);

  render(<ArtifactsShareButton id="shared-html" getCode={() => code} />);
  fireEvent.click(screen.getByRole("button", { name: Locale.Export.Artifacts.Title }));

  const dialog = await screen.findByRole("dialog", { name: Locale.Export.Artifacts.Title });
  code = "<html>changed</html>";
  fireEvent.click(within(dialog).getByRole("button", { name: Locale.Export.Download }));

  expect(controls.download).toHaveBeenCalledExactlyOnceWith(
    "<html>submitted</html>",
    "shared-html.html",
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});
