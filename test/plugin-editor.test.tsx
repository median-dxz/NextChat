import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PluginPage } from "../app/components/plugin";
import { toastManager } from "../app/components/overlay-toast";
import Locale from "../app/locales";
import { FunctionToolService, usePluginStore } from "../app/store/plugin";

vi.mock("../app/store/prompt", () => ({ usePromptStore: () => ({ search: vi.fn() }) }));

const content = JSON.stringify({
  openapi: "3.0.0",
  info: { title: "Saved", version: "1" },
  paths: {},
});

beforeEach(() => {
  render(
    <MemoryRouter>
      <PluginPage />
    </MemoryRouter>,
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  usePluginStore.setState({ plugins: {} });
  FunctionToolService.tools = {};
});

async function openEditor() {
  fireEvent.click(screen.getByRole("button", { name: Locale.Plugin.Page.Create }));
  return screen.findByRole("dialog");
}

test("only confirmation validates and publishes the whole draft", async () => {
  const notify = vi.spyOn(toastManager, "add");
  vi.spyOn(console, "error").mockImplementation(() => {});

  const dialog = await openEditor();
  const form = within(dialog);
  const editor = form.getByLabelText(Locale.Plugin.EditModal.Content);
  const confirm = form.getByRole("button", { name: Locale.UI.Confirm });

  fireEvent.change(form.getByRole("combobox"), { target: { value: "bearer" } });
  const token = form.getByLabelText(Locale.Plugin.Auth.Token);
  fireEvent.change(token, { target: { value: "secret" } });

  fireEvent.change(editor, { target: { value: "[" } });
  fireEvent.blur(editor);

  expect(notify).not.toHaveBeenCalled();

  fireEvent.click(confirm);

  expect(notify).toHaveBeenCalledTimes(1);
  expect(editor).toHaveValue("[");
  expect(usePluginStore.getState().getAll()).toHaveLength(0);

  fireEvent.change(editor, { target: { value: content } });
  fireEvent.blur(editor);

  expect(usePluginStore.getState().getAll()).toHaveLength(0);

  fireEvent.click(confirm);
  await waitFor(() => expect(dialog).not.toBeInTheDocument());

  expect(usePluginStore.getState().getAll()).toMatchObject([
    { content, authType: "bearer", authToken: "secret", title: "Saved" },
  ]);
});

test.each(["confirm", "cancel", "escape"])(
  "imported content and authentication follow %s",
  async (action) => {
    const dialog = await openEditor();
    const editor = within(dialog).getByLabelText(Locale.Plugin.EditModal.Content);

    fireEvent.change(editor, { target: { value: content } });
    fireEvent.click(within(dialog).getByRole("button", { name: Locale.UI.Confirm }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const saved = structuredClone(usePluginStore.getState().getAll());

    fireEvent.click(screen.getByRole("button", { name: Locale.Plugin.Item.Edit }));
    const edit = await screen.findByRole("dialog");
    const form = within(edit);

    fireEvent.change(form.getByRole("combobox"), { target: { value: "custom" } });

    const imported = content.replace("Saved", "Imported");
    vi.mocked(fetch).mockResolvedValueOnce(new Response(imported));

    const url = form.getByRole("textbox", { name: Locale.Plugin.EditModal.Load });
    const load = form.getByRole("button", { name: Locale.Plugin.EditModal.Load });

    fireEvent.change(url, { target: { value: "https://example.com/plugin.json" } });
    fireEvent.click(load);

    const schema = form.getByLabelText(Locale.Plugin.EditModal.Content);
    const formatted = JSON.stringify(JSON.parse(imported), null, 2);
    await waitFor(() => expect(schema).toHaveValue(formatted));

    expect(usePluginStore.getState().getAll()).toEqual(saved);

    if (action === "escape") {
      fireEvent.keyDown(edit, { key: "Escape" });
    } else {
      const name = action === "confirm" ? Locale.UI.Confirm : Locale.UI.Cancel;
      fireEvent.click(form.getByRole("button", { name }));
    }

    await waitFor(() => expect(edit).not.toBeInTheDocument());

    if (action === "confirm") {
      expect(usePluginStore.getState().getAll()).toMatchObject([
        { id: saved[0].id, title: "Imported", authType: "custom" },
      ]);
    } else {
      expect(usePluginStore.getState().getAll()).toEqual(saved);
    }
  },
);

test("closing aborts the import and the next editor starts without a URL", async () => {
  const dialog = await openEditor();
  const form = within(dialog);
  const url = "https://example.com/plugin.json";
  const input = form.getByRole("textbox", { name: Locale.Plugin.EditModal.Load });

  vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.input(input, { target: { value: url } });
  fireEvent.click(form.getByRole("button", { name: Locale.Plugin.EditModal.Load }));

  const [request, options] = vi.mocked(fetch).mock.lastCall!;
  expect(request).toBe(url);

  fireEvent.click(form.getByRole("button", { name: Locale.UI.Close }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());

  expect(options?.signal?.aborted).toBe(true);
  expect(usePluginStore.getState().getAll()).toHaveLength(0);

  const next = within(await openEditor());
  const name = Locale.Plugin.EditModal.Load;

  expect(next.getByRole("textbox", { name })).toHaveValue("");
  expect(next.getByRole("button", { name })).toBeDisabled();
});
