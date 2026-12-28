import { current, isDraft } from "immer";
import {
  createCoverageDigest,
  createMessage,
  type MessageInput,
  type NodeDraft,
  type Node,
  type ReadonlyNode,
} from "./node";

export interface GlobalMemory {
  enabled: boolean;
  prompt: string;
  content: string;
  revision: number;
}

export interface State {
  nodes: Record<string, Node>;
  rootNodeId?: string;
  activeCursorId?: string;
}

export interface Index {
  childrenByParentId: Map<string, Node[]>;
  sameLevelChildByParentId: Map<string, Node>;
}

export interface NodeReader {
  readonly value: ReadonlyNode;
  readonly parent: this | undefined;
  readonly sameLevelSuccessor: this | undefined;
  readonly branches: readonly this[];
}

export interface NodeEditor extends NodeReader {
  shiftLevel(outlineDelta: -1 | 0 | 1): void;
  setBranch(branch?: string | Node): void;
  remove(): void;
  update(fn: (node: NodeDraft) => void): void;
  replace(message: MessageInput & Partial<NodeDraft>, updatedAt: number): void;
}

export interface GraphReader<TNode extends NodeReader = NodeReader> {
  readonly root?: TNode;
  readonly cursor?: TNode;
  validate(): void;
  node(id: string): TNode;
  findNode(id: string): TNode | undefined;
  projectActive(): readonly ReadonlyNode[];
  projectToCursor(): readonly ReadonlyNode[];
  projectTo(id: string): readonly ReadonlyNode[];
  tryProjectTo(id: string): readonly ReadonlyNode[] | undefined;
  clone(createId: () => string): State;
}

export interface GraphEditor extends GraphReader<NodeEditor> {
  moveCursor(id: string): void;
  insert(input: Node): void;
  insertReply(input: Node, userId: string): void;
  insertProjected(input: Node, previousId?: string): void;
  swap(firstId: string, secondId: string): void;
}

export const createMemory = (): GlobalMemory => {
  return {
    enabled: false,
    prompt: "",
    content: "",
    revision: 0,
  };
};

function buildIndex(nodes: State["nodes"]): Index {
  const childrenByParentId = new Map<string, Node[]>();
  const sameLevelChildByParentId = new Map<string, Node>();

  for (const node of Object.values(nodes)) {
    if (!node.parentId) {
      continue;
    }

    const parent = nodes[node.parentId];

    if (!parent) {
      throw new Error(`Missing parent ${node.parentId} for node ${node.id}`);
    }

    if (
      node.outlineLevel !== parent.outlineLevel &&
      node.outlineLevel !== parent.outlineLevel + 1
    ) {
      throw new Error(`Invalid outline transition ${parent.outlineLevel} -> ${node.outlineLevel}`);
    }

    const children = childrenByParentId.get(parent.id) ?? [];

    children.push(node);
    childrenByParentId.set(parent.id, children);

    if (node.outlineLevel === parent.outlineLevel) {
      if (sameLevelChildByParentId.has(parent.id)) {
        throw new Error(`Multiple same-level children for node ${parent.id}`);
      }

      sameLevelChildByParentId.set(parent.id, node);
    }
  }

  return { childrenByParentId, sameLevelChildByParentId };
}

export function validate(graph: State, index: Index) {
  const nodes = Object.values(graph.nodes);

  if (nodes.length === 0) {
    if (graph.rootNodeId || graph.activeCursorId) {
      throw new Error("Empty conversation graph cannot have root or cursor");
    }

    return;
  }

  const roots = nodes.filter((node) => !node.parentId);

  if (roots.length !== 1 || roots[0].id !== graph.rootNodeId) {
    throw new Error("Conversation graph must have exactly one declared root");
  }

  if (roots[0].outlineLevel !== 1) {
    throw new Error("Conversation graph root must be at outline level 1");
  }

  if (!graph.activeCursorId || !Object.hasOwn(graph.nodes, graph.activeCursorId)) {
    throw new Error("Conversation graph cursor must reference a node");
  }

  for (const node of nodes) {
    if (!Number.isInteger(node.outlineLevel) || node.outlineLevel < 1) {
      throw new Error(`Invalid outline level for node ${node.id}`);
    }

    if (node.activeBranchRootId) {
      const branch = graph.nodes[node.activeBranchRootId];

      if (!branch || branch.parentId !== node.id || branch.outlineLevel !== node.outlineLevel + 1) {
        throw new Error(`Invalid active branch for node ${node.id}`);
      }
    }
  }

  const connectedToRoot = new Set<string>();

  // Each non-root node has one parent, so a cycle cannot be reached from the root.
  collectSubtree(index, graph.rootNodeId!, connectedToRoot);

  if (connectedToRoot.size !== nodes.length) {
    const disconnected = nodes.find((node) => !connectedToRoot.has(node.id))!;

    throw new Error(`Node ${disconnected.id} is not connected to the root`);
  }

  if (!project(graph, index).some((node) => node.id === graph.activeCursorId)) {
    throw new Error("Conversation graph cursor must stay in the active projection");
  }
}

function project(graph: State, index: Index) {
  if (!graph.rootNodeId) {
    return [];
  }

  const result: Node[] = [];

  const visit = (nodeId: string) => {
    const node = graph.nodes[nodeId];

    result.push(node);

    if (node.activeBranchRootId) {
      visit(node.activeBranchRootId);
    }

    const sameLevelChild = index.sameLevelChildByParentId.get(node.id);

    if (sameLevelChild) {
      visit(sameLevelChild.id);
    }
  };

  visit(graph.rootNodeId);

  return result;
}

const indexes = new WeakMap<State["nodes"], Index>();
const activePaths = new WeakMap<State, Node[]>();

export function queries(state: State) {
  // Newly inserted nodes can be plain objects even while the tree is a draft.
  const draft = isDraft(state);

  function index() {
    if (draft) {
      return buildIndex(state.nodes);
    }

    let result = indexes.get(state.nodes);

    if (!result) {
      result = buildIndex(state.nodes);
      indexes.set(state.nodes, result);
    }

    return result;
  }

  function projectActive() {
    if (draft) {
      return project(state, index());
    }

    let result = activePaths.get(state);

    if (!result) {
      result = project(state, index());
      activePaths.set(state, result);
    }

    return result;
  }

  function tryProjectTo(id: string) {
    const path = projectActive();
    const end = path.findIndex((n) => n.id === id);

    if (end >= 0) {
      return path.slice(0, end + 1);
    }
  }

  function projectTo(id: string) {
    const path = tryProjectTo(id);

    if (!path) {
      throw new Error("Conversation target must stay in the active projection");
    }

    return path;
  }

  return {
    state,
    draft,
    index,
    projectActive,
    tryProjectTo,
    projectTo,
    projectToCursor: () => (state.activeCursorId ? projectTo(state.activeCursorId) : []),
  };
}

export type Queries = ReturnType<typeof queries>;

function prepareNodeForInsertion(
  input: Node,
  parent?: Node,
  outlineLevel = parent?.outlineLevel ?? 1,
): Node {
  return {
    ...structuredClone(isDraft(input) ? current(input) : input),
    parentId: parent?.id,
    outlineLevel,
    activeBranchRootId: undefined,
  };
}

function projectedInsertionPosition(graph: State, index: Index, previousId?: string) {
  if (!previousId) {
    return { parent: undefined, branch: undefined };
  }

  const projection = project(graph, index);
  const previousIndex = projection.findIndex((node) => node.id === previousId);

  if (previousIndex < 0) {
    throw new Error("Inserted nodes must follow an active projected node");
  }

  const previous = projection[previousIndex];
  const next = projection[previousIndex + 1];

  const targetLevel = next
    ? Math.min(previous.outlineLevel, next.outlineLevel)
    : previous.outlineLevel;

  let parent = previous;

  while (parent.outlineLevel > targetLevel && parent.parentId) {
    parent = graph.nodes[parent.parentId];
  }

  return {
    parent,
    branch: next && next.outlineLevel > targetLevel ? next : undefined,
  };
}

function getSameLevelChain(graph: State, index: Index, node: Node) {
  let root = node;

  while (root.parentId) {
    const parent = graph.nodes[root.parentId];

    if (parent.outlineLevel !== root.outlineLevel) {
      break;
    }

    root = parent;
  }

  const chain: Node[] = [];
  let current: Node | undefined = root;

  while (current) {
    chain.push(current);
    current = index.sameLevelChildByParentId.get(current.id);
  }

  return chain;
}

function getSameLevelTail(index: Index, node: Node): Node {
  let tail = node;

  while (index.sameLevelChildByParentId.has(tail.id)) {
    tail = index.sameLevelChildByParentId.get(tail.id)!;
  }

  return tail;
}

function collectSubtree(index: Index, branchId: string, collected: Set<string>) {
  const visit = (nodeId: string) => {
    collected.add(nodeId);

    for (const child of index.childrenByParentId.get(nodeId) ?? []) {
      visit(child.id);
    }
  };

  visit(branchId);
}

function clone(graph: State, createId: () => string) {
  const cloned = structuredClone(isDraft(graph) ? current(graph) : graph);
  const ids = new Map<string, string>();

  for (const node of Object.values(cloned.nodes)) {
    ids.set(node.id, createId());
  }

  const remapId = (id?: string) => (id === undefined ? undefined : ids.get(id));

  for (const node of Object.values(cloned.nodes)) {
    // The request still belongs to the original session and node.
    node.streaming = false;
    node.id = remapId(node.id)!;
    node.parentId = remapId(node.parentId);
    node.activeBranchRootId = remapId(node.activeBranchRootId);

    for (const [kind, summary] of Object.entries(node.nodeSummaries ?? {})) {
      if (!summary) {
        continue;
      }

      const sourceNodeIds = summary.sourceNodeIds.map(remapId);

      if (sourceNodeIds.some((id) => !id)) {
        delete node.nodeSummaries![kind as keyof typeof node.nodeSummaries];
        continue;
      }

      const sources = summary.sourceNodeIds.map((id) => graph.nodes[id]);

      // Digests include IDs. Recompute only for summaries that were fresh before cloning.
      if (summary.sourceDigest === createCoverageDigest(sources)) {
        summary.sourceDigest = createCoverageDigest(
          sources.map((source) => ({ ...source, id: ids.get(source.id)! })),
        );
      }

      summary.sourceNodeIds = sourceNodeIds as string[];
    }
  }

  cloned.rootNodeId = remapId(cloned.rootNodeId);
  cloned.activeCursorId = remapId(cloned.activeCursorId);

  cloned.nodes = Object.fromEntries(Object.values(cloned.nodes).map((node) => [node.id, node]));

  return cloned;
}

export function Graph(q: Queries): GraphEditor {
  const { state, index, projectActive, projectTo, projectToCursor, tryProjectTo } = q;
  const nodes = state.nodes;

  function insert(input: Node, anchor?: Node) {
    if (Object.hasOwn(nodes, input.id)) {
      throw new Error(`Duplicate conversation node id: ${input.id}`);
    }

    const node = prepareNodeForInsertion(input, anchor);

    if (anchor) {
      const next = index().sameLevelChildByParentId.get(anchor.id);

      if (next) {
        next.parentId = node.id;
      }
    } else {
      if (state.rootNodeId) {
        nodes[state.rootNodeId].parentId = node.id;
      }

      state.rootNodeId = node.id;
    }

    nodes[node.id] = node;
    state.activeCursorId = node.id;

    return node;
  }

  function restoreCursor(parent: Node, branch?: Node) {
    const relationships = index();

    if (project(state, relationships).some((n) => n.id === state.activeCursorId)) {
      return;
    }

    state.activeCursorId = branch ? getSameLevelTail(relationships, branch).id : parent.id;
  }

  function node(id: string): NodeEditor {
    if (!Object.hasOwn(nodes, id)) {
      throw new Error(`Missing conversation node ${id}`);
    }

    return {
      get value() {
        return nodes[id];
      },

      get parent() {
        const parentId = nodes[id].parentId;

        return parentId ? node(parentId) : undefined;
      },

      get sameLevelSuccessor() {
        const next = index().sameLevelChildByParentId.get(id);

        return next ? node(next.id) : undefined;
      },

      get branches() {
        return (index().childrenByParentId.get(id) ?? [])
          .filter((n) => n.outlineLevel > nodes[id].outlineLevel)
          .map((n) => node(n.id));
      },

      update(fn) {
        fn(nodes[id]);
      },

      replace(message, updatedAt) {
        const target = nodes[id];

        Object.assign(
          target,
          createMessage({ ...message, id, createdAt: target.createdAt, updatedAt }),
        );

        delete target.nodeSummaries;
      },

      shiftLevel(delta) {
        if (!delta) {
          return;
        }

        const target = nodes[id];

        if (!target.parentId) {
          throw new Error("The root node cannot change outline level");
        }

        const parent = nodes[target.parentId];
        const level = target.outlineLevel + delta;

        if (level !== parent.outlineLevel && level !== parent.outlineLevel + 1) {
          throw new Error("Invalid outline level change");
        }

        const relationships = index();
        const subtree = new Set<string>();

        collectSubtree(relationships, id, subtree);

        for (const childId of subtree) {
          nodes[childId].outlineLevel += delta;
        }

        if (delta === 1) {
          parent.activeBranchRootId = id;
        } else {
          if (parent.activeBranchRootId === id) {
            parent.activeBranchRootId = undefined;
          }

          // Use the pre-shift index until the promoted chain and the old successor are linked.
          const successor = relationships.sameLevelChildByParentId.get(parent.id);

          if (successor) {
            successor.parentId = getSameLevelTail(relationships, target).id;
          }
        }

        restoreCursor(parent, delta === 1 ? target : undefined);
      },

      setBranch(input) {
        const parent = nodes[id];
        let branch: Node | undefined;

        if (typeof input === "string") {
          if (!Object.hasOwn(nodes, input)) {
            throw new Error(`Missing conversation node ${input}`);
          }

          branch = nodes[input];

          if (branch.parentId !== id || branch.outlineLevel !== parent.outlineLevel + 1) {
            throw new Error(`Node ${branch.id} is not a branch of ${id}`);
          }
        } else if (input !== undefined) {
          if (Object.hasOwn(nodes, input.id)) {
            throw new Error(`Duplicate conversation node id: ${input.id}`);
          }

          branch = prepareNodeForInsertion(input, parent, parent.outlineLevel + 1);
          nodes[branch.id] = branch;
        }

        parent.activeBranchRootId = branch?.id;
        restoreCursor(parent, branch);
      },

      remove() {
        const value = nodes[id];
        const parent = value.parentId ? nodes[value.parentId] : undefined;
        const relationships = index();
        const next = relationships.sameLevelChildByParentId.get(id);
        const removed = new Set([id]);

        for (const child of relationships.childrenByParentId.get(id) ?? []) {
          if (child.outlineLevel > value.outlineLevel) {
            collectSubtree(relationships, child.id, removed);
          }
        }

        if (next) {
          next.parentId = value.parentId;
        }

        if (parent?.activeBranchRootId === id) {
          parent.activeBranchRootId = next?.id;
        }

        if (state.rootNodeId === id) {
          state.rootNodeId = next?.id;
        }

        if (state.activeCursorId && removed.has(state.activeCursorId)) {
          state.activeCursorId = parent?.id ?? next?.id;
        }

        for (const key of removed) {
          delete nodes[key];
        }
      },
    };
  }

  return {
    get root() {
      return state.rootNodeId ? node(state.rootNodeId) : undefined;
    },

    get cursor() {
      return state.activeCursorId ? node(state.activeCursorId) : undefined;
    },

    node,
    findNode: (id) => (Object.hasOwn(nodes, id) ? node(id) : undefined),
    validate: () => validate(state, index()),
    projectActive,
    projectTo,
    tryProjectTo,
    projectToCursor,
    clone: (createId) => clone(state, createId),

    moveCursor(id) {
      if (!projectActive().some((n) => n.id === id)) {
        throw new Error("Conversation cursor must stay in the active projection");
      }

      state.activeCursorId = id;
    },

    insert(input) {
      insert(input, state.activeCursorId ? nodes[state.activeCursorId] : undefined);
    },

    insertReply(input, userId) {
      this.moveCursor(userId);

      const user = nodes[userId];
      const children = index().childrenByParentId.get(userId) ?? [];
      const reply = insert(input, user);

      for (const child of children) {
        if (child.outlineLevel > user.outlineLevel) {
          child.parentId = reply.id;
        }
      }

      reply.activeBranchRootId = user.activeBranchRootId;
      user.activeBranchRootId = undefined;
    },

    insertProjected(input, previousId) {
      const { parent, branch } = projectedInsertionPosition(state, index(), previousId);
      const inserted = insert(input, parent);

      if (branch && parent) {
        parent.activeBranchRootId = undefined;
        inserted.activeBranchRootId = branch.id;
        branch.parentId = inserted.id;
      }
    },

    swap(firstId, secondId) {
      const first = nodes[firstId],
        second = nodes[secondId];

      if (!first || !second) {
        throw new Error("Cannot swap missing nodes");
      }

      if (first.outlineLevel !== second.outlineLevel) {
        throw new Error("Only nodes at the same outline level can be swapped");
      }

      const chain = getSameLevelChain(state, index(), first);

      const a = chain.indexOf(first),
        b = chain.indexOf(second);

      if (b < 0) {
        throw new Error("Only nodes in the same outline chain can be swapped");
      }

      const root = chain[0],
        parentId = root.parentId;

      [chain[a], chain[b]] = [chain[b], chain[a]];

      chain.forEach((node, index) => {
        node.parentId = index === 0 ? parentId : chain[index - 1].id;
      });

      if (state.rootNodeId === root.id) {
        state.rootNodeId = chain[0].id;
      }

      if (parentId && nodes[parentId].activeBranchRootId === root.id) {
        nodes[parentId].activeBranchRootId = chain[0].id;
      }
    },
  };
}
