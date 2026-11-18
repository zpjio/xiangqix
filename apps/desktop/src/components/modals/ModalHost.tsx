import React from 'react';
import type { ActiveModalId } from '../../types/xiangqi';
import { CommandPaletteModal, type CommandPaletteModalProps } from './CommandPaletteModal';
import { ConnectModal, type ConnectModalProps } from './ConnectModal';
import { EngineSettingsModal, type EngineSettingsModalProps } from './EngineSettingsModal';
import { GameLibraryModal, type GameLibraryModalProps } from './GameLibraryModal';
import { GameMetadataModal, type GameMetadataModalProps } from './GameMetadataModal';
import { ImportExportModal, type ImportExportModalProps } from './ImportExportModal';

export type ModalHostProps = {
  activeModal: ActiveModalId;
  onClose: () => void;
} & CommandPaletteModalProps &
  GameLibraryModalProps &
  ImportExportModalProps &
  ConnectModalProps &
  GameMetadataModalProps &
  EngineSettingsModalProps;

export const ModalHost: React.FC<ModalHostProps> = React.memo((props) => {
  const { activeModal, onClose } = props;
  if (!activeModal) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 transition-colors duration-150"
      style={{
        backgroundColor:
          activeModal === 'settings' ? 'var(--xq-bg-settings-backdrop)' : 'var(--xq-bg-backdrop)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${
          activeModal === 'library'
            ? 'max-w-5xl'
            : activeModal === 'settings' || activeModal === 'fen-pgn'
              ? 'max-w-3xl'
              : 'max-w-2xl'
        } max-h-[90vh] overflow-y-auto rounded-xl border xq-elevated shadow-2xl animate-in fade-in zoom-in-95 duration-150`}
      >
        {activeModal === 'command-palette' && <CommandPaletteModal {...props} />}
        {activeModal === 'library' && <GameLibraryModal {...props} />}
        {activeModal === 'fen-pgn' && <ImportExportModal {...props} />}
        {activeModal === 'connect' && <ConnectModal {...props} />}
        {activeModal === 'game-info' && <GameMetadataModal {...props} />}
        {activeModal === 'settings' && <EngineSettingsModal {...props} />}
      </div>
    </div>
  );
});
