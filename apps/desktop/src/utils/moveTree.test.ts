import { describe, expect, it } from 'vitest';
import { buildMoveTreeFromLinearMoves } from './moveTree';

describe('buildMoveTreeFromLinearMoves', () => {
  it('creates root with empty mainline', () => {
    const tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    expect(tree.rootId).toBeTruthy();
    expect(Object.keys(tree.nodes).length).toBeGreaterThan(0);
  });
});