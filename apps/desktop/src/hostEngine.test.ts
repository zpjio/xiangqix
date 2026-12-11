import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMocks = vi.hoisted(() => ({
  BUILTIN_ENGINE_PATH: 'builtin://xiangqix-engine',
  isTauriRuntime: vi.fn(() => true),
  useBuiltinEngine: vi.fn(),
  setEngineConfig: vi.fn(),
  getEngineInstallStatus: vi.fn(),
  probeEngine: vi.fn(),
  analyzeFen: vi.fn(),
  analyzeFenChannel: vi.fn(),
  analyzeSecondaryFenChannel: vi.fn(),
  importEngineArchive: vi.fn(),
  onEngineInstallProgress: vi.fn(),
  openExternalEnginesGuidePage: vi.fn(),
  stopEngine: vi.fn(),
  stopSecondaryEngine: vi.fn(),
}));

vi.mock('./engineBridge', () => bridgeMocks);

import { BUILTIN_ENGINE_PATH } from './engineBridge';
import { resolveInitialEngineStatus } from './hostEngine';

describe('resolveInitialEngineStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bridgeMocks.isTauriRuntime.mockReturnValue(true);
    bridgeMocks.useBuiltinEngine.mockResolvedValue({ available: true, isBuiltin: true });
    bridgeMocks.setEngineConfig.mockResolvedValue({ available: true });
    bridgeMocks.getEngineInstallStatus.mockResolvedValue({
      tag: 'imported',
      installed: false,
      path: null,
      evalFile: null,
      installDir: '/tmp/engines/imported',
    });
    bridgeMocks.probeEngine.mockResolvedValue(null);
  });

  it('restores the built-in engine without probing installed external engines', async () => {
    const status = await resolveInitialEngineStatus({
      enginePath: BUILTIN_ENGINE_PATH,
      engineProtocol: 'uci',
    });

    expect(status).toBe('ready');
    expect(bridgeMocks.useBuiltinEngine).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.getEngineInstallStatus).not.toHaveBeenCalled();
    expect(bridgeMocks.setEngineConfig).not.toHaveBeenCalled();
  });

  it('restores a saved external engine path with its workingDir, evalFile, and protocol', async () => {
    const status = await resolveInitialEngineStatus({
      enginePath: '/opt/engines/uci-engine',
      engineWorkDir: '/opt/engines',
      evalFile: '/opt/engines/engine.nnue',
      engineProtocol: 'uci',
    });

    expect(status).toBe('ready');
    expect(bridgeMocks.setEngineConfig).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.setEngineConfig).toHaveBeenCalledWith({
      path: '/opt/engines/uci-engine',
      workingDir: '/opt/engines',
      evalFile: '/opt/engines/engine.nnue',
      protocol: 'uci',
    });
    expect(bridgeMocks.getEngineInstallStatus).not.toHaveBeenCalled();
  });

  it('falls back to installed engine discovery if saved external path fails to load', async () => {
    bridgeMocks.setEngineConfig
      .mockRejectedValueOnce(new Error('path missing'))
      .mockResolvedValueOnce({ available: true });
    bridgeMocks.getEngineInstallStatus.mockResolvedValueOnce({
      tag: 'imported',
      installed: true,
      path: '/app/engines/imported/uci-engine',
      evalFile: '/app/engines/imported/engine.nnue',
      installDir: '/app/engines/imported',
    });

    const status = await resolveInitialEngineStatus({
      enginePath: '/deleted/uci-engine',
      engineProtocol: 'auto',
    });

    expect(status).toBe('ready');
    expect(bridgeMocks.getEngineInstallStatus).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.setEngineConfig).toHaveBeenNthCalledWith(2, {
      path: '/app/engines/imported/uci-engine',
      evalFile: '/app/engines/imported/engine.nnue',
      protocol: 'auto',
    });
  });

  it('checks installed engine first and falls back to probeEngine when enginePath is empty', async () => {
    bridgeMocks.getEngineInstallStatus.mockResolvedValueOnce({
      tag: 'imported',
      installed: false,
      path: null,
      evalFile: null,
      installDir: '/app/engines/imported',
    });
    bridgeMocks.probeEngine.mockResolvedValueOnce('engine=builtin://xiangqix-engine');

    const status = await resolveInitialEngineStatus({ enginePath: '' });

    expect(status).toBe('ready');
    expect(bridgeMocks.getEngineInstallStatus).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.probeEngine).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.useBuiltinEngine).not.toHaveBeenCalled();
    expect(bridgeMocks.setEngineConfig).not.toHaveBeenCalled();
  });
});
