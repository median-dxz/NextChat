import { produce } from "immer";
import { Context } from "./context";
import type * as ContextTypes from "./context";
import { Graph, queries, createMemory as newMemory } from "./graph";
import type * as GraphTypes from "./graph";
import * as NodeInternal from "./node";
import * as Serialization from "./serialization";
import { ConversationSummary, type SummaryQueries } from "./summary";
import { ConversationPlanning } from "./summary-planning";

export function Conversation(state: Conversation.State): Conversation.Reader {
  return Conversation.bind(state);
}

export namespace Conversation {
  export type Role = NodeInternal.Role;
  export type ContentPart = NodeInternal.ContentPart;
  export type Content = NodeInternal.Content;
  export type MessageInput = NodeInternal.MessageInput;
  export type Message = NodeInternal.Message;

  export type SerializedMessage = Serialization.SerializedMessage;
  export type SerializedNode = Serialization.SerializedNode;

  export type MessageTool = NodeInternal.MessageTool;
  export type Node = NodeInternal.Node;
  export type NodeDraft = NodeInternal.NodeDraft;

  export type Summary = NodeInternal.Summary;
  export type SummaryKind = NodeInternal.SummaryKind;
  export type SummaryProvenance = NodeInternal.SummaryProvenance;
  export type SummaryFreshness = NodeInternal.SummaryFreshness;

  export type State = GraphTypes.State;
  export type GlobalMemory = GraphTypes.GlobalMemory;
  export type ContextAssembly = ContextTypes.ContextAssembly;

  export type ReadonlyNode = NodeInternal.ReadonlyNode;
  export type ReadonlyMessage = NodeInternal.ReadonlyMessage;
  export type ReadonlyContent = NodeInternal.ReadonlyContent;

  export type PersistedMessage = Serialization.PersistedMessage;
  export type PersistedNode = Serialization.PersistedNode;

  export type NodeReader = GraphTypes.NodeReader;
  export type NodeEditor = GraphTypes.NodeEditor;

  export interface Reader extends GraphTypes.GraphReader {
    readonly summaries: SummaryQueries;
    readonly context: ContextTypes.Api;
  }

  export interface Editor extends GraphTypes.GraphEditor {
    readonly summaries: ReturnType<typeof ConversationSummary>;
  }

  // Only store transactions and Conversation.mutate may expose the editor.
  export function bind(state: State) {
    const query = queries(state);

    return Object.assign(Graph(query), {
      summaries: ConversationSummary(query, (id) => ConversationPlanning(query, id)),
      context: Context(query),
    });
  }

  export function mutate(state: State, fn: (editor: Editor) => void): State {
    return produce(state, (draft) => {
      fn(bind(draft));
    });
  }

  export const persistMessage = Serialization.persistMessage;
  export const persistNode = Serialization.persistNode;
  export const restoreMessage = Serialization.restoreMessage;
  export const restoreNode = Serialization.restoreNode;
  export const roles = NodeInternal.roles;
  export const createMessage = NodeInternal.createMessage;
  export const createSerializedMessage = Serialization.createSerializedMessage;
  export const createNode = NodeInternal.createNode;
  export const serializeMessage = Serialization.serializeMessage;
  export const serializeNode = Serialization.serializeNode;
  export const deserializeMessage = Serialization.deserializeMessage;
  export const deserializeNode = Serialization.deserializeNode;
  export const replaceText = NodeInternal.replaceText;
  export const createMemory = newMemory;
}
