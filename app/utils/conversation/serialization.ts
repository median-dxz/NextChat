import { createMessage, type Message, type Node } from "./node";

export function persistMessage(message: Message) {
  const {
    id,
    createdAt,
    updatedAt,
    role,
    content,
    reasoning,
    reasoningDurationMs,
    isError,
    model,
    tools,
    audioUrl,
  } = message;

  const interrupted = message.streaming && !reasoning && content.length === 0;

  return {
    id,
    createdAt,
    updatedAt,
    role,
    content,
    reasoning,
    reasoningDurationMs,
    isError: isError || interrupted,
    model,
    tools,
    audioUrl,
  };
}

function nodeFields(node: PersistedNode | SerializedNode) {
  const { parentId, outlineLevel, activeBranchRootId, nodeSummaries } = node;

  return { parentId, outlineLevel, activeBranchRootId, nodeSummaries };
}

export function persistNode(node: Node) {
  return { ...persistMessage(node), ...nodeFields(node) };
}

export type PersistedMessage = Omit<Message, "streaming">;

export type PersistedNode = Omit<Node, "streaming">;

export function restoreMessage(data: PersistedMessage): Message {
  return createMessage({ ...data, streaming: false });
}

export function restoreNode(data: PersistedNode): Node {
  return { ...restoreMessage(data), ...nodeFields(data) };
}

export interface SerializedMessage extends Partial<Omit<PersistedMessage, "audioUrl">> {
  id: string;
  role: Message["role"];
  content: Message["content"];
  date: string;
  audio_url?: string;
}

export type SerializedNode = SerializedMessage &
  Pick<Node, "parentId" | "outlineLevel" | "activeBranchRootId" | "nodeSummaries">;

export function serializeMessage(message: Message): SerializedMessage {
  const { audioUrl, ...record } = persistMessage(message);

  return {
    ...record,
    date: record.createdAt ? new Date(record.createdAt).toISOString() : "",
    audio_url: audioUrl,
  };
}

export function serializeNode(node: Node): SerializedNode {
  return { ...serializeMessage(node), ...nodeFields(node) };
}

function legacyTime(date: string) {
  if (!date) {
    return 0;
  }

  const localized = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(.*)$/.exec(date);

  if (localized) {
    const [, first, second, year, time] = localized;

    // A localized pair can be either month/day or day/month.
    if (+first <= 12 && +second <= 12 && +first !== +second) {
      return 0;
    }

    date = +first > 12 ? `${year}/${second}/${first}${time}` : `${year}/${first}/${second}${time}`;
  }

  const calendar = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|[T,\s])/.exec(date);

  if (!calendar) {
    return 0;
  }

  // Date.parse rolls some invalid dates over to the following month.
  const [, year, month, day] = calendar.map(Number);

  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
    return 0;
  }

  const value = Date.parse(date);

  return Number.isFinite(value) ? value : 0;
}

export function deserializeMessage(data: SerializedMessage & { streaming?: boolean }): Message {
  return createMessage({
    ...data,
    createdAt: data.createdAt ?? legacyTime(data.date),
    audioUrl: data.audio_url,
    isError: data.isError || (data.streaming && !data.reasoning && data.content.length === 0),
    streaming: false,
  });
}

export function deserializeNode(data: SerializedNode): Node {
  return { ...deserializeMessage(data), ...nodeFields(data) };
}

export function createSerializedMessage(input: Partial<SerializedMessage>): SerializedMessage {
  return serializeMessage(
    createMessage({
      ...input,
      createdAt:
        input.createdAt ?? (input.date === undefined ? Date.now() : legacyTime(input.date)),
      audioUrl: input.audio_url,
    }),
  );
}
