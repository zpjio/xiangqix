import React from 'react';
import type { ActiveModalId } from '../../types/xiangqi';
import type { CommandPaletteModalProps } from './CommandPaletteModal';
import type { LinkModalProps } from '../link/LinkModal';
import type { EngineSettingsModalProps } from './EngineSettingsModal';
import type { GameLibraryModalProps } from './GameLibraryModal';
import type { GameMetadataModalProps } from './GameMetadataModal';
import type { ImportExportModalProps } from './ImportExportModal';
import type { AccountSyncModalProps } from './AccountSyncModal';
import type { HelpManualModalProps } from './HelpManualModal';
import type { InboxModalProps } from './InboxModal';

const CommandPaletteModal = React.lazy(() =>
  import('./CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal })),
);
const LinkModal = React.lazy(() =>
  import('../link/LinkModal').then((m) => ({ default: m.LinkModal })),
);
const EngineSettingsModal = React.lazy(() =>
  import('./EngineSettingsModal').then((m) => ({ default: m.EngineSettingsModal })),
);
const GameLibraryModal = React.lazy(() =>
  import('./GameLibraryModal').then((m) => ({ default: m.GameLibraryModal })),
);
const GameMetadataModal = React.lazy(() =>
  import('./GameMetadataModal').then((m) => ({ default: m.GameMetadataModal })),
);
const ImportExportModal = React.lazy(() =>
  import('./ImportExportModal').then((m) => ({ default: m.ImportExportModal })),
);
const AccountSyncModal = React.lazy(() =>
  import('./AccountSyncModal').then((m) => ({ default: m.AccountSyncModal })),
);
const InboxModal = React.lazy(() =>
  import('./InboxModal').then((m) => ({ default: m.InboxModal })),
);
const HelpManualModal = React.lazy(() =>
  import('./HelpManualModal').then((m) => ({ default: m.HelpManualModal })),
);

export type ModalHostProps = {
  activeModal: ActiveModalId;
  onClose: () => void;
  onJumpPly?: (ply: number) => void;
} & CommandPaletteModalProps &
  GameLibraryModalProps &
  ImportExportModalProps &
  LinkModalProps &
  GameMetadataModalProps &
  AccountSyncModalProps &
  InboxModalProps &
  HelpManualModalProps &
  EngineSettingsModalProps;

export const ModalHost: React.FC<ModalHostProps> = React.memo((props) => {
  const { activeModal, onClose } = props;
  if (!activeModal) return null;

  const accountExpanded = Boolean(props.cloud.status?.signedIn || props.cloud.pendingAccountChoice);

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
            : activeModal === 'link'
              ? 'max-w-4xl'
              : activeModal === 'settings' ||
                  activeModal === 'fen-pgn' ||
                  activeModal === 'help'
                ? 'max-w-3xl'
                : activeModal === 'account'
                  ? accountExpanded
                    ? 'max-w-2xl'
                    : 'max-w-md'
                  : 'max-w-2xl'
        } ${
          activeModal === 'settings'
            ? 'h-[min(680px,86vh)] overflow-hidden flex flex-col'
            : activeModal === 'link'
              ? 'h-[min(660px,86vh)] overflow-hidden flex flex-col'
              : activeModal === 'account'
                ? 'max-h-[min(680px,86vh)] overflow-hidden flex flex-col'
                : 'max-h-[90vh] overflow-y-auto'
        } rounded-xl border xq-elevated shadow-2xl animate-in fade-in zoom-in-95 duration-150`}
      >
        <React.Suspense
          fallback={<div className="p-8 text-center text-sm xq-text-muted">加载中…</div>}
        >
          {activeModal === 'command-palette' && <CommandPaletteModal {...props} />}
          {activeModal === 'library' && <GameLibraryModal {...props} />}
          {activeModal === 'fen-pgn' && <ImportExportModal {...props} />}
          {activeModal === 'link' && <LinkModal {...props} />}
          {activeModal === 'game-info' && <GameMetadataModal {...props} />}
          {activeModal === 'account' && <AccountSyncModal {...props} />}
          {activeModal === 'inbox' && (
            <InboxModal
              cloudSignedIn={props.cloudSignedIn}
              onClose={props.onClose}
              onOpenAccount={props.onOpenCloudAccountModal}
              onOpenHandoffPgn={async (pgn, _title, targetPly) => {
                props.onSwitchWorkspace('study');
                const ok = await props.onApplyPgn(pgn);
                if (ok && typeof targetPly === 'number' && targetPly > 0 && props.onJumpPly) {
                  window.setTimeout(() => {
                    props.onJumpPly?.(targetPly);
                  }, 60);
                }
                return ok;
              }}
              onUnreadCountChange={props.onUnreadCountChange}
            />
          )}
          {activeModal === 'help' && <HelpManualModal {...props} />}
          {activeModal === 'settings' && <EngineSettingsModal {...props} />}
        </React.Suspense>
      </div>
    </div>
  );
});
