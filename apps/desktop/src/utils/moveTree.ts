import { INITIAL_FEN } from '../constants/xiangqiConstants';
import { decodeRedCpToEval } from './evalFormat';
import {
  BoardAnnotationColor,
  BoardAnnotationSnapshot,
  Camp,
  CompactMoveTree,
  CompactMoveTreeNode,
  MoveNag,
  MoveQuality,
  MoveRecord,
  MoveTreeNode,
  MoveTreeState,
  Piece,
  Position,
  SiblingVariationOption,
} from '../types/xiangqi';
import {
  buildBoardGrid,
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  isCampInCheck,
  normalizePgnMoveToken,
  parseFenToPieces,
  resolvePgnMoveToken,
} from './xiangqiRules';

export const MOVE_TREE_ROOT_ID = 'root';

export function formatVariationLabel(branchIndex: number, depth = 0): string {
  if (depth > 0) return `子变${branchIndex}`;
  return `变着${branchIndex}`;
}

let nodeCounter = 0;
export function generateTreeNodeId(ply: number): string {
  nodeCounter = (nodeCounter + 1) % 1000000;
  return `n_${ply}_${Date.now().toString(36)}_${nodeCounter.toString(36)}`;
}

export function cloneAnnotations(
  annotations?: BoardAnnotationSnapshot
): BoardAnnotationSnapshot | undefined {
  if (!annotations) return undefined;
  const arrows = Array.isArray(annotations.arrows)
    ? annotations.arrows.map((a, idx) => ({
        id: a.id || `arr-${idx}-${a.from.row}${a.from.col}-${a.to.row}${a.to.col}`,
        from: { row: a.from.row, col: a.from.col },
        to: { row: a.to.row, col: a.to.col },
        color: a.color,
      }))
    : [];
  const circles = Array.isArray(annotations.circles)
    ? annotations.circles.map((c, idx) => ({
        id: c.id || `cir-${idx}-${c.pos.row}${c.pos.col}`,
        pos: { row: c.pos.row, col: c.pos.col },
        color: c.color,
      }))
    : [];
  if (arrows.length === 0 && circles.length === 0) return undefined;
  return { arrows, circles };
}

export function hasNonEmptyAnnotations(annotations?: BoardAnnotationSnapshot): boolean {
  if (!annotations) return false;
  return (annotations.arrows?.length ?? 0) > 0 || (annotations.circles?.length ?? 0) > 0;
}

export function areAnnotationsEqual(
  a?: BoardAnnotationSnapshot,
  b?: BoardAnnotationSnapshot
): boolean {
  const aEmpty = !hasNonEmptyAnnotations(a);
  const bEmpty = !hasNonEmptyAnnotations(b);
  if (aEmpty && bEmpty) return true;
  if (aEmpty !== bEmpty || !a || !b) return false;
  if (a.arrows.length !== b.arrows.length || a.circles.length !== b.circles.length) {
    return false;
  }
  for (let i = 0; i < a.arrows.length; i++) {
    const x = a.arrows[i];
    const y = b.arrows[i];
    if (
      x.color !== y.color ||
      x.from.row !== y.from.row ||
      x.from.col !== y.from.col ||
      x.to.row !== y.to.row ||
      x.to.col !== y.to.col
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.circles.length; i++) {
    const x = a.circles[i];
    const y = b.circles[i];
    if (
      x.color !== y.color ||
      x.pos.row !== y.pos.row ||
      x.pos.col !== y.pos.col
    ) {
      return false;
    }
  }
  return true;
}

export function createEmptyMoveTree(
  rootAnnotations?: BoardAnnotationSnapshot
): MoveTreeState {
  const rootNode: MoveTreeNode = {
    id: MOVE_TREE_ROOT_ID,
    parentId: null,
    ply: 0,
    move: null,
    childrenIds: [],
    annotations: cloneAnnotations(rootAnnotations),
  };
  return {
    rootId: MOVE_TREE_ROOT_ID,
    nodes: { [MOVE_TREE_ROOT_ID]: rootNode },
    activeNodeId: MOVE_TREE_ROOT_ID,
  };
}

export function buildMoveTreeFromLinearMoves(
  moves: MoveRecord[],
  rootAnnotations?: BoardAnnotationSnapshot,
  activePly?: number
): MoveTreeState {
  const tree = createEmptyMoveTree(rootAnnotations);
  let parentId = tree.rootId;
  let targetActiveId = tree.rootId;

  moves.forEach((rawMove, idx) => {
    const ply = idx + 1;
    const nodeId = `m_${ply}`;
    const moveCopy: MoveRecord = {
      ...rawMove,
      ply,
      annotations: cloneAnnotations(rawMove.annotations),
    };
    const node: MoveTreeNode = {
      id: nodeId,
      parentId,
      ply,
      move: moveCopy,
      childrenIds: [],
      annotations: cloneAnnotations(rawMove.annotations),
    };
    tree.nodes[nodeId] = node;
    tree.nodes[parentId] = {
      ...tree.nodes[parentId],
      childrenIds: [...tree.nodes[parentId].childrenIds, nodeId],
    };
    parentId = nodeId;
    if (activePly !== undefined && ply === activePly) {
      targetActiveId = nodeId;
    }
  });

  if (activePly === undefined) {
    targetActiveId = parentId;
  } else if (activePly <= 0) {
    targetActiveId = tree.rootId;
  }

  tree.activeNodeId = tree.nodes[targetActiveId] ? targetActiveId : parentId;
  return tree;
}

/**
 * Legacy migration helper: converts `mainMoves` + optional single `variationMoves` / `branchOriginPly`
 * into a unified `MoveTreeState`.
 */
export function buildMoveTreeFromLegacySession(params: {
  mainMoves: MoveRecord[];
  variationMoves?: MoveRecord[] | null;
  branchOriginPly?: number | null;
  currentPly: number;
  rootAnnotations?: BoardAnnotationSnapshot;
}): MoveTreeState {
  const tree = buildMoveTreeFromLinearMoves(
    params.mainMoves,
    params.rootAnnotations,
    params.currentPly
  );

  if (
    params.variationMoves &&
    params.branchOriginPly !== null &&
    params.branchOriginPly !== undefined &&
    params.variationMoves.length > params.branchOriginPly
  ) {
    const originPly = params.branchOriginPly;
    const parentNodeId = originPly <= 0 ? tree.rootId : `m_${originPly}`;
    if (tree.nodes[parentNodeId]) {
      let cursorId = parentNodeId;
      let targetVarActiveId = cursorId;
      for (let i = originPly; i < params.variationMoves.length; i++) {
        const vm = params.variationMoves[i];
        const ply = i + 1;
        tree.activeNodeId = cursorId;
        const added = appendOrSelectMoveInTree(tree, vm);
        tree.nodes = added.tree.nodes;
        cursorId = added.nodeId;
        if (ply === params.currentPly) {
          targetVarActiveId = cursorId;
        }
      }
      tree.activeNodeId =
        params.currentPly <= originPly
          ? originPly <= 0
            ? tree.rootId
            : `m_${originPly}`
          : targetVarActiveId;
    }
  }

  return tree;
}

/**
 * Returns the primary mainline nodes (following childrenIds[0] from root).
 */
export function getMainlineNodes(tree: MoveTreeState): MoveTreeNode[] {
  const result: MoveTreeNode[] = [];
  let curr = tree.nodes[tree.rootId];
  const visited = new Set<string>();
  while (curr && curr.childrenIds.length > 0) {
    const firstChildId = curr.childrenIds[0];
    if (visited.has(firstChildId)) break;
    visited.add(firstChildId);
    const child = tree.nodes[firstChildId];
    if (!child || !child.move) break;
    result.push(child);
    curr = child;
  }
  return result;
}

export function getMainlineMoves(tree: MoveTreeState): MoveRecord[] {
  return getMainlineNodes(tree).map((n) => ({
    ...n.move!,
    annotations: cloneAnnotations(n.annotations ?? n.move?.annotations),
  }));
}

/**
 * Returns ancestor path from root (excluded) to target nodeId (included).
 */
export function getNodeAncestorsPath(
  tree: MoveTreeState,
  targetNodeId: string
): MoveTreeNode[] {
  const chain: MoveTreeNode[] = [];
  let curr: MoveTreeNode | undefined = tree.nodes[targetNodeId];
  const visited = new Set<string>();
  while (curr && curr.id !== tree.rootId) {
    if (visited.has(curr.id)) break;
    visited.add(curr.id);
    chain.push(curr);
    curr = curr.parentId ? tree.nodes[curr.parentId] : undefined;
  }
  return chain.reverse();
}

export interface ActiveBranchTimeline {
  /** Move nodes along the active branch from ply 1 to the end of its default continuation */
  timelineNodes: MoveTreeNode[];
  /** Corresponding MoveRecords along this timeline */
  timelineMoves: MoveRecord[];
  /** Current ply (0 if at root) */
  currentPly: number;
  /** True if activeNodeId is NOT on the primary mainline spine */
  isVariationActive: boolean;
  /** Ply where the active branch first diverged from the primary mainline (0-based parent ply, matching legacy branchOriginPly), or null if on mainline */
  branchOriginPly: number | null;
  /** Node ID where the active branch diverged from mainline (the non-primary child node), or null */
  branchOriginNodeId: string | null;
  /** Node ID of the deepest variation fork along the active path */
  deepestVariationForkNodeId: string | null;
  /** Parent node ID right before `deepestVariationForkNodeId` (for stepping back one branch level) */
  immediateForkParentNodeId: string | null;
}

export function getActiveBranchTimeline(tree: MoveTreeState): ActiveBranchTimeline {
  const activeNode = tree.nodes[tree.activeNodeId] || tree.nodes[tree.rootId];
  const prefixNodes = getNodeAncestorsPath(tree, activeNode.id);

  // Continue from activeNode along childrenIds[0] so `>` and `End` step forward along the active branch
  const suffixNodes: MoveTreeNode[] = [];
  let cursor = activeNode;
  const visited = new Set<string>(prefixNodes.map((n) => n.id));
  visited.add(tree.rootId);

  while (cursor && cursor.childrenIds.length > 0) {
    const nextId = cursor.childrenIds[0];
    if (visited.has(nextId)) break;
    visited.add(nextId);
    const nextNode = tree.nodes[nextId];
    if (!nextNode || !nextNode.move) break;
    suffixNodes.push(nextNode);
    cursor = nextNode;
  }

  const timelineNodes = [...prefixNodes, ...suffixNodes];
  const timelineMoves = timelineNodes.map((n) => ({
    ...n.move!,
    annotations: cloneAnnotations(n.annotations ?? n.move?.annotations),
  }));

  let isVariationActive = false;
  let branchOriginPly: number | null = null;
  let branchOriginNodeId: string | null = null;
  let deepestVariationForkNodeId: string | null = null;
  let immediateForkParentNodeId: string | null = null;

  for (const node of prefixNodes) {
    const parent = node.parentId ? tree.nodes[node.parentId] : undefined;
    if (parent && parent.childrenIds[0] !== node.id) {
      isVariationActive = true;
      if (branchOriginPly === null) {
        // Legacy branchOriginPly represents the parent ply before the variation move (node.ply - 1)
        branchOriginPly = node.ply - 1;
        branchOriginNodeId = node.id;
      }
      deepestVariationForkNodeId = node.id;
      immediateForkParentNodeId = parent.id;
    }
  }

  return {
    timelineNodes,
    timelineMoves,
    currentPly: activeNode.id === tree.rootId ? 0 : activeNode.ply,
    isVariationActive,
    branchOriginPly,
    branchOriginNodeId,
    deepestVariationForkNodeId,
    immediateForkParentNodeId,
  };
}

/**
 * Returns sibling variation options when:
 * 1. The active node itself has siblings (`parent.childrenIds.length > 1`), OR
 * 2. The active node has multiple children (`activeNode.childrenIds.length > 1`).
 */
export function getActiveSiblingContext(tree: MoveTreeState): {
  mode: 'self' | 'next';
  forkParentId: string;
  forkPly: number;
  options: SiblingVariationOption[];
} | null {
  const activeNode = tree.nodes[tree.activeNodeId];
  if (!activeNode) return null;

  if (activeNode.parentId) {
    const parent = tree.nodes[activeNode.parentId];
    if (parent && parent.childrenIds.length > 1) {
      const options: SiblingVariationOption[] = parent.childrenIds
        .map((cid, idx): SiblingVariationOption | null => {
          const child = tree.nodes[cid];
          if (!child || !child.move) return null;
          return {
            nodeId: child.id,
            index: idx,
            label: idx === 0 ? '主线' : formatVariationLabel(idx),
            ply: child.ply,
            turn: child.move.piece.camp,
            notation: child.move.notation,
            nag: child.move.nag,
            hasComment: Boolean(child.move.comment?.trim()),
            hasAnnotations: hasNonEmptyAnnotations(
              child.annotations ?? child.move.annotations
            ),
            isCurrent: child.id === activeNode.id,
            isMainChild: idx === 0,
          };
        })
        .filter((item): item is SiblingVariationOption => item !== null);

      if (options.length > 1) {
        return {
          mode: 'self',
          forkParentId: parent.id,
          forkPly: activeNode.ply,
          options,
        };
      }
    }
  }

  if (activeNode.childrenIds.length > 1) {
    const options: SiblingVariationOption[] = activeNode.childrenIds
      .map((cid, idx): SiblingVariationOption | null => {
        const child = tree.nodes[cid];
        if (!child || !child.move) return null;
        return {
          nodeId: child.id,
          index: idx,
          label: idx === 0 ? '主线' : formatVariationLabel(idx),
          ply: child.ply,
          turn: child.move.piece.camp,
          notation: child.move.notation,
          nag: child.move.nag,
          hasComment: Boolean(child.move.comment?.trim()),
          hasAnnotations: hasNonEmptyAnnotations(
            child.annotations ?? child.move.annotations
          ),
          isCurrent: idx === 0,
          isMainChild: idx === 0,
        };
      })
      .filter((item): item is SiblingVariationOption => item !== null);

    if (options.length > 1) {
      return {
        mode: 'next',
        forkParentId: activeNode.id,
        forkPly: activeNode.ply + 1,
        options,
      };
    }
  }

  return null;
}

export function getActiveNodeAnnotations(
  tree: MoveTreeState
): BoardAnnotationSnapshot {
  const active = tree.nodes[tree.activeNodeId];
  const cloned = active
    ? cloneAnnotations(active.annotations ?? active.move?.annotations)
    : undefined;
  return cloned || { arrows: [], circles: [] };
}

/**
 * Appends a move as a child of the current activeNodeId, or selects the existing child if the exact move already exists.
 */
export function appendOrSelectMoveInTree(
  tree: MoveTreeState,
  move: MoveRecord
): {
  tree: MoveTreeState;
  nodeId: string;
  isExistingChild: boolean;
  isNewVariationBranch: boolean;
} {
  const parent = tree.nodes[tree.activeNodeId] || tree.nodes[tree.rootId];
  const nextPly = parent.ply + 1;

  for (const childId of parent.childrenIds) {
    const child = tree.nodes[childId];
    if (
      child &&
      child.move &&
      child.move.from.row === move.from.row &&
      child.move.from.col === move.from.col &&
      child.move.to.row === move.to.row &&
      child.move.to.col === move.to.col
    ) {
      return {
        tree: {
          ...tree,
          activeNodeId: child.id,
        },
        nodeId: child.id,
        isExistingChild: true,
        isNewVariationBranch: parent.childrenIds[0] !== child.id,
      };
    }
  }

  const newNodeId = generateTreeNodeId(nextPly);
  const moveWithPly: MoveRecord = {
    ...move,
    ply: nextPly,
    annotations: cloneAnnotations(move.annotations),
  };
  const newNode: MoveTreeNode = {
    id: newNodeId,
    parentId: parent.id,
    ply: nextPly,
    move: moveWithPly,
    childrenIds: [],
    annotations: cloneAnnotations(move.annotations),
  };

  const isNewVariationBranch = parent.childrenIds.length > 0;

  return {
    tree: {
      ...tree,
      nodes: {
        ...tree.nodes,
        [parent.id]: {
          ...parent,
          childrenIds: [...parent.childrenIds, newNodeId],
        },
        [newNodeId]: newNode,
      },
      activeNodeId: newNodeId,
    },
    nodeId: newNodeId,
    isExistingChild: false,
    isNewVariationBranch,
  };
}

export const MAX_COMPACT_TREE_NODES = 2000;
export const MAX_IMPORT_TREE_NODES = 5000;
export const MAX_PGN_VARIATION_DEPTH = 32;
const MAX_PGN_TEXT_CHARS = 2 * 1024 * 1024;

function isValidBoardCoord(pos: unknown): pos is Position {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as { row?: unknown; col?: unknown };
  return (
    typeof p.row === 'number' &&
    typeof p.col === 'number' &&
    Number.isInteger(p.row) &&
    Number.isInteger(p.col) &&
    p.row >= 0 &&
    p.row <= 9 &&
    p.col >= 0 &&
    p.col <= 8
  );
}

const VALID_MOVE_QUALITIES = new Set<MoveQuality>(['妙', '优', '良', '缓', '败']);
const VALID_MOVE_NAGS = new Set<MoveNag>(['!!', '!', '!?', '?!', '?', '??']);

/**
 * Deeply validates and bounds an untrusted `CompactMoveTree` (from `#share=` links
 * or imported JSON backups) against prototype keys, invalid field types, and node-count DoS.
 */
export function sanitizeCompactMoveTree(raw: unknown): CompactMoveTree | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<CompactMoveTree>;
  const rootId =
    typeof candidate.rootId === 'string' && candidate.rootId.trim() && candidate.rootId.length <= 64
      ? candidate.rootId
      : MOVE_TREE_ROOT_ID;
  if (!Array.isArray(candidate.rootChildrenIds)) return undefined;
  if (!candidate.nodes || typeof candidate.nodes !== 'object') return undefined;

  const rawNodes = candidate.nodes as Record<string, unknown>;
  const safeNodes: Record<string, CompactMoveTreeNode> = Object.create(null);
  let kept = 0;

  for (const key of Object.keys(rawNodes)) {
    if (kept >= MAX_COMPACT_TREE_NODES) break;
    if (
      !key ||
      key.length > 64 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      continue;
    }
    const rawNode = rawNodes[key];
    if (!rawNode || typeof rawNode !== 'object') continue;
    const n = rawNode as Partial<CompactMoveTreeNode>;
    if (!isValidBoardCoord(n.from) || !isValidBoardCoord(n.to)) continue;

    const childrenIds = Array.isArray(n.childrenIds)
      ? n.childrenIds
          .filter(
            (cid): cid is string =>
              typeof cid === 'string' &&
              cid.length > 0 &&
              cid.length <= 64 &&
              cid !== '__proto__' &&
              cid !== 'constructor' &&
              cid !== 'prototype'
          )
          .slice(0, 64)
      : [];

    const motifs = Array.isArray(n.motifs)
      ? n.motifs
          .filter(
            (m): m is NonNullable<CompactMoveTreeNode['motifs']>[number] =>
              Boolean(
                m &&
                  typeof m === 'object' &&
                  typeof (m as { code?: unknown }).code === 'string' &&
                  typeof (m as { labelZh?: unknown }).labelZh === 'string' &&
                  typeof (m as { detailZh?: unknown }).detailZh === 'string' &&
                  typeof (m as { severity?: unknown }).severity === 'number' &&
                  Number.isFinite((m as { severity?: unknown }).severity)
              )
          )
          .slice(0, 8)
          .map((m) => ({
            code: m.code.slice(0, 32),
            labelZh: m.labelZh.slice(0, 32),
            detailZh: m.detailZh.slice(0, 120),
            severity: m.severity,
          }))
      : undefined;

    const parentId =
      typeof n.parentId === 'string' &&
      n.parentId.length > 0 &&
      n.parentId.length <= 64 &&
      n.parentId !== '__proto__' &&
      n.parentId !== 'constructor' &&
      n.parentId !== 'prototype'
        ? n.parentId
        : rootId;
    const ply =
      typeof n.ply === 'number' && Number.isInteger(n.ply) && n.ply >= 0 && n.ply <= 2000
        ? n.ply
        : 0;

    safeNodes[key] = {
      id: key,
      parentId,
      ply,
      from: { row: n.from.row, col: n.from.col },
      to: { row: n.to.row, col: n.to.col },
      childrenIds,
      ...(typeof n.notation === 'string' && n.notation.trim()
        ? { notation: n.notation.slice(0, 16) }
        : {}),
      ...(typeof n.evalScore === 'number' && Number.isFinite(n.evalScore)
        ? { evalScore: n.evalScore }
        : {}),
      ...(typeof n.mateIn === 'number' && Number.isFinite(n.mateIn) ? { mateIn: n.mateIn } : {}),
      ...(typeof n.quality === 'string' && VALID_MOVE_QUALITIES.has(n.quality as MoveQuality)
        ? { quality: n.quality as MoveQuality }
        : {}),
      ...(typeof n.nag === 'string' && VALID_MOVE_NAGS.has(n.nag as MoveNag)
        ? { nag: n.nag as MoveNag }
        : {}),
      ...(typeof n.bestAlternative === 'string'
        ? { bestAlternative: n.bestAlternative.slice(0, 24) }
        : {}),
      ...(isValidBoardCoord(n.bestFrom) ? { bestFrom: { row: n.bestFrom.row, col: n.bestFrom.col } } : {}),
      ...(isValidBoardCoord(n.bestTo) ? { bestTo: { row: n.bestTo.row, col: n.bestTo.col } } : {}),
      ...(typeof n.comment === 'string' ? { comment: n.comment.slice(0, 1000) } : {}),
      ...(motifs && motifs.length > 0 ? { motifs } : {}),
      ...(n.annotations ? { annotations: cloneAnnotations(n.annotations) } : {}),
    };
    kept += 1;
  }

  const rootChildrenIds = candidate.rootChildrenIds
    .filter(
      (id): id is string =>
        typeof id === 'string' &&
        Object.prototype.hasOwnProperty.call(safeNodes, id)
    )
    .slice(0, 64);

  return {
    rootId,
    rootChildrenIds,
    ...(typeof candidate.rootComment === 'string'
      ? { rootComment: candidate.rootComment.slice(0, 1000) }
      : {}),
    ...(candidate.rootAnnotations
      ? { rootAnnotations: cloneAnnotations(candidate.rootAnnotations) }
      : {}),
    nodes: safeNodes,
    ...(typeof candidate.activeNodeId === 'string' &&
    (candidate.activeNodeId === rootId ||
      Object.prototype.hasOwnProperty.call(safeNodes, candidate.activeNodeId))
      ? { activeNodeId: candidate.activeNodeId }
      : {}),
  };
}

/**
 * In-place O(1) variant of `appendOrSelectMoveInTree` for batch parsers (PGN / XQF).
 * Mutates `tree.nodes` and `tree.activeNodeId` directly to avoid O(N²) object cloning.
 */
export function appendOrSelectMoveInTreeMutable(
  tree: MoveTreeState,
  move: MoveRecord
): {
  nodeId: string;
  isExistingChild: boolean;
  isNewVariationBranch: boolean;
} {
  const parent = tree.nodes[tree.activeNodeId] || tree.nodes[tree.rootId];
  const nextPly = parent.ply + 1;

  for (const childId of parent.childrenIds) {
    const child = tree.nodes[childId];
    if (
      child &&
      child.move &&
      child.move.from.row === move.from.row &&
      child.move.from.col === move.from.col &&
      child.move.to.row === move.to.row &&
      child.move.to.col === move.to.col
    ) {
      tree.activeNodeId = child.id;
      return {
        nodeId: child.id,
        isExistingChild: true,
        isNewVariationBranch: parent.childrenIds[0] !== child.id,
      };
    }
  }

  const newNodeId = generateTreeNodeId(nextPly);
  const moveWithPly: MoveRecord = {
    ...move,
    ply: nextPly,
    annotations: cloneAnnotations(move.annotations),
  };
  const isNewVariationBranch = parent.childrenIds.length > 0;
  parent.childrenIds.push(newNodeId);
  tree.nodes[newNodeId] = {
    id: newNodeId,
    parentId: parent.id,
    ply: nextPly,
    move: moveWithPly,
    childrenIds: [],
    annotations: cloneAnnotations(move.annotations),
  };
  tree.activeNodeId = newNodeId;

  return {
    nodeId: newNodeId,
    isExistingChild: false,
    isNewVariationBranch,
  };
}

export function selectNodeInTree(tree: MoveTreeState, nodeId: string): MoveTreeState {
  if (!tree.nodes[nodeId]) return tree;
  if (tree.activeNodeId === nodeId) return tree;
  return {
    ...tree,
    activeNodeId: nodeId,
  };
}

/**
 * Returns the board state (pieces and side-to-move) at an arbitrary node in `tree`.
 */
export function getBoardStateAtNode(
  tree: MoveTreeState,
  nodeId: string,
  sessionStartPieces: Piece[],
  sessionStartTurn: Camp,
): { pieces: Piece[]; turn: Camp } {
  const node = tree.nodes[nodeId];
  if (!node?.move) {
    return {
      pieces: sessionStartPieces.map((pc) => ({ ...pc })),
      turn: sessionStartTurn,
    };
  }
  return {
    pieces: node.move.piecesSnapshot.map((pc) => ({ ...pc })),
    turn: node.move.piece.camp === 'red' ? 'black' : 'red',
  };
}

/**
 * Append (or promote) `move` directly under `anchorNodeId` as `childrenIds[0]` (the
 * live mainline continuation), demoting any existing children at `anchorNodeId` to
 * variations without data loss. When `options.preserveActive` is `true`, keeps
 * `tree.activeNodeId` intact so user exploration or history review is not interrupted.
 */
export function appendOrPromoteMainlineMoveAt(
  tree: MoveTreeState,
  anchorNodeId: string,
  move: MoveRecord,
  options?: { preserveActive?: boolean },
): { tree: MoveTreeState; nodeId: string } {
  const anchor = tree.nodes[anchorNodeId] || tree.nodes[tree.rootId];
  if (!anchor) {
    return { tree, nodeId: tree.rootId };
  }
  const preserveActive = Boolean(options?.preserveActive);

  for (const childId of anchor.childrenIds) {
    const child = tree.nodes[childId];
    if (
      child?.move &&
      child.move.from.row === move.from.row &&
      child.move.from.col === move.from.col &&
      child.move.to.row === move.to.row &&
      child.move.to.col === move.to.col
    ) {
      const others = anchor.childrenIds.filter((id) => id !== childId);
      const nextChild: MoveTreeNode = {
        ...child,
        ply: anchor.ply + 1,
        move: {
          ...child.move,
          ...move,
          ply: anchor.ply + 1,
          annotations: cloneAnnotations(
            child.annotations ?? child.move.annotations ?? move.annotations,
          ),
        },
      };
      return {
        tree: {
          ...tree,
          nodes: {
            ...tree.nodes,
            [anchor.id]: {
              ...anchor,
              childrenIds: [childId, ...others],
            },
            [childId]: nextChild,
          },
          activeNodeId: preserveActive ? tree.activeNodeId : childId,
        },
        nodeId: childId,
      };
    }
  }

  const nextPly = anchor.ply + 1;
  const newNodeId = generateTreeNodeId(nextPly);
  const moveWithPly: MoveRecord = {
    ...move,
    ply: nextPly,
    annotations: cloneAnnotations(move.annotations),
  };
  const newNode: MoveTreeNode = {
    id: newNodeId,
    parentId: anchor.id,
    ply: nextPly,
    move: moveWithPly,
    childrenIds: [],
    annotations: cloneAnnotations(move.annotations),
  };

  return {
    tree: {
      ...tree,
      nodes: {
        ...tree.nodes,
        [anchor.id]: {
          ...anchor,
          childrenIds: [newNodeId, ...anchor.childrenIds],
        },
        [newNodeId]: newNode,
      },
      activeNodeId: preserveActive ? tree.activeNodeId : newNodeId,
    },
    nodeId: newNodeId,
  };
}

/**
 * Append (or select) a move on the primary mainline tip, promoting it to childrenIds[0].
 * Used by Link sync so external moves always land on the live mainline, not a variation.
 * When `preserveActive` is true and the user is on a variation, keep `activeNodeId`
 * so exploration is not yanked back to the mainline tip.
 */
export function appendOrPromoteMainlineMove(
  tree: MoveTreeState,
  move: MoveRecord,
  opts?: { preserveActive?: boolean },
): MoveTreeState {
  const mainNodes = getMainlineNodes(tree);
  const tipId = mainNodes.length > 0 ? mainNodes[mainNodes.length - 1]!.id : tree.rootId;
  const preserveActive =
    Boolean(opts?.preserveActive) && getActiveBranchTimeline(tree).isVariationActive;
  return appendOrPromoteMainlineMoveAt(tree, tipId, move, { preserveActive }).tree;
}

/**
 * Steps to a specific ply along the active branch timeline (or forces primary mainline if forceMainline = true).
 */
export function selectPlyInTree(
  tree: MoveTreeState,
  targetPly: number,
  forceMainline = false
): MoveTreeState {
  if (targetPly <= 0) {
    return selectNodeInTree(tree, tree.rootId);
  }
  const nodes = forceMainline
    ? getMainlineNodes(tree)
    : getActiveBranchTimeline(tree).timelineNodes;

  if (nodes.length === 0) {
    return selectNodeInTree(tree, tree.rootId);
  }
  const clampedIdx = Math.min(Math.max(0, targetPly - 1), nodes.length - 1);
  const targetNode = nodes[clampedIdx];
  return targetNode ? selectNodeInTree(tree, targetNode.id) : tree;
}

/**
 * Cycles among sibling variations at the current fork (Up/Down arrow keys or quick switch bar).
 */
export function cycleSiblingVariation(
  tree: MoveTreeState,
  direction: 'prev' | 'next'
): MoveTreeState {
  const ctx = getActiveSiblingContext(tree);
  if (!ctx || ctx.options.length <= 1) return tree;

  if (ctx.mode === 'self') {
    const currIdx = ctx.options.findIndex((o) => o.nodeId === tree.activeNodeId);
    const baseIdx = currIdx >= 0 ? currIdx : 0;
    const nextIdx =
      direction === 'next'
        ? (baseIdx + 1) % ctx.options.length
        : (baseIdx - 1 + ctx.options.length) % ctx.options.length;
    return selectNodeInTree(tree, ctx.options[nextIdx].nodeId);
  } else {
    const targetIdx = direction === 'next' ? 1 : ctx.options.length - 1;
    return selectNodeInTree(tree, ctx.options[targetIdx].nodeId);
  }
}

/**
 * Promotes a variation branch:
 * - If `toGlobalMainline` is true, promotes every ancestor fork along the path to `nodeId` to index 0 (making it the primary mainline).
 * - Otherwise, promotes only the immediate fork containing `nodeId` to index 0 of its parent.
 */
export function promoteVariationNode(
  tree: MoveTreeState,
  nodeId: string,
  toGlobalMainline = true
): MoveTreeState {
  const path = getNodeAncestorsPath(tree, nodeId);
  if (path.length === 0) return tree;

  const nextNodes = { ...tree.nodes };
  let changed = false;

  if (toGlobalMainline) {
    for (const node of path) {
      if (!node.parentId) continue;
      const parent = nextNodes[node.parentId];
      if (!parent) continue;
      const idx = parent.childrenIds.indexOf(node.id);
      if (idx > 0) {
        const reordered = [
          node.id,
          ...parent.childrenIds.filter((id) => id !== node.id),
        ];
        nextNodes[parent.id] = {
          ...parent,
          childrenIds: reordered,
        };
        changed = true;
      }
    }
  } else {
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      if (!node.parentId) continue;
      const parent = nextNodes[node.parentId];
      if (!parent) continue;
      const idx = parent.childrenIds.indexOf(node.id);
      if (idx > 0) {
        const reordered = [
          node.id,
          ...parent.childrenIds.filter((id) => id !== node.id),
        ];
        nextNodes[parent.id] = {
          ...parent,
          childrenIds: reordered,
        };
        changed = true;
        break;
      }
    }
  }

  if (!changed) return tree;
  return {
    ...tree,
    nodes: nextNodes,
  };
}

/**
 * Moves a sibling variation up (-1) or down (+1) in its parent's childrenIds list.
 */
export function reorderSiblingVariation(
  tree: MoveTreeState,
  nodeId: string,
  delta: -1 | 1
): MoveTreeState {
  const node = tree.nodes[nodeId];
  if (!node || !node.parentId) return tree;
  const parent = tree.nodes[node.parentId];
  if (!parent || parent.childrenIds.length <= 1) return tree;

  const idx = parent.childrenIds.indexOf(nodeId);
  if (idx < 0) return tree;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= parent.childrenIds.length) return tree;

  const nextChildren = [...parent.childrenIds];
  const [removed] = nextChildren.splice(idx, 1);
  nextChildren.splice(targetIdx, 0, removed);

  return {
    ...tree,
    nodes: {
      ...tree.nodes,
      [parent.id]: {
        ...parent,
        childrenIds: nextChildren,
      },
    },
  };
}

/**
 * Deletes a subtree rooted at `nodeId`. If `activeNodeId` was inside the deleted subtree,
 * moves `activeNodeId` to the parent's primary child (or parent itself).
 */
export function deleteVariationSubtree(
  tree: MoveTreeState,
  nodeId: string
): MoveTreeState {
  if (nodeId === tree.rootId || !tree.nodes[nodeId]) return tree;
  const target = tree.nodes[nodeId];
  const parentId = target.parentId;
  if (!parentId || !tree.nodes[parentId]) return tree;

  const toDelete = new Set<string>();
  const stack = [nodeId];
  while (stack.length > 0) {
    const currId = stack.pop()!;
    if (toDelete.has(currId)) continue;
    toDelete.add(currId);
    const currNode = tree.nodes[currId];
    if (currNode) {
      for (const cid of currNode.childrenIds) {
        stack.push(cid);
      }
    }
  }

  const nextNodes: Record<string, MoveTreeNode> = {};
  for (const [id, n] of Object.entries(tree.nodes)) {
    if (!toDelete.has(id)) {
      nextNodes[id] = n;
    }
  }

  const parent = nextNodes[parentId];
  const remainingChildren = parent.childrenIds.filter((id) => !toDelete.has(id));
  nextNodes[parentId] = {
    ...parent,
    childrenIds: remainingChildren,
  };

  let nextActiveId = tree.activeNodeId;
  if (toDelete.has(nextActiveId)) {
    nextActiveId = remainingChildren.length > 0 ? remainingChildren[0] : parentId;
  }

  return {
    ...tree,
    nodes: nextNodes,
    activeNodeId: nextNodes[nextActiveId] ? nextActiveId : tree.rootId,
  };
}

/**
 * Deletes all descendant moves after `nodeId`, keeping `nodeId` itself.
 * If `activeNodeId` was inside the truncated descendants, moves `activeNodeId` to `nodeId`.
 */
export function truncateAfterNode(
  tree: MoveTreeState,
  nodeId: string
): MoveTreeState {
  const anchor = tree.nodes[nodeId];
  if (!anchor || anchor.childrenIds.length === 0) return tree;

  const toDelete = new Set<string>();
  const stack = [...anchor.childrenIds];
  while (stack.length > 0) {
    const currId = stack.pop()!;
    if (toDelete.has(currId)) continue;
    toDelete.add(currId);
    const currNode = tree.nodes[currId];
    if (currNode) {
      for (const cid of currNode.childrenIds) {
        stack.push(cid);
      }
    }
  }

  const nextNodes: Record<string, MoveTreeNode> = {};
  for (const [id, n] of Object.entries(tree.nodes)) {
    if (!toDelete.has(id)) {
      nextNodes[id] = n;
    }
  }
  nextNodes[nodeId] = {
    ...anchor,
    childrenIds: [],
  };

  return {
    ...tree,
    nodes: nextNodes,
    activeNodeId: toDelete.has(tree.activeNodeId) ? nodeId : tree.activeNodeId,
  };
}

/**
 * Updates NAG, comment, quality, evalScore, mateIn, motifs, or board tactical annotations on a specific node (including root comment & annotations).
 */
export function updateNodeMetadataInTree(
  tree: MoveTreeState,
  nodeId: string,
  patch: {
    nag?: MoveNag | null;
    comment?: string | null;
    annotations?: BoardAnnotationSnapshot | null;
    evalScore?: number;
    mateIn?: number | null;
    quality?: MoveQuality;
    bestAlternative?: string;
    bestFrom?: Position;
    bestTo?: Position;
    motifs?: MoveRecord['motifs'];
  }
): MoveTreeState {
  const node = tree.nodes[nodeId];
  if (!node) return tree;

  const updatedAnnotations =
    patch.annotations !== undefined
      ? cloneAnnotations(patch.annotations ?? undefined)
      : node.annotations;

  if (node.id === tree.rootId || !node.move) {
    const nextRootComment =
      patch.comment !== undefined
        ? patch.comment?.trim() || undefined
        : node.comment;
    if (
      areAnnotationsEqual(node.annotations, updatedAnnotations) &&
      nextRootComment === node.comment
    ) {
      return tree;
    }
    return {
      ...tree,
      nodes: {
        ...tree.nodes,
        [node.id]: {
          ...node,
          comment: nextRootComment,
          annotations: updatedAnnotations,
        },
      },
    };
  }

  const nextMove: MoveRecord = { ...node.move };
  if (patch.nag !== undefined) {
    if (patch.nag) {
      nextMove.nag = patch.nag;
    } else {
      delete nextMove.nag;
    }
  }
  if (patch.comment !== undefined) {
    const trimmed = patch.comment?.trim();
    if (trimmed) {
      nextMove.comment = trimmed;
    } else {
      delete nextMove.comment;
    }
  }
  if (patch.evalScore !== undefined) {
    nextMove.evalScore = patch.evalScore;
  }
  if (patch.mateIn !== undefined) {
    if (typeof patch.mateIn === 'number' && Number.isFinite(patch.mateIn)) {
      nextMove.mateIn = patch.mateIn;
    } else {
      delete nextMove.mateIn;
    }
  }
  if (patch.quality !== undefined) {
    nextMove.quality = patch.quality;
  }
  if (patch.bestAlternative !== undefined) {
    nextMove.bestAlternative = patch.bestAlternative;
  }
  if (patch.bestFrom !== undefined) {
    nextMove.bestFrom = patch.bestFrom;
  }
  if (patch.bestTo !== undefined) {
    nextMove.bestTo = patch.bestTo;
  }
  if (patch.motifs !== undefined) {
    nextMove.motifs = patch.motifs;
  }
  if (patch.annotations !== undefined) {
    if (updatedAnnotations) {
      nextMove.annotations = updatedAnnotations;
    } else {
      delete nextMove.annotations;
    }
  }

  return {
    ...tree,
    nodes: {
      ...tree.nodes,
      [node.id]: {
        ...node,
        move: nextMove,
        annotations: updatedAnnotations,
      },
    },
  };
}

/**
 * Counts how many total variation branches exist across the entire tree (excluding primary mainline).
 */
export function countTreeVariations(tree: MoveTreeState): number {
  let count = 0;
  for (const node of Object.values(tree.nodes)) {
    if (node.childrenIds.length > 1) {
      count += node.childrenIds.length - 1;
    }
  }
  return count;
}

/**
 * Serializes a runtime MoveTreeState into a compact, JSON-safe CompactMoveTree (without heavy piecesSnapshot arrays).
 */
export function serializeMoveTreeToCompact(tree: MoveTreeState): CompactMoveTree {
  const compactNodes: Record<string, CompactMoveTreeNode> = {};

  for (const [id, node] of Object.entries(tree.nodes)) {
    if (id === tree.rootId || !node.move) continue;
    const item: CompactMoveTreeNode = {
      id: node.id,
      parentId: node.parentId || tree.rootId,
      ply: node.ply,
      from: { row: node.move.from.row, col: node.move.from.col },
      to: { row: node.move.to.row, col: node.move.to.col },
      notation: node.move.notation,
      childrenIds: [...node.childrenIds],
    };
    if (typeof node.move.evalScore === 'number') item.evalScore = node.move.evalScore;
    if (typeof node.move.mateIn === 'number' && Number.isFinite(node.move.mateIn)) {
      item.mateIn = node.move.mateIn;
    }
    if (node.move.quality) item.quality = node.move.quality;
    if (node.move.nag) item.nag = node.move.nag;
    if (node.move.bestAlternative) item.bestAlternative = node.move.bestAlternative;
    if (node.move.bestFrom) item.bestFrom = { ...node.move.bestFrom };
    if (node.move.bestTo) item.bestTo = { ...node.move.bestTo };
    if (node.move.comment?.trim()) item.comment = node.move.comment.trim();
    if (Array.isArray(node.move.motifs) && node.move.motifs.length > 0) {
      item.motifs = node.move.motifs.map((m) => ({ ...m }));
    }
    const ann = cloneAnnotations(node.annotations ?? node.move.annotations);
    if (ann) item.annotations = ann;
    compactNodes[id] = item;
  }

  const rootNode = tree.nodes[tree.rootId];
  const rootChildrenIds = rootNode ? [...rootNode.childrenIds] : [];
  const rootComment = rootNode?.comment?.trim() || undefined;
  const rootAnnotations = cloneAnnotations(rootNode?.annotations);

  return {
    rootId: tree.rootId,
    rootChildrenIds,
    ...(rootComment ? { rootComment } : {}),
    ...(rootAnnotations ? { rootAnnotations } : {}),
    nodes: compactNodes,
    activeNodeId: tree.activeNodeId,
  };
}

/**
 * Hydrates a full MoveTreeState (recomputing piecesSnapshot, notation, evalScore) from a CompactMoveTree.
 */
export function hydrateMoveTreeFromCompact(
  compact: CompactMoveTree,
  basePieces: Piece[] = createInitialPieces(),
  baseTurn: Camp = 'red',
  fallbackMoves?: MoveRecord[],
  targetPly?: number,
  fallbackRootAnnotations?: BoardAnnotationSnapshot,
  targetNodeId?: string
): MoveTreeState {
  const rootId = compact.rootId || MOVE_TREE_ROOT_ID;
  const rootNode: MoveTreeNode = {
    id: rootId,
    parentId: null,
    ply: 0,
    move: null,
    childrenIds: [],
    ...(compact.rootComment?.trim() ? { comment: compact.rootComment.trim() } : {}),
    annotations: cloneAnnotations(compact.rootAnnotations ?? fallbackRootAnnotations),
  };

  const nodes: Record<string, MoveTreeNode> = {
    [rootId]: rootNode,
  };

  interface QueueItem {
    nodeId: string;
    parentId: string;
    piecesBefore: Piece[];
    turnBefore: Camp;
    ply: number;
  }

  const queue: QueueItem[] = (compact.rootChildrenIds || []).map((cid) => ({
    nodeId: cid,
    parentId: rootId,
    piecesBefore: basePieces.map((p) => ({ ...p })),
    turnBefore: baseTurn,
    ply: 1,
  }));

  const visited = new Set<string>([rootId]);
  const rawNodes = compact.nodes;
  let queueHead = 0;

  while (queueHead < queue.length && visited.size <= MAX_COMPACT_TREE_NODES) {
    const { nodeId, parentId, piecesBefore, turnBefore, ply } = queue[queueHead++]!;
    if (visited.has(nodeId)) continue;
    if (!rawNodes || !Object.prototype.hasOwnProperty.call(rawNodes, nodeId)) continue;
    const cNode = rawNodes[nodeId];
    if (!cNode || !isValidBoardCoord(cNode.from) || !isValidBoardCoord(cNode.to)) continue;

    const moving = getPieceAt(piecesBefore, cNode.from.row, cNode.from.col);
    if (!moving) continue;

    const captured = getPieceAt(piecesBefore, cNode.to.row, cNode.to.col);
    const notation =
      (typeof cNode.notation === 'string' && cNode.notation.trim()
        ? cNode.notation.slice(0, 16)
        : '') || formatChineseMoveNotation(moving, cNode.from, cNode.to, piecesBefore);
    const nextPieces = piecesBefore
      .filter((p) => !(p.row === cNode.to.row && p.col === cNode.to.col))
      .map((p) =>
        p.id === moving.id ? { ...p, row: cNode.to.row, col: cNode.to.col } : p
      );

    const evalScore =
      typeof cNode.evalScore === 'number' && Number.isFinite(cNode.evalScore)
        ? cNode.evalScore
        : undefined;
    const mateIn =
      typeof cNode.mateIn === 'number' && Number.isFinite(cNode.mateIn)
        ? cNode.mateIn
        : undefined;
    const quality: MoveQuality | undefined =
      typeof cNode.quality === 'string' && VALID_MOVE_QUALITIES.has(cNode.quality as MoveQuality)
        ? (cNode.quality as MoveQuality)
        : undefined;
    const nag: MoveNag | undefined =
      typeof cNode.nag === 'string' && VALID_MOVE_NAGS.has(cNode.nag as MoveNag)
        ? (cNode.nag as MoveNag)
        : undefined;
    const ann = cloneAnnotations(cNode.annotations);

    const moveRecord: MoveRecord = {
      ply,
      piece: { ...moving },
      from: { row: cNode.from.row, col: cNode.from.col },
      to: { row: cNode.to.row, col: cNode.to.col },
      captured: captured ? { ...captured } : undefined,
      notation,
      ...(evalScore !== undefined ? { evalScore } : {}),
      ...(mateIn !== undefined ? { mateIn } : {}),
      ...(quality ? { quality } : {}),
      ...(nag ? { nag } : {}),
      ...(typeof cNode.bestAlternative === 'string' && cNode.bestAlternative
        ? { bestAlternative: cNode.bestAlternative.slice(0, 24) }
        : {}),
      ...(isValidBoardCoord(cNode.bestFrom)
        ? { bestFrom: { row: cNode.bestFrom.row, col: cNode.bestFrom.col } }
        : {}),
      ...(isValidBoardCoord(cNode.bestTo)
        ? { bestTo: { row: cNode.bestTo.row, col: cNode.bestTo.col } }
        : {}),
      ...(typeof cNode.comment === 'string' && cNode.comment
        ? { comment: cNode.comment.slice(0, 1000) }
        : {}),
      ...(Array.isArray(cNode.motifs) && cNode.motifs.length > 0
        ? {
            motifs: cNode.motifs
              .filter(
                (m) =>
                  Boolean(
                    m &&
                      typeof m === 'object' &&
                      typeof m.code === 'string' &&
                      typeof m.labelZh === 'string' &&
                      typeof m.detailZh === 'string' &&
                      typeof m.severity === 'number' &&
                      Number.isFinite(m.severity)
                  )
              )
              .slice(0, 8)
              .map((m) => ({
                code: m.code.slice(0, 32),
                labelZh: m.labelZh.slice(0, 32),
                detailZh: m.detailZh.slice(0, 120),
                severity: m.severity,
              })),
          }
        : {}),
      ...(ann ? { annotations: ann } : {}),
      piecesSnapshot: nextPieces.map((p) => ({ ...p })),
    };

    visited.add(nodeId);
    nodes[nodeId] = {
      id: nodeId,
      parentId,
      ply,
      move: moveRecord,
      childrenIds: [],
      annotations: ann,
    };

    if (nodes[parentId]) {
      nodes[parentId].childrenIds.push(nodeId);
    }

    const nextTurn: Camp = (moving.camp || turnBefore) === 'red' ? 'black' : 'red';
    for (const childId of Array.isArray(cNode.childrenIds) ? cNode.childrenIds : []) {
      if (typeof childId === 'string' && !visited.has(childId)) {
        queue.push({
          nodeId: childId,
          parentId: nodeId,
          piecesBefore: nextPieces,
          turnBefore: nextTurn,
          ply: ply + 1,
        });
      }
    }
  }

  if (Object.keys(nodes).length <= 1 && fallbackMoves && fallbackMoves.length > 0) {
    return buildMoveTreeFromLinearMoves(
      fallbackMoves,
      compact.rootAnnotations ?? fallbackRootAnnotations,
      targetPly
    );
  }

  const mainlineNodes = getMainlineNodes({ rootId, nodes, activeNodeId: rootId });
  const targetMainNode =
    typeof targetPly === 'number'
      ? targetPly <= 0
        ? rootNode
        : mainlineNodes[Math.min(targetPly - 1, mainlineNodes.length - 1)]
      : undefined;
  const fallbackActiveId =
    targetMainNode?.id ||
    (mainlineNodes.length > 0 ? mainlineNodes[mainlineNodes.length - 1].id : rootId);
  const activeNodeId =
    (targetNodeId && nodes[targetNodeId] ? targetNodeId : undefined) ||
    (compact.activeNodeId && nodes[compact.activeNodeId]
      ? compact.activeNodeId
      : fallbackActiveId);

  return {
    rootId,
    nodes,
    activeNodeId,
  };
}

// ============================================================================
// PGN Board Tactical Annotation Embedded Tags ([%cal ...] and [%csl ...])
// ============================================================================
const COLOR_TO_CODE: Record<BoardAnnotationColor, string> = {
  crimson: 'R',
  jade: 'G',
  azure: 'B',
  gold: 'Y',
};
const CODE_TO_COLOR: Record<string, BoardAnnotationColor> = {
  R: 'crimson',
  G: 'jade',
  B: 'azure',
  Y: 'gold',
};

function encodeCoord(pos: Position): string {
  const file = String.fromCharCode(97 + pos.col); // a..i
  const rank = String(9 - pos.row); // 9..0
  return `${file}${rank}`;
}

function decodeCoord(str: string): Position | null {
  if (str.length < 2) return null;
  const col = str.charCodeAt(0) - 97;
  const rank = Number.parseInt(str.slice(1), 10);
  if (Number.isNaN(col) || Number.isNaN(rank)) return null;
  const row = 9 - rank;
  if (col < 0 || col > 8 || row < 0 || row > 9) return null;
  return { row, col };
}

export function serializeCommentAndAnnotationsForPgn(
  comment?: string,
  annotations?: BoardAnnotationSnapshot,
  evalTag?: string
): string {
  const parts: string[] = [];
  if (evalTag) {
    parts.push(evalTag);
  }
  const cleanComment = comment
    ? comment.replace(/[{}]/g, (ch) => (ch === '{' ? '(' : ')')).trim()
    : '';
  if (cleanComment) {
    if (evalTag) {
      parts.push(`| ${cleanComment}`);
    } else {
      parts.push(cleanComment);
    }
  }

  if (annotations) {
    if (annotations.arrows && annotations.arrows.length > 0) {
      const calItems = annotations.arrows.map(
        (a) => `${COLOR_TO_CODE[a.color] || 'Y'}${encodeCoord(a.from)}${encodeCoord(a.to)}`
      );
      parts.push(`[%cal ${calItems.join(',')}]`);
    }
    if (annotations.circles && annotations.circles.length > 0) {
      const cslItems = annotations.circles.map(
        (c) => `${COLOR_TO_CODE[c.color] || 'Y'}${encodeCoord(c.pos)}`
      );
      parts.push(`[%csl ${cslItems.join(',')}]`);
    }
  }

  return parts.join(' ');
}

export function extractCommentAndAnnotationsFromPgn(rawComment: string): {
  comment?: string;
  quality?: MoveQuality;
  evalScore?: number;
  mateIn?: number;
  annotations?: BoardAnnotationSnapshot;
} {
  let text = rawComment;
  const arrows: BoardAnnotationSnapshot['arrows'] = [];
  const circles: BoardAnnotationSnapshot['circles'] = [];
  let evalScore: number | undefined;
  let mateIn: number | undefined;

  const parseEvalToken = (rawVal: string) => {
    const val = rawVal.trim();
    if (val.startsWith('#')) {
      const n = Number(val.slice(1));
      if (Number.isFinite(n)) {
        const steps = Math.max(1, Math.round(Math.abs(n)));
        const isBlackMate = val.startsWith('#-');
        mateIn = isBlackMate ? -steps : steps;
        evalScore = isBlackMate ? -99 : 99;
      }
      return;
    }
    const parsed = Number.parseFloat(val);
    if (Number.isFinite(parsed)) {
      evalScore = Number(parsed.toFixed(2));
    }
  };

  text = text.replace(/\[%eval\s+([#+\-\d.]+)\]/gi, (_, val: string) => {
    parseEvalToken(val);
    return '';
  });

  text = text.replace(/(?:^|\s)%eval\s+([#+\-\d.]+)/gi, (_, val: string) => {
    parseEvalToken(val);
    return '';
  });

  text = text.replace(/\[%cal\s+([^\]]+)\]/gi, (_, listStr: string) => {
    const items = listStr.split(',').map((s) => s.trim());
    items.forEach((item, idx) => {
      if (item.length >= 5) {
        const colorCode = item[0].toUpperCase();
        const from = decodeCoord(item.slice(1, 3));
        const to = decodeCoord(item.slice(3, 5));
        const color = CODE_TO_COLOR[colorCode] || 'gold';
        if (from && to) {
          arrows.push({
            id: `pgn-arr-${idx}-${from.row}${from.col}-${to.row}${to.col}`,
            from,
            to,
            color,
          });
        }
      }
    });
    return '';
  });

  text = text.replace(/\[%csl\s+([^\]]+)\]/gi, (_, listStr: string) => {
    const items = listStr.split(',').map((s) => s.trim());
    items.forEach((item, idx) => {
      if (item.length >= 3) {
        const colorCode = item[0].toUpperCase();
        const pos = decodeCoord(item.slice(1, 3));
        const color = CODE_TO_COLOR[colorCode] || 'gold';
        if (pos) {
          circles.push({
            id: `pgn-cir-${idx}-${pos.row}${pos.col}`,
            pos,
            color,
          });
        }
      }
    });
    return '';
  });

  let quality: MoveQuality | undefined;
  const trimmed = text.trim();
  const exportedMatch = trimmed.match(
    /^评:(妙|优|良|缓|败)\s+([#+\-\d.]+|红杀\d+|黑杀\d+)(?:\s*\|\s*([\s\S]*))?$/
  );
  if (exportedMatch) {
    quality = exportedMatch[1] as MoveQuality;
    const scoreTok = exportedMatch[2];
    if (scoreTok.startsWith('红杀')) {
      const steps = Math.max(1, Number.parseInt(scoreTok.slice(2), 10) || 1);
      mateIn = steps;
      evalScore = 99;
    } else if (scoreTok.startsWith('黑杀')) {
      const steps = Math.max(1, Number.parseInt(scoreTok.slice(2), 10) || 1);
      mateIn = -steps;
      evalScore = -99;
    } else {
      parseEvalToken(scoreTok);
    }
    text = exportedMatch[3]?.trim() || '';
  } else {
    text = trimmed;
  }

  const annotations =
    arrows.length > 0 || circles.length > 0 ? { arrows, circles } : undefined;
  return {
    comment: text || undefined,
    quality,
    evalScore,
    mateIn,
    annotations,
  };
}

const PGN_DOLLAR_NAG: Record<string, MoveNag> = {
  $1: '!',
  $2: '?',
  $3: '!!',
  $4: '??',
  $5: '!?',
  $6: '?!',
};

/**
 * Formats a MoveTreeState into standard PGN with recursive `( ... )` parenthetical variations.
 */
export function formatMoveTreeToPgn(
  meta: {
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: string;
    opening: string;
  },
  tree: MoveTreeState,
  baseFen: string,
  includeAnnotations = false,
  includeVariations = true
): string {
  const headers = [
    `[Game "Chinese Chess"]`,
    `[Event "${meta.event}"]`,
    `[Date "${meta.date}"]`,
    `[Red "${meta.redPlayer}"]`,
    `[Black "${meta.blackPlayer}"]`,
    `[Result "${meta.result}"]`,
    `[Opening "${meta.opening}"]`,
    `[FEN "${baseFen}"]`,
  ];

  const serializeSingleMoveToken = (
    node: MoveTreeNode,
    forceMoveNumber: boolean
  ): string => {
    const m = node.move!;
    const roundNo = Math.floor((node.ply - 1) / 2) + 1;
    let prefix = '';
    if (m.piece.camp === 'red') {
      prefix = `${roundNo}. `;
    } else if (forceMoveNumber) {
      prefix = `${roundNo}... `;
    }

    const nagStr = m.nag || '';
    const ann = node.annotations ?? m.annotations;

    let evalTag: string | undefined;
    if (
      includeAnnotations &&
      (m.quality ||
        typeof m.mateIn === 'number' ||
        (typeof m.evalScore === 'number' && Number.isFinite(m.evalScore)))
    ) {
      const scoreStr =
        typeof m.mateIn === 'number' && Number.isFinite(m.mateIn)
          ? m.mateIn > 0
            ? `红杀${Math.max(1, Math.abs(m.mateIn))}`
            : `黑杀${Math.max(1, Math.abs(m.mateIn))}`
          : typeof m.evalScore === 'number' && Number.isFinite(m.evalScore)
            ? `${m.evalScore >= 0 ? '+' : ''}${m.evalScore.toFixed(2)}`
            : '';
      evalTag = [m.quality ? `评:${m.quality}` : '', scoreStr]
        .filter(Boolean)
        .join(' ') || undefined;
    }

    const noteBody = serializeCommentAndAnnotationsForPgn(
      m.comment,
      ann,
      evalTag
    );

    return `${prefix}${m.notation}${nagStr}${noteBody ? ` {${noteBody}}` : ''}`;
  };

  const serializeSubtreeOfParent = (
    parentNode: MoveTreeNode,
    forceNextMoveNumber: boolean
  ): string => {
    const tokens: string[] = [];
    let currParent = parentNode;
    let forceNum = forceNextMoveNumber;
    const visited = new Set<string>();

    while (currParent && currParent.childrenIds.length > 0) {
      const mainId = currParent.childrenIds[0];
      if (visited.has(mainId)) break;
      visited.add(mainId);

      const mainNode = tree.nodes[mainId];
      if (!mainNode || !mainNode.move) break;

      tokens.push(serializeSingleMoveToken(mainNode, forceNum));
      forceNum = false;

      const altIds = includeVariations ? currParent.childrenIds.slice(1) : [];
      if (altIds.length > 0) {
        for (const altId of altIds) {
          const altNode = tree.nodes[altId];
          if (!altNode || !altNode.move) continue;
          const altParts: string[] = [serializeSingleMoveToken(altNode, true)];
          const altCont = serializeSubtreeOfParent(altNode, false);
          if (altCont) {
            altParts.push(altCont);
          }
          tokens.push(`(${altParts.join(' ')})`);
        }
        // Force move number after variation parentheses so black or red continuation is unambiguous
        forceNum = true;
      }

      currParent = mainNode;
    }

    return tokens.join(' ');
  };

  const rootNode = tree.nodes[tree.rootId];
  const bodyParts: string[] = [];
  if (rootNode && (rootNode.comment?.trim() || hasNonEmptyAnnotations(rootNode.annotations))) {
    const rootNote = serializeCommentAndAnnotationsForPgn(
      rootNode.comment,
      rootNode.annotations
    );
    if (rootNote) {
      bodyParts.push(`{${rootNote}}`);
    }
  }

  const movesBody = rootNode ? serializeSubtreeOfParent(rootNode, true) : '';
  if (movesBody) {
    bodyParts.push(movesBody);
  }

  return bodyParts.length > 0
    ? `${headers.join('\n')}\n\n${bodyParts.join(' ')}`
    : headers.join('\n');
}

/**
 * Parses PGN text (with arbitrary nested `( ... )` variations, `{...}` comments, `$1..$6` NAGs, and `[%cal]`/`[%csl]` board annotations)
 * into a full MoveTreeState + mainline moves + metadata.
 */
export function parsePgnTextToMoveTreeSession(
  pgnText: string,
  fallbackFen?: string
): {
  basePieces: Piece[];
  baseTurn: Camp;
  moves: MoveRecord[];
  moveTree: CompactMoveTree;
  finalPieces: Piece[];
  finalTurn: Camp;
  metadata: Partial<{
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: '红胜' | '黑胜' | '和棋' | '进行中';
    opening: string;
  }>;
  hasExplicitFen: boolean;
} | null {
  const trimmed = pgnText.trim();
  if (!trimmed || trimmed.length > MAX_PGN_TEXT_CHARS) return null;

  const headerMap: Record<string, string> = {};
  const headerRegex = /\[([A-Za-z0-9_]+)\s+"([^"]*)"\]/g;
  let match: RegExpExecArray | null;
  while ((match = headerRegex.exec(trimmed)) !== null) {
    headerMap[match[1].toLowerCase()] = match[2].trim();
  }

  const rawFen = headerMap.fen || fallbackFen || INITIAL_FEN;
  const parsedBase = parseFenToPieces(rawFen);
  if (!parsedBase) return null;

  const body = trimmed.replace(/\[[^\]]*\]/g, ' ');

  type PgnToken =
    | { type: 'lparen' }
    | { type: 'rparen' }
    | { type: 'comment'; text: string }
    | { type: 'nag'; nag: MoveNag }
    | { type: 'word'; text: string };

  const tokens: PgnToken[] = [];
  let i = 0;
  const len = body.length;

  while (i < len) {
    const ch = body[i];
    if (/[\s,，;；]/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '{') {
      const endIdx = body.indexOf('}', i + 1);
      if (endIdx === -1) {
        tokens.push({ type: 'comment', text: body.slice(i + 1).trim() });
        break;
      }
      tokens.push({ type: 'comment', text: body.slice(i + 1, endIdx).trim() });
      i = endIdx + 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    let j = i;
    while (
      j < len &&
      !/[\s,，;；{}()]/.test(body[j])
    ) {
      j++;
    }
    const word = body.slice(i, j);
    i = j;

    if (PGN_DOLLAR_NAG[word]) {
      tokens.push({ type: 'nag', nag: PGN_DOLLAR_NAG[word] });
    } else if (
      word === '!!' ||
      word === '!' ||
      word === '!?' ||
      word === '?!' ||
      word === '?' ||
      word === '??'
    ) {
      tokens.push({ type: 'nag', nag: word as MoveNag });
    } else {
      tokens.push({ type: 'word', text: word });
    }
  }

  const tree = createEmptyMoveTree();

  interface BranchCursor {
    nodeId: string;
    lastMoveParentId: string | null;
    piecesBeforeLastMove: Piece[] | null;
    turnBeforeLastMove: Camp | null;
    plyBeforeLastMove: number;
    currentPieces: Piece[];
    currentTurn: Camp;
    currentPly: number;
    broken: boolean;
  }

  let cursor: BranchCursor = {
    nodeId: tree.rootId,
    lastMoveParentId: null,
    piecesBeforeLastMove: null,
    turnBeforeLastMove: null,
    plyBeforeLastMove: 0,
    currentPieces: parsedBase.pieces.map((p) => ({ ...p })),
    currentTurn: parsedBase.turn,
    currentPly: 0,
    broken: false,
  };

  const stack: BranchCursor[] = [];
  let createdNodeCount = 0;
  let skippedDepth = 0;

  for (const tok of tokens) {
    if (tok.type === 'lparen') {
      if (skippedDepth > 0 || stack.length >= MAX_PGN_VARIATION_DEPTH) {
        skippedDepth += 1;
        continue;
      }
      stack.push({
        ...cursor,
        currentPieces: cursor.currentPieces.map((p) => ({ ...p })),
        piecesBeforeLastMove: cursor.piecesBeforeLastMove
          ? cursor.piecesBeforeLastMove.map((p) => ({ ...p }))
          : null,
      });

      if (
        !cursor.broken &&
        cursor.lastMoveParentId &&
        cursor.piecesBeforeLastMove &&
        cursor.turnBeforeLastMove
      ) {
        cursor = {
          nodeId: cursor.lastMoveParentId,
          lastMoveParentId: null,
          piecesBeforeLastMove: null,
          turnBeforeLastMove: null,
          plyBeforeLastMove: cursor.plyBeforeLastMove,
          currentPieces: cursor.piecesBeforeLastMove.map((p) => ({ ...p })),
          currentTurn: cursor.turnBeforeLastMove,
          currentPly: cursor.plyBeforeLastMove,
          broken: false,
        };
      } else {
        cursor = { ...cursor, broken: true };
      }
      continue;
    }

    if (tok.type === 'rparen') {
      if (skippedDepth > 0) {
        skippedDepth -= 1;
        continue;
      }
      if (stack.length > 0) {
        cursor = stack.pop()!;
      }
      continue;
    }

    if (skippedDepth > 0 || cursor.broken) continue;

    if (tok.type === 'nag') {
      const node = tree.nodes[cursor.nodeId];
      if (node && node.move) {
        node.move = { ...node.move, nag: tok.nag };
      }
      continue;
    }

    if (tok.type === 'comment') {
      const parsedNote = extractCommentAndAnnotationsFromPgn(tok.text);
      const node = tree.nodes[cursor.nodeId];
      if (node) {
        if (parsedNote.annotations) {
          node.annotations = parsedNote.annotations;
          if (node.move) {
            node.move = { ...node.move, annotations: parsedNote.annotations };
          }
        }
        if (node.move) {
          if (parsedNote.quality) {
            node.move = { ...node.move, quality: parsedNote.quality };
          }
          if (typeof parsedNote.evalScore === 'number') {
            node.move = { ...node.move, evalScore: parsedNote.evalScore };
          }
          if (typeof parsedNote.mateIn === 'number') {
            node.move = { ...node.move, mateIn: parsedNote.mateIn };
          }
          if (parsedNote.comment) {
            const prev = node.move.comment;
            node.move = {
              ...node.move,
              comment: prev ? `${prev}；${parsedNote.comment}` : parsedNote.comment,
            };
          }
        } else if (parsedNote.comment) {
          const prev = node.comment;
          node.comment = prev ? `${prev}；${parsedNote.comment}` : parsedNote.comment;
        }
      }
      continue;
    }

    if (tok.type === 'word') {
      const rawPart = tok.text;
      if (/^\d+\.+$/.test(rawPart)) continue;
      if (/^(?:1-0|0-1|1\/2-1\/2|\*|红胜|黑胜|和棋)$/.test(rawPart)) continue;

      const strippedNumPrefix = rawPart.replace(/^\d+\.+/, '');
      const nagSuffixMatch = strippedNumPrefix.match(/(!!|\?\?|!\?|\?!|!|\?)$/);
      const inlineNag = nagSuffixMatch ? (nagSuffixMatch[1] as MoveNag) : undefined;
      const moveWord = inlineNag
        ? strippedNumPrefix.slice(0, -inlineNag.length)
        : strippedNumPrefix;
      if (!/^[a-iA-I]\d-?[a-iA-I]\d$/.test(moveWord.trim())) {
        const norm = normalizePgnMoveToken(moveWord);
        if (!/^[前中后一二三四五帅将仕士相象马车炮兵卒][^\s]{2,3}$/.test(norm)) continue;
      }

      const grid = buildBoardGrid(cursor.currentPieces);
      const matched = resolvePgnMoveToken(
        moveWord,
        cursor.currentTurn,
        cursor.currentPieces,
        grid
      );
      if (!matched) {
        cursor.broken = true;
        continue;
      }

      const { piece: moving, to } = matched;
      const from = { row: moving.row, col: moving.col };
      const captured = getPieceAt(cursor.currentPieces, to.row, to.col);
      const notation = formatChineseMoveNotation(moving, from, to, cursor.currentPieces);

      const piecesBefore = cursor.currentPieces.map((p) => ({ ...p }));
      const turnBefore = cursor.currentTurn;
      const plyBefore = cursor.currentPly;
      const parentId = cursor.nodeId;

      const nextPieces = cursor.currentPieces
        .filter((p) => !(p.row === to.row && p.col === to.col))
        .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
      const nextCamp: Camp = cursor.currentTurn === 'red' ? 'black' : 'red';
      const inCheck = isCampInCheck(nextPieces, nextCamp) !== null;

      const nextPly = cursor.currentPly + 1;
      const moveRecord: MoveRecord = {
        ply: nextPly,
        piece: { ...moving },
        from,
        to,
        captured: captured ? { ...captured } : undefined,
        notation,
        inCheck,
        ...(inlineNag ? { nag: inlineNag } : {}),
        piecesSnapshot: nextPieces.map((p) => ({ ...p })),
      };

      if (createdNodeCount >= MAX_IMPORT_TREE_NODES) {
        cursor.broken = true;
        continue;
      }
      tree.activeNodeId = parentId;
      const appended = appendOrSelectMoveInTreeMutable(tree, moveRecord);
      if (!appended.isExistingChild) {
        createdNodeCount += 1;
      }

      cursor = {
        nodeId: appended.nodeId,
        lastMoveParentId: parentId,
        piecesBeforeLastMove: piecesBefore,
        turnBeforeLastMove: turnBefore,
        plyBeforeLastMove: plyBefore,
        currentPieces: nextPieces,
        currentTurn: cursor.currentTurn === 'red' ? 'black' : 'red',
        currentPly: nextPly,
        broken: false,
      };
    }
  }

  const mainlineNodes = getMainlineNodes(tree);
  const mainlineMoves = mainlineNodes.map((n) => n.move!);
  const lastMainNode =
    mainlineNodes.length > 0 ? mainlineNodes[mainlineNodes.length - 1] : null;
  tree.activeNodeId = lastMainNode ? lastMainNode.id : tree.rootId;

  const finalPieces = lastMainNode?.move
    ? lastMainNode.move.piecesSnapshot.map((p) => ({ ...p }))
    : parsedBase.pieces;
  const finalTurn: Camp = lastMainNode?.move
    ? lastMainNode.move.piece.camp === 'red'
      ? 'black'
      : 'red'
    : parsedBase.turn;

  const rawResult = headerMap.result || '';
  const mappedResult: '红胜' | '黑胜' | '和棋' | '进行中' | undefined =
    rawResult === '1-0' || rawResult === '红胜'
      ? '红胜'
      : rawResult === '0-1' || rawResult === '黑胜'
      ? '黑胜'
      : rawResult === '1/2-1/2' || rawResult === '和棋'
      ? '和棋'
      : rawResult === '进行中'
      ? '进行中'
      : undefined;

  return {
    basePieces: parsedBase.pieces,
    baseTurn: parsedBase.turn,
    moves: mainlineMoves,
    moveTree: serializeMoveTreeToCompact(tree),
    finalPieces,
    finalTurn,
    metadata: {
      ...(headerMap.red ? { redPlayer: headerMap.red } : {}),
      ...(headerMap.black ? { blackPlayer: headerMap.black } : {}),
      ...(headerMap.event ? { event: headerMap.event } : {}),
      ...(headerMap.date ? { date: headerMap.date } : {}),
      ...(headerMap.opening ? { opening: headerMap.opening } : {}),
      ...(mappedResult ? { result: mappedResult } : {}),
    },
    hasExplicitFen: Boolean(headerMap.fen),
  };
}

/**
 * Enriches the default sample session tree with two authentic tactical variations so
 * coaches and professional players immediately experience multi-branch tree navigation.
 */
export function buildSampleStudyMoveTree(sampleMoves: MoveRecord[]): MoveTreeState {
  const tree = buildMoveTreeFromLinearMoves(
    sampleMoves,
    undefined,
    sampleMoves.length
  );

  // At ply 9 (after Red 9. 傌八进七, node `m_9`), Black played 10. 砲8平6 (`m_10`,緩着).
  // Add classical mainline alternative A变: 10... 象3进5! -> 11. 俥九平八 砲8平9
  const parentAtPly9 = tree.nodes['m_9'];
  if (parentAtPly9 && parentAtPly9.move) {
    const piecesAt9 = parentAtPly9.move.piecesSnapshot.map((p) => ({ ...p }));
    const blackEl = getPieceAt(piecesAt9, 0, 2);
    if (blackEl) {
      const m10AltPieces = piecesAt9.map((p) =>
        p.id === blackEl.id ? { ...p, row: 2, col: 4 } : p
      );
      const m10Alt: MoveRecord = {
        ply: 10,
        piece: { ...blackEl },
        from: { row: 0, col: 2 },
        to: { row: 2, col: 4 },
        notation: '象3进5',
        evalScore: 0.46,
        quality: '优',
        nag: '!',
        comment: '飞中象补厚中防，正着稳健，优于实战士角炮',
        piecesSnapshot: m10AltPieces,
      };
      tree.activeNodeId = 'm_9';
      const added10 = appendOrSelectMoveInTree(tree, m10Alt);
      tree.nodes = added10.tree.nodes;

      // Continuation 11. 车九平八
      const redChariot = getPieceAt(m10AltPieces, 9, 0);
      if (redChariot) {
        const m11AltPieces = m10AltPieces.map((p) =>
          p.id === redChariot.id ? { ...p, row: 9, col: 1 } : p
        );
        const m11Alt: MoveRecord = {
          ply: 11,
          piece: { ...redChariot },
          from: { row: 9, col: 0 },
          to: { row: 9, col: 1 },
          notation: '车九平八',
          evalScore: 0.52,
          quality: '优',
          comment: '双直车齐出，堂堂正正',
          piecesSnapshot: m11AltPieces,
        };
        tree.activeNodeId = added10.nodeId;
        const added11 = appendOrSelectMoveInTree(tree, m11Alt);
        tree.nodes = added11.tree.nodes;
      }
    }
  }

  tree.activeNodeId = sampleMoves.length > 0 ? `m_${sampleMoves.length}` : tree.rootId;
  return tree;
}

/**
 * Syncs batch-review diagnostic updates back onto the primary mainline nodes of a MoveTreeState.
 */
export function applyBatchReviewToTreeMainline(
  tree: MoveTreeState,
  reviewedMoves: MoveRecord[]
): MoveTreeState {
  const mainNodes = getMainlineNodes(tree);
  if (mainNodes.length === 0 || reviewedMoves.length === 0) return tree;

  const nextNodes = { ...tree.nodes };
  const limit = Math.min(mainNodes.length, reviewedMoves.length);
  for (let i = 0; i < limit; i++) {
    const node = mainNodes[i];
    const rev = reviewedMoves[i];
    if (!node || !node.move || !rev) continue;
    const nextMove: MoveRecord = {
      ...node.move,
      evalScore: rev.evalScore,
      quality: rev.quality,
      bestAlternative: rev.bestAlternative,
      bestFrom: rev.bestFrom,
      bestTo: rev.bestTo,
    };
    if (rev.mateIn !== undefined) nextMove.mateIn = rev.mateIn;
    else delete nextMove.mateIn;
    if (rev.comment !== undefined) nextMove.comment = rev.comment;
    else delete nextMove.comment;
    if (rev.motifs !== undefined) nextMove.motifs = rev.motifs;
    else delete nextMove.motifs;

    nextNodes[node.id] = {
      ...node,
      move: nextMove,
    };
  }
  return {
    ...tree,
    nodes: nextNodes,
  };
}

/**
 * Inserts a MultiPV sequence into the variation tree starting at `tree.activeNodeId`.
 * Supports either staying on the current anchor position (e.g. "存变着" so the user can save
 * multiple MultiPV lines at the same fork) or advancing to `targetStepIndex`.
 */
export function insertPvLineIntoTree(
  tree: MoveTreeState,
  basePieces: Piece[],
  baseTurn: Camp,
  pvNotations: string[],
  firstMove: { from: Position; to: Position; notation: string },
  scoreCp: number,
  targetStepIndex = 0,
  pvSteps?: { from: Position; to: Position; notation: string }[],
  options?: {
    maxSteps?: number;
    stayAtAnchor?: boolean;
    autoComment?: boolean;
    mateIn?: number;
  }
): {
  tree: MoveTreeState;
  insertedCount: number;
  firstInsertedNodeId: string | null;
  landedNodeId: string | null;
  insertedOnMainline: boolean;
} {
  const startNode = tree.nodes[tree.activeNodeId] || tree.nodes[tree.rootId];
  const anchorWasMainlineTip =
    startNode.childrenIds.length === 0 && !getActiveBranchTimeline(tree).isVariationActive;
  let currPieces = startNode.move
    ? startNode.move.piecesSnapshot.map((p) => ({ ...p }))
    : basePieces.map((p) => ({ ...p }));
  let currTurn: Camp = startNode.move
    ? startNode.move.piece.camp === 'red'
      ? 'black'
      : 'red'
    : baseTurn;

  let workingTree: MoveTreeState = {
    ...tree,
    nodes: { ...tree.nodes },
    activeNodeId: startNode.id,
  };
  let targetNodeId: string | null = null;
  let firstInsertedNodeId: string | null = null;
  let lastInsertedNodeId: string | null = null;
  let insertedCount = 0;
  let createdAnyNewNode = false;

  const availableLen = Math.max(1, pvSteps?.length ?? pvNotations.length);
  const maxSteps = Math.max(
    1,
    Math.min(options?.maxSteps ?? Math.min(8, availableLen), availableLen),
  );
  const autoComment = options?.autoComment ?? false;
  const stayAtAnchor = options?.stayAtAnchor ?? false;
  const mateIn = options?.mateIn;

  for (let i = 0; i < maxSteps; i++) {
    let fromPos: Position | null = null;
    let toPos: Position | null = null;

    if (pvSteps && pvSteps[i]) {
      fromPos = pvSteps[i].from;
      toPos = pvSteps[i].to;
    } else if (i === 0) {
      fromPos = firstMove.from;
      toPos = firstMove.to;
    } else {
      const rawToken = pvNotations[i];
      if (!rawToken) break;
      const grid = buildBoardGrid(currPieces);
      const matched = resolvePgnMoveToken(rawToken, currTurn, currPieces, grid);
      if (!matched) break;
      fromPos = { row: matched.piece.row, col: matched.piece.col };
      toPos = matched.to;
    }

    if (!fromPos || !toPos) break;
    const moving = getPieceAt(currPieces, fromPos.row, fromPos.col);
    if (!moving || moving.camp !== currTurn) break;
    const captured = getPieceAt(currPieces, toPos.row, toPos.col);
    const notation = formatChineseMoveNotation(moving, fromPos, toPos, currPieces);
    const afterPieces = currPieces
      .filter((p) => !(p.row === toPos!.row && p.col === toPos!.col))
      .map((p) => (p.id === moving.id ? { ...p, row: toPos!.row, col: toPos!.col } : p));
    const nextCamp: Camp = currTurn === 'red' ? 'black' : 'red';
    const inCheck = isCampInCheck(afterPieces, nextCamp) !== null;
    const evalScore = i === 0 ? scoreCp : undefined;
    const nextPly = (workingTree.nodes[workingTree.activeNodeId]?.ply ?? 0) + 1;

    const rec: MoveRecord = {
      ply: nextPly,
      piece: { ...moving },
      from: { ...fromPos },
      to: { ...toPos },
      captured: captured ? { ...captured } : undefined,
      notation,
      inCheck,
      ...(evalScore !== undefined ? { evalScore } : {}),
      ...(i === 0 && typeof mateIn === 'number' ? { mateIn } : {}),
      ...(i === 0 && autoComment
        ? {
            comment: `引擎推荐变例 (${
              typeof mateIn === 'number'
                ? mateIn > 0
                  ? `红杀${Math.max(1, Math.abs(mateIn))}`
                  : `黑杀${Math.max(1, Math.abs(mateIn))}`
                : scoreCp >= 0
                  ? `+${scoreCp.toFixed(2)}`
                  : scoreCp.toFixed(2)
            })`,
          }
        : {}),
      piecesSnapshot: afterPieces.map((p) => ({ ...p })),
    };

    const appended = appendOrSelectMoveInTree(workingTree, rec);
    workingTree = appended.tree;
    if (!appended.isExistingChild) {
      createdAnyNewNode = true;
    }
    if (i === 0) {
      firstInsertedNodeId = appended.nodeId;
    }
    lastInsertedNodeId = appended.nodeId;
    if (i === targetStepIndex || (targetStepIndex <= 0 && i === 0)) {
      targetNodeId = appended.nodeId;
    }
    insertedCount += 1;
    currPieces = afterPieces;
    currTurn = nextCamp;
  }

  const landingId = stayAtAnchor
    ? startNode.id
    : targetNodeId || lastInsertedNodeId || startNode.id;
  if (landingId && workingTree.nodes[landingId]) {
    workingTree = {
      ...workingTree,
      activeNodeId: landingId,
    };
  }

  return {
    tree: workingTree,
    insertedCount,
    firstInsertedNodeId,
    landedNodeId: landingId,
    insertedOnMainline: anchorWasMainlineTip && createdAnyNewNode,
  };
}

/**
 * Counts how many future plies and variation branches exist below `anchorNodeId`
 * for the minimal lecture spoiler mask summary.
 */
export function countHiddenFuturePliesAndBranches(
  tree: MoveTreeState,
  anchorNodeId: string
): {
  futurePliesCount: number;
  futureBranchCount: number;
  immediateChildren: MoveTreeNode[];
} {
  const anchor = tree.nodes[anchorNodeId];
  if (!anchor) {
    return { futurePliesCount: 0, futureBranchCount: 0, immediateChildren: [] };
  }
  const immediateChildren = anchor.childrenIds
    .map((id) => tree.nodes[id])
    .filter((n): n is MoveTreeNode => Boolean(n && n.move));

  let futurePliesCount = 0;
  let futureBranchCount = 0;
  const visited = new Set<string>([anchorNodeId]);
  const stack = [...anchor.childrenIds];
  if (immediateChildren.length > 1) {
    futureBranchCount += immediateChildren.length - 1;
  }

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = tree.nodes[id];
    if (!node) continue;
    futurePliesCount += 1;
    const validChildren = node.childrenIds.filter((cid) => Boolean(tree.nodes[cid]));
    if (validChildren.length > 1) {
      futureBranchCount += validChildren.length - 1;
    }
    for (const cid of validChildren) {
      stack.push(cid);
    }
  }

  return {
    futurePliesCount,
    futureBranchCount,
    immediateChildren,
  };
}

function mirrorPositionHorizontally(pos: Position): Position {
  return { row: pos.row, col: 8 - pos.col };
}

export function mirrorPiecesHorizontally(pieces: Piece[]): Piece[] {
  return pieces.map((p) => ({
    ...p,
    col: 8 - p.col,
  }));
}

export function mirrorAnnotationsHorizontally(
  annotations?: BoardAnnotationSnapshot
): BoardAnnotationSnapshot | undefined {
  if (!hasNonEmptyAnnotations(annotations) || !annotations) {
    return undefined;
  }
  const arrows = Array.isArray(annotations.arrows)
    ? annotations.arrows.map((a, idx) => {
        const from = mirrorPositionHorizontally(a.from);
        const to = mirrorPositionHorizontally(a.to);
        return {
          id: a.id || `m-arr-${idx}-${from.row}${from.col}-${to.row}${to.col}`,
          from,
          to,
          color: a.color,
        };
      })
    : [];
  const circles = Array.isArray(annotations.circles)
    ? annotations.circles.map((c, idx) => {
        const pos = mirrorPositionHorizontally(c.pos);
        return {
          id: c.id || `m-cir-${idx}-${pos.row}${pos.col}`,
          pos,
          color: c.color,
        };
      })
    : [];
  if (arrows.length === 0 && circles.length === 0) return undefined;
  return { arrows, circles };
}

/**
 * Mirrors an entire MoveTreeState left-to-right (col -> 8 - col), updating basePieces,
 * every move's coordinates, piecesSnapshot, Chinese notation, bestAlternative, and node-level
 * board annotations while preserving tree topology, activeNodeId, evalScores, and comments.
 */
export function mirrorMoveTreeState(
  tree: MoveTreeState,
  basePieces: Piece[]
): {
  tree: MoveTreeState;
  basePieces: Piece[];
} {
  const mirroredBasePieces = mirrorPiecesHorizontally(basePieces);
  const nextNodes: Record<string, MoveTreeNode> = {};

  for (const [id, node] of Object.entries(tree.nodes)) {
    const mirroredAnnotations = mirrorAnnotationsHorizontally(
      node.annotations ?? node.move?.annotations
    );

    if (!node.move) {
      nextNodes[id] = {
        ...node,
        childrenIds: [...node.childrenIds],
        annotations: mirroredAnnotations,
      };
      continue;
    }

    const parentNode = node.parentId ? tree.nodes[node.parentId] : undefined;
    const parentPiecesBeforeMove = parentNode?.move?.piecesSnapshot ?? basePieces;
    const mirroredParentPieces = mirrorPiecesHorizontally(parentPiecesBeforeMove);

    const mirroredPiece: Piece = {
      ...node.move.piece,
      col: 8 - node.move.piece.col,
    };
    const mirroredFrom = mirrorPositionHorizontally(node.move.from);
    const mirroredTo = mirrorPositionHorizontally(node.move.to);
    const mirroredCaptured: Piece | undefined = node.move.captured
      ? { ...node.move.captured, col: 8 - node.move.captured.col }
      : undefined;
    const mirroredSnapshot = mirrorPiecesHorizontally(node.move.piecesSnapshot);
    const mirroredNotation = formatChineseMoveNotation(
      mirroredPiece,
      mirroredFrom,
      mirroredTo,
      mirroredParentPieces
    );

    let mirroredBestFrom: Position | undefined;
    let mirroredBestTo: Position | undefined;
    let mirroredBestAlt = node.move.bestAlternative;

    if (node.move.bestFrom && node.move.bestTo) {
      mirroredBestFrom = mirrorPositionHorizontally(node.move.bestFrom);
      mirroredBestTo = mirrorPositionHorizontally(node.move.bestTo);
      const origBestPiece =
        getPieceAt(parentPiecesBeforeMove, node.move.bestFrom.row, node.move.bestFrom.col) ||
        (node.move.bestFrom.row === node.move.from.row &&
        node.move.bestFrom.col === node.move.from.col
          ? node.move.piece
          : undefined);
      if (origBestPiece) {
        const mirroredBestPiece: Piece = {
          ...origBestPiece,
          col: 8 - origBestPiece.col,
        };
        mirroredBestAlt = formatChineseMoveNotation(
          mirroredBestPiece,
          mirroredBestFrom,
          mirroredBestTo,
          mirroredParentPieces
        );
      }
    }

    const mirroredMove: MoveRecord = {
      ...node.move,
      piece: mirroredPiece,
      from: mirroredFrom,
      to: mirroredTo,
      ...(mirroredCaptured ? { captured: mirroredCaptured } : {}),
      notation: mirroredNotation,
      ...(mirroredBestAlt !== undefined ? { bestAlternative: mirroredBestAlt } : {}),
      ...(mirroredBestFrom ? { bestFrom: mirroredBestFrom } : {}),
      ...(mirroredBestTo ? { bestTo: mirroredBestTo } : {}),
      ...(mirroredAnnotations ? { annotations: mirroredAnnotations } : {}),
      piecesSnapshot: mirroredSnapshot,
    };
    if (!mirroredAnnotations) {
      delete mirroredMove.annotations;
    }

    nextNodes[id] = {
      ...node,
      childrenIds: [...node.childrenIds],
      move: mirroredMove,
      annotations: mirroredAnnotations,
    };
  }

  return {
    tree: {
      ...tree,
      nodes: nextNodes,
    },
    basePieces: mirroredBasePieces,
  };
}

interface RustMoveNodeJson {
  id: number;
  parent: number | null;
  ply: number;
  uci?: string | null;
  wxf?: string | null;
  comment?: string | null;
  eval_cp?: number | null;
  nags?: unknown[];
  shapes?: Array<Record<string, unknown>>;
  children?: unknown[];
}

function convertRustShapes(shapes: unknown): BoardAnnotationSnapshot | undefined {
  if (!Array.isArray(shapes) || shapes.length === 0) return undefined;
  const arrows: BoardAnnotationSnapshot['arrows'] = [];
  const circles: BoardAnnotationSnapshot['circles'] = [];
  shapes.forEach((rawShape, idx) => {
    if (!rawShape || typeof rawShape !== 'object') return;
    const shapeObj = rawShape as Record<string, unknown>;
    if (shapeObj.Arrow && typeof shapeObj.Arrow === 'object') {
      const a = shapeObj.Arrow as Record<string, unknown>;
      const from = typeof a.from === 'string' ? decodeCoord(a.from) : null;
      const to = typeof a.to === 'string' ? decodeCoord(a.to) : null;
      if (from && to) {
        const colorCode = typeof a.color === 'string' ? a.color.toUpperCase() : 'Y';
        arrows.push({
          id: `arr-${idx}-${from.row}${from.col}-${to.row}${to.col}`,
          from,
          to,
          color: CODE_TO_COLOR[colorCode] || 'gold',
        });
      }
    } else if (shapeObj.Circle && typeof shapeObj.Circle === 'object') {
      const c = shapeObj.Circle as Record<string, unknown>;
      const pos = typeof c.sq === 'string' ? decodeCoord(c.sq) : null;
      if (pos) {
        const colorCode = typeof c.color === 'string' ? c.color.toUpperCase() : 'Y';
        circles.push({
          id: `cir-${idx}-${pos.row}${pos.col}`,
          pos,
          color: CODE_TO_COLOR[colorCode] || 'gold',
        });
      }
    }
  });
  return arrows.length > 0 || circles.length > 0 ? { arrows, circles } : undefined;
}

/**
 * Translate serialized Rust `xq_pgn::MoveTree` JSON into desktop `CompactMoveTree`.
 */
export function rustMoveTreeToCompact(
  raw: Record<string, unknown>
): CompactMoveTree | undefined {
  if (typeof raw.root_id !== 'number' || !Array.isArray(raw.nodes)) {
    return undefined;
  }
  const rootIdNum = raw.root_id;
  const byId = new Map<number, RustMoveNodeJson>();
  for (const item of raw.nodes) {
    if (!item || typeof item !== 'object') continue;
    const node = item as RustMoveNodeJson;
    if (typeof node.id !== 'number') continue;
    byId.set(node.id, node);
  }
  const rootNode = byId.get(rootIdNum);
  if (!rootNode) return undefined;

  const compactNodes: Record<string, CompactMoveTreeNode> = {};
  const toCompactId = (id: number) => (id === rootIdNum ? MOVE_TREE_ROOT_ID : `rn_${id}`);

  for (const [id, node] of byId.entries()) {
    if (id === rootIdNum) continue;
    const uci = typeof node.uci === 'string' ? node.uci.trim() : '';
    if (uci.length < 4) continue;
    const from = decodeCoord(uci.slice(0, 2));
    const to = decodeCoord(uci.slice(2, 4));
    if (!from || !to) continue;

    let evalScore: number | undefined;
    let mateIn: number | undefined;
    if (typeof node.eval_cp === 'number' && Number.isFinite(node.eval_cp)) {
      const decoded = decodeRedCpToEval(node.eval_cp);
      evalScore = decoded.scorePawns;
      mateIn = decoded.mateIn;
    }

    let nag: MoveNag | undefined;
    if (Array.isArray(node.nags)) {
      for (const code of node.nags) {
        if (typeof code === 'number') {
          const mapped = PGN_DOLLAR_NAG[`$${code}`];
          if (mapped) {
            nag = mapped;
            break;
          }
        }
      }
    }

    const comment =
      typeof node.comment === 'string' && node.comment.trim()
        ? node.comment.trim()
        : undefined;
    const annotations = convertRustShapes(node.shapes);
    const parentId =
      node.parent === rootIdNum || node.parent == null
        ? MOVE_TREE_ROOT_ID
        : `rn_${node.parent}`;

    compactNodes[toCompactId(id)] = {
      id: toCompactId(id),
      parentId,
      ply: typeof node.ply === 'number' && node.ply > 0 ? node.ply : 1,
      from,
      to,
      ...(typeof node.wxf === 'string' && node.wxf ? { notation: node.wxf } : {}),
      ...(evalScore !== undefined ? { evalScore } : {}),
      ...(mateIn !== undefined ? { mateIn } : {}),
      ...(nag ? { nag } : {}),
      ...(comment ? { comment } : {}),
      ...(annotations ? { annotations } : {}),
      childrenIds: [],
    };
  }

  for (const [id, node] of byId.entries()) {
    if (id === rootIdNum) continue;
    const target = compactNodes[toCompactId(id)];
    if (!target || !Array.isArray(node.children)) continue;
    target.childrenIds = node.children
      .filter((cid): cid is number => typeof cid === 'number' && cid !== rootIdNum)
      .map((cid) => `rn_${cid}`)
      .filter((cidStr) => Boolean(compactNodes[cidStr]));
  }

  const rootChildrenIds = Array.isArray(rootNode.children)
    ? rootNode.children
        .filter((cid): cid is number => typeof cid === 'number' && cid !== rootIdNum)
        .map((cid) => `rn_${cid}`)
        .filter((cidStr) => Boolean(compactNodes[cidStr]))
    : [];
  const rootComment =
    typeof rootNode.comment === 'string' && rootNode.comment.trim()
      ? rootNode.comment.trim()
      : undefined;
  const rootAnnotations = convertRustShapes(rootNode.shapes);
  if (rootChildrenIds.length === 0 && !rootAnnotations && !rootComment) {
    return undefined;
  }

  let activeNodeId = MOVE_TREE_ROOT_ID;
  let cur = rootChildrenIds[0];
  while (cur && compactNodes[cur]) {
    activeNodeId = cur;
    cur = compactNodes[cur].childrenIds[0];
  }

  return {
    rootId: MOVE_TREE_ROOT_ID,
    rootChildrenIds,
    ...(rootComment ? { rootComment } : {}),
    ...(rootAnnotations ? { rootAnnotations } : {}),
    nodes: compactNodes,
    activeNodeId,
  };
}
