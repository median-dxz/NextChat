import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  within,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { StrictMode } from "react";
import { ToastProvider, toastManager } from "../app/components/overlay-toast";
import { ConfirmProvider } from "../app/components/overlay-confirm";
import { useModalState } from "../app/components/use-modal-state";
import { Modal } from "../app/components/modal";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../app/store/prompt", () => ({ usePromptStore: () => ({ search: vi.fn() }) }));
vi.mock("../app/components/markdown", () => ({
  Markdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { NodeViewerModal } from "../app/components/chat";
import { EditMessageModal } from "../app/components/chat/edit-message-modal";
import { useChatStore } from "../app/store/chat";
import { ChatGPTApi } from "../app/client/platforms/openai";
import { ServiceProvider } from "../app/constant";
import { Conversation } from "../app/utils/conversation";
import { generatedSummary, linearConversation } from "./fixtures/conversation";
import Locale from "../app/locales";

const original = useChatStore.getState();

async function render(node: React.ReactNode) {
  const view = testingRender(
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>{node}</ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(within(view.container).getByRole("button", { name: "Open editor" }));
  await view.findByRole("dialog", {
    name: (name) => name === Locale.Chat.Graph.Node || name === Locale.Chat.EditMessage.Title,
  });
  return view;
}

beforeEach(() => {
  const session = {
    ...structuredClone(original.sessions[0]),
    ...linearConversation([
      { id: "u", role: "user", content: "saved question" },
      { id: "a", role: "assistant", content: "saved answer" },
    ]),
    topic: "saved title",
  };

  useChatStore.setState({ sessions: [session], currentSessionIndex: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();

  useChatStore.setState({
    sessions: original.sessions,
    currentSessionIndex: original.currentSessionIndex,
  });
});

function EditorScope({
  sessionId,
  nodeId,
  onPin = () => {},
}: {
  sessionId: string;
  nodeId?: string;
  onPin?(message: Conversation.Message): void;
}) {
  const editor = useModalState();
  return (
    <>
      <button onClick={() => editor.show()}>Open editor</button>
      <Modal {...editor.modalProps}>
        {nodeId ? (
          <NodeViewerModal
            sessionId={sessionId}
            active={editor.modalProps.open}
            nodeId={nodeId}
            onPin={onPin}
          />
        ) : (
          <EditMessageModal sessionId={sessionId} active={editor.modalProps.open} />
        )}
      </Modal>
    </>
  );
}

function EditorHost(props: Omit<React.ComponentProps<typeof EditorScope>, "sessionId">) {
  const sessionId = useChatStore((state) => state.currentSession().id);
  return <EditorScope key={sessionId} sessionId={sessionId} {...props} />;
}

function holdExit(dialog: HTMLElement) {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  Object.defineProperty(dialog, "getAnimations", {
    value: () => [{ finished, effect: { getTiming: () => ({ duration: 300 }) } }],
  });
  return finish;
}

describe("session editor lifecycle", () => {
  test("closing releases the editing lease before its draft finishes exiting", async () => {
    const beginEdit = vi.spyOn(useChatStore.getState(), "beginSessionEdit");
    const view = testingRender(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <EditorHost />
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(beginEdit).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Open editor" }));
    await view.findByRole("dialog");
    fireEvent.input(view.getByDisplayValue("saved title"), {
      target: { value: "discarded title" },
    });
    const dialog = view.getByRole("dialog");
    const finishExit = holdExit(dialog);
    fireEvent.click(view.getByRole("button", { name: Locale.UI.Cancel }));
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue("discarded title")).toBeInTheDocument();
    const lease = useChatStore
      .getState()
      .beginSessionEdit(useChatStore.getState().currentSession().id);
    lease.release();
    await act(async () => finishExit());
    await waitFor(() => expect(view.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(view.getByRole("button", { name: "Open editor" }));
    await view.findByRole("dialog");
    expect(view.getByDisplayValue("saved title")).toBeInTheDocument();
  });
  test.each(["result", "error"])("Cancel invalidates a late generation %s", async (outcome) => {
    const provider = vi.spyOn(ChatGPTApi.prototype, "chat").mockResolvedValue(undefined);
    const notify = vi.spyOn(toastManager, "add");
    const saved = structuredClone(useChatStore.getState().currentSession());
    saved.mask.modelConfig.compressModel = "summary-model";
    saved.mask.modelConfig.compressProviderName = ServiceProvider.OpenAI;
    useChatStore.setState({ sessions: [saved] });

    const view = await render(<EditorHost nodeId="a" />);
    const segment = view.getByText(Locale.Chat.Graph.Segment).closest("details")!;
    fireEvent.click(
      within(segment).getByRole("button", { name: Locale.Chat.Graph.GenerateSummary }),
    );

    expect(view.getByDisplayValue("saved answer")).toBeDisabled();
    expect(view.getByRole("button", { name: Locale.Chat.Graph.Save })).toBeDisabled();
    expect(view.getByRole("button", { name: Locale.UI.Cancel })).toBeEnabled();

    const dialog = view.getByRole("dialog");
    const finishExit = holdExit(dialog);
    fireEvent.click(view.getByRole("button", { name: Locale.UI.Cancel }));

    await act(async () => {
      if (outcome === "result")
        provider.mock.calls[0][0].onFinish("late", new Response(null, { status: 200 }));
      else provider.mock.calls[0][0].onError?.(new Error("late generation error"));
    });

    expect(dialog).toBeInTheDocument();
    expect(notify).not.toHaveBeenCalled();
    await act(async () => finishExit());
    await waitFor(() => expect(view.queryByRole("dialog")).not.toBeInTheDocument());
    expect(provider).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().currentSession()).toEqual(saved);
    expect(notify).not.toHaveBeenCalled();
  });

  test("saving a pinned input snapshots the draft and survives cancelling node edits", async () => {
    const saved = structuredClone(useChatStore.getState().currentSession());
    const onPin = vi.fn((message: Conversation.Message) =>
      useChatStore.getState().updateSession(saved.id, (session) => {
        session.pinnedInputs.push(message);
      }),
    );

    const view = await render(<EditorHost nodeId="a" onPin={onPin} />);
    fireEvent.change(view.getByDisplayValue("saved answer"), {
      target: { value: "prompt draft" },
    });
    fireEvent.click(view.getByRole("button", { name: `${Locale.Chat.Graph.Role}: assistant` }));
    fireEvent.change(view.getByRole("combobox", { name: Locale.Chat.Graph.Role }), {
      target: { value: "system" },
    });
    fireEvent.click(view.getByRole("button", { name: Locale.Chat.Graph.SaveToPinned }));

    expect(onPin).toHaveBeenCalledWith(
      expect.objectContaining({ content: "prompt draft", role: "system" }),
    );
    expect(view.getByRole("dialog")).toBeInTheDocument();
    expect(useChatStore.getState().currentSession().messages).toEqual(saved.messages);
    fireEvent.change(view.getByDisplayValue("prompt draft"), {
      target: { value: "discarded answer" },
    });

    fireEvent.click(view.getByRole("button", { name: Locale.UI.Cancel }));

    expect(useChatStore.getState().currentSession().pinnedInputs.at(-1)?.content).toBe(
      "prompt draft",
    );
    expect(useChatStore.getState().currentSession().pinnedInputs.at(-1)?.role).toBe("system");
    expect(useChatStore.getState().currentSession().messages).toEqual(saved.messages);
  });

  test.each(["Cancel", "Escape"])("%s discards edits and releases the lease", async (method) => {
    const saved = structuredClone(useChatStore.getState().currentSession());

    const view = await render(
      <StrictMode>
        <EditorHost />
      </StrictMode>,
    );
    fireEvent.input(view.getByDisplayValue("saved title"), {
      target: { value: "discarded title" },
    });
    fireEvent.change(view.getByDisplayValue("saved question"), {
      target: { value: "discarded question" },
    });

    const dialog = view.getByRole("dialog");
    if (method === "Cancel") fireEvent.click(view.getByRole("button", { name: Locale.UI.Cancel }));
    if (method === "Escape") {
      const input = view.getByDisplayValue("discarded question");
      act(() => input.focus());
      expect(input).toHaveFocus();

      expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);

      expect(input).not.toHaveFocus();
      expect(dialog).toBeInTheDocument();
      expect(input).toHaveValue("discarded question");
      expect(useChatStore.getState().currentSession()).toEqual(saved);

      fireEvent.keyDown(dialog, { key: "Escape" });
    }
    expect(useChatStore.getState().currentSession()).toEqual(saved);

    const lease = useChatStore.getState().beginSessionEdit(saved.id);
    lease.release();
  });

  test("a generating reply keeps its place between editable messages", async () => {
    const session = {
      ...useChatStore.getState().currentSession(),
      ...linearConversation([
        { role: "user", content: "before" },
        { role: "assistant", streaming: true, content: "partial" },
        { role: "user", content: "after" },
      ]),
    };
    useChatStore.setState({ sessions: [session] });
    const view = await render(<EditorHost />);
    const indicator = view.getByRole("img", { name: Locale.Chat.Typing });
    expect(
      view.getByDisplayValue("before").compareDocumentPosition(indicator) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      indicator.compareDocumentPosition(view.getByDisplayValue("after")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(view.queryByDisplayValue("partial")).not.toBeInTheDocument();
    expect(
      view.queryByRole("button", { name: Locale.Chat.Graph.Drag + " 2" }),
    ).not.toBeInTheDocument();
  });

  test("Confirm preserves the completed reply and publishes local edits atomically", async () => {
    const provider = vi.spyOn(ChatGPTApi.prototype, "chat").mockResolvedValue(undefined);
    const saved = structuredClone(useChatStore.getState().currentSession());
    saved.mask.modelConfig.providerName = ServiceProvider.OpenAI;
    saved.mask.modelConfig.enableConversationSummaries = false;
    useChatStore.setState({ sessions: [saved] });
    const run = await useChatStore.getState().onUserInput("current question");
    const request = provider.mock.calls[0][0];
    request.onUpdate?.({ content: "partial answer", reasoning: "" });
    const view = await render(<EditorHost />);
    expect(view.queryByDisplayValue("partial answer")).not.toBeInTheDocument();
    expect(view.getByRole("img", { name: Locale.Chat.Typing })).toBeInTheDocument();

    fireEvent.click(view.getByRole("button", { name: `${Locale.Chat.Actions.Delete} 3` }));
    expect(view.getByText(Locale.Chat.EditMessage.ExcludedNodeAffected)).toBeInTheDocument();
    expect(view.getByDisplayValue("current question")).toBeInTheDocument();

    await act(async () => {
      request.onUpdate?.({ content: "partial answer", reasoning: "finished reasoning" });
      request.onFinish("finished answer", new Response(null, { status: 200 }));
      await run.completion;
    });
    const finished = useChatStore
      .getState()
      .currentSession()
      .messages.find((node) => node.id === run.assistantNodeId)!;
    expect(finished).toMatchObject({
      content: "finished answer",
      reasoning: "finished reasoning",
      streaming: false,
    });
    expect(view.queryByDisplayValue("finished answer")).not.toBeInTheDocument();
    expect(view.getByRole("img", { name: Locale.Chat.Typing })).toBeInTheDocument();
    const published: Array<{ topic: string; content: Conversation.Content }> = [];
    const unsubscribe = useChatStore.subscribe((store) => {
      const session = store.currentSession();
      published.push({ topic: session.topic, content: session.messages[0].content });
    });

    try {
      fireEvent.input(view.getByDisplayValue("saved title"), {
        target: { value: "confirmed title" },
      });
      fireEvent.change(view.getByDisplayValue("saved question"), {
        target: { value: "confirmed question" },
      });

      expect(published).toEqual([]);

      vi.spyOn(useChatStore.getState(), "updateSession").mockImplementationOnce(() => {
        throw new Error("Edit could not be saved");
      });
      fireEvent.click(view.getByRole("button", { name: Locale.UI.Confirm }));
      expect(view.getByText("Edit could not be saved")).toBeInTheDocument();
      expect(view.getByRole("dialog", { name: Locale.Chat.EditMessage.Title })).toBeInTheDocument();
      expect(published).toEqual([]);

      fireEvent.click(view.getByRole("button", { name: Locale.UI.Confirm }));

      expect(published).toEqual([{ topic: "confirmed title", content: "confirmed question" }]);
      expect(
        useChatStore
          .getState()
          .currentSession()
          .messages.find((node) => node.id === run.assistantNodeId),
      ).toEqual(finished);

      const reopened = await render(<EditorHost />);
      expect(reopened.getByDisplayValue("finished answer")).toBeEnabled();
      expect(reopened.queryByRole("img", { name: Locale.Chat.Typing })).not.toBeInTheDocument();
    } finally {
      unsubscribe();
    }
  });

  test.each(["unmount", "switch"])(
    "%s discards the draft and frees its session",
    async (method) => {
      const saved = structuredClone(useChatStore.getState().currentSession());
      const view = await render(
        <StrictMode>
          <EditorHost />
        </StrictMode>,
      );
      fireEvent.input(view.getByDisplayValue("saved title"), { target: { value: "discarded" } });
      if (method === "unmount") view.unmount();
      if (method === "switch")
        act(() => {
          useChatStore.setState((state) => ({
            sessions: [...state.sessions, { ...structuredClone(saved), id: "other" }],
            currentSessionIndex: state.sessions.length,
          }));
        });
      await waitFor(() => expect(view.queryByRole("dialog")).not.toBeInTheDocument());
      const remaining = useChatStore.getState().sessions.find((item) => item.id === saved.id);
      expect(remaining).toEqual(saved);

      act(() => {
        useChatStore.setState({ currentSessionIndex: 0 });
      });
      const lease = useChatStore.getState().beginSessionEdit(saved.id);
      lease.release();
    },
  );

  test("saving a generated summary after editing confirms the final source and preserves coverage", async () => {
    const provider = vi.spyOn(ChatGPTApi.prototype, "chat").mockResolvedValue(undefined);
    const saved = structuredClone(useChatStore.getState().currentSession());
    saved.mask.modelConfig.compressModel = "summary-model";
    saved.mask.modelConfig.compressProviderName = ServiceProvider.OpenAI;
    useChatStore.setState({ sessions: [saved] });
    const view = await render(<EditorHost nodeId="a" />);
    const segment = view.getByText(Locale.Chat.Graph.Segment).closest("details")!;

    fireEvent.click(
      within(segment).getByRole("button", { name: Locale.Chat.Graph.GenerateSummary }),
    );
    await act(async () => {
      provider.mock.calls[0][0].onFinish("generated summary", new Response(null, { status: 200 }));
    });

    const summaryInput = view.getByDisplayValue("generated summary");
    expect(summaryInput).toBeEnabled();
    fireEvent.change(summaryInput, { target: { value: " \n " } });
    expect(summaryInput).toHaveValue(" \n ");

    fireEvent.change(summaryInput, { target: { value: "manual summary" } });
    fireEvent.change(view.getByDisplayValue("saved answer"), {
      target: { value: "revised answer" },
    });
    fireEvent.click(view.getByRole("button", { name: Locale.Chat.Graph.Save }));

    const sources = saved.messages.map((node) =>
      node.id === "a" ? { ...node, content: "revised answer" } : node,
    );

    expect(
      Conversation(useChatStore.getState().currentSession()).node("a").value.nodeSummaries?.segment,
    ).toEqual(generatedSummary(sources, "manual summary", "user-edited"));
  });
});
