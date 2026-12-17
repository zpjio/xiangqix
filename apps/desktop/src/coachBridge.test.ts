import { describe, expect, it } from 'vitest';

import {
  buildMcpClientSnippet,
  COACH_PROVIDER_PRESETS,
  coachGetConfig,
  moveRecordToComparison,
  multiPvToCoachCandidates,
} from './coachBridge';
import type { MoveRecord, MultiPVLine } from './types/xiangqi';

describe('coachBridge helpers', () => {
  it('converts MultiPVLine entries to red-cp EngineCandidateInput with UCI moves', () => {
    const lines: MultiPVLine[] = [
      {
        multipv: 1,
        depth: 18,
        scoreCp: 0.35,
        nps: 1200,
        hashfull: 120,
        pvMoves: ['炮二平五', '马8进7'],
        pvSteps: [
          { from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, notation: '炮二平五' },
          { from: { row: 0, col: 7 }, to: { row: 2, col: 6 }, notation: '马8进7' },
        ],
        firstMove: { from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, notation: '炮二平五' },
        summaryText: '炮二平五 马8进7',
      },
    ];

    const out = multiPvToCoachCandidates(lines);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      multipv: 1,
      depth: 18,
      redCp: 35,
      mate: null,
      pvUci: ['h2e2', 'h9g7'],
    });
  });

  it('builds MoveComparisonInput for reviewed moves with best alternative', () => {
    const moves: MoveRecord[] = [
      {
        ply: 1,
        piece: { id: 'rc1', camp: 'red', type: 'cannon', row: 7, col: 4 },
        from: { row: 7, col: 7 },
        to: { row: 7, col: 4 },
        notation: '炮二平五',
        evalScore: 0.3,
        quality: '优',
        piecesSnapshot: [],
      },
      {
        ply: 2,
        piece: { id: 'br1', camp: 'black', type: 'chariot', row: 1, col: 0 },
        from: { row: 0, col: 0 },
        to: { row: 1, col: 0 },
        notation: '车1进1',
        evalScore: 2.4,
        quality: '败',
        bestAlternative: '马8进7',
        bestFrom: { row: 0, col: 7 },
        bestTo: { row: 2, col: 6 },
        piecesSnapshot: [],
      },
    ];

    const cmp = moveRecordToComparison(moves, 2);
    expect(cmp).toEqual({
      ply: 2,
      playedUci: 'a9a8',
      bestUci: 'h9g7',
      quality: '败',
      lossCp: 210,
      preRedCp: 30,
      postRedCp: 240,
    });

    const cmpWithAnn = moveRecordToComparison(moves, 2, [{ ply: 2, lossCp: 265 }]);
    expect(cmpWithAnn?.lossCp).toBe(265);
  });

  it('includes DeepSeek, Qwen, and Ollama presets and valid MCP client snippet', async () => {
    const ids = COACH_PROVIDER_PRESETS.map((p) => p.id);
    expect(ids).toContain('deepseek');
    expect(ids).toContain('qwen');
    expect(ids).toContain('ollama');

    const snippet = buildMcpClientSnippet('http://127.0.0.1:19235/mcp');
    const parsed = JSON.parse(snippet);
    expect(parsed.mcpServers.xiangqix.args).toEqual(['--url', 'http://127.0.0.1:19235/mcp']);

    const fallback = await coachGetConfig();
    expect(fallback.mcpEnabled).toBe(false);
    expect(fallback.mcpPort).toBe(19235);
  });
});
