import { describe, expect, it } from 'vitest';
import { decodeBytesSmart } from './fileImportExport';

describe('decodeBytesSmart', () => {
  it('decodes utf-8 pgn text', () => {
    const bytes = new TextEncoder().encode('[Event "t"]\n\n1. h2e2 *');
    expect(decodeBytesSmart(bytes)).toContain('Event');
  });
});