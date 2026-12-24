import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { IconButton } from "../app/components/button";

vi.mock("../app/components/emoji", () => ({ Avatar: () => null }));
vi.mock("../app/store/prompt", () => ({ usePromptStore: () => ({ search: vi.fn() }) }));
import { Modal, DialogSurface, type ModalContentProps } from "../app/components/modal";
import { ConfirmProvider, useConfirm } from "../app/components/overlay-confirm";
import { SelectorDialog, useSelector } from "../app/components/selector";
import { useModalState } from "../app/components/use-modal-state";
import Locale from "../app/locales";

function mount(children: React.ReactNode) {
  return render(
    <MemoryRouter>
      <ConfirmProvider>{children}</ConfirmProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

function ConfirmButton({ result }: { result: (value: boolean) => void }) {
  const confirm = useConfirm();
  return <IconButton onClick={async () => result(await confirm("Delete item?"))} text="Ask" />;
}

test.each(["confirm", "cancel", "escape"] as const)(
  "confirmation resolves %s choice and defaults focus to Cancel",
  async (choice) => {
    const result = vi.fn();
    mount(<ConfirmButton result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));

    const dialog = await screen.findByRole("alertdialog");
    if (choice === "cancel") {
      await waitFor(() =>
        expect(within(dialog).getByRole("button", { name: Locale.UI.Cancel })).toHaveFocus(),
      );
    }

    if (choice === "escape") {
      fireEvent.keyDown(dialog, { key: "Escape" });
    } else {
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: choice === "confirm" ? Locale.UI.Confirm : Locale.UI.Cancel,
        }),
      );
    }

    await waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(choice === "confirm"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  },
);

test("dismissing a nested confirmation keeps the parent modal open", async () => {
  const result = vi.fn();
  function Parent(props: ModalContentProps) {
    return (
      <DialogSurface {...props} title="Parent">
        <ConfirmButton result={result} />
      </DialogSurface>
    );
  }
  function Trigger() {
    const parent = useModalState<{}>();
    return (
      <>
        <IconButton onClick={() => parent.show({})} text="Open parent" />
        <Modal {...parent.modalProps}>{parent.data && <Parent />}</Modal>
      </>
    );
  }

  mount(<Trigger />);
  fireEvent.click(screen.getByRole("button", { name: "Open parent" }));
  await screen.findByRole("dialog", { name: "Parent" });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));

  const child = await screen.findByRole("alertdialog");
  fireEvent.keyDown(child, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(screen.getByRole("dialog", { name: "Parent" })).toBeInTheDocument();
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
});

test("unmounting the confirmation provider resolves its pending promise as false", async () => {
  const result = vi.fn();
  const view = mount(<ConfirmButton result={result} />);
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await screen.findByRole("alertdialog");

  view.unmount();
  await waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(false));
});

test.each([
  { label: "single select", multiple: false, selected: undefined, shouldClose: true },
  { label: "multi select", multiple: true, selected: undefined, shouldClose: false },
  { label: "re-selecting active single option", multiple: false, selected: ["a"], shouldClose: true },
])("selection applies immediately ($label)", async ({ multiple, selected, shouldClose }) => {
  const selection = vi.fn();
  function Trigger() {
    const { select, dialogProps } = useSelector();
    return (
      <>
        <IconButton
          text="Choose"
          onClick={() =>
            select({
              title: "Choose",
              multiple,
              selected,
              items: [{ title: "Alpha", value: "a" }],
              onSelection: selection,
            })
          }
        />
        <SelectorDialog {...dialogProps} />
      </>
    );
  }

  mount(<Trigger />);
  fireEvent.click(screen.getByRole("button", { name: "Choose" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose" });

  fireEvent.click(screen.getByRole(multiple ? "checkbox" : "radio", { name: "Alpha" }));
  expect(selection).toHaveBeenCalledExactlyOnceWith(["a"]);

  if (shouldClose) {
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Choose" })).not.toBeInTheDocument(),
    );
  } else {
    expect(dialog).toBeInTheDocument();
  }
});
