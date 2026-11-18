import React from 'react';
import type { ExternalConnectState, WorkspaceMode } from '../../types/xiangqi';
import { ConnectWizard } from '../ConnectWizard';

export interface ConnectModalProps {
  connectState: ExternalConnectState;
  onClose: () => void;
  onUpdateConnectState: (next: ExternalConnectState) => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onStatus?: (msg: string) => void;
  onPullConnectMove?: () => Promise<string>;
  onOpenImageImport?: () => void;
}

export const ConnectModal: React.FC<ConnectModalProps> = ({
  connectState,
  onClose,
  onUpdateConnectState,
  onSwitchWorkspace,
  onStatus,
  onPullConnectMove,
  onOpenImageImport,
}) => {
  return (
    <ConnectWizard
      connectState={connectState}
      onClose={onClose}
      onUpdateConnectState={onUpdateConnectState}
      onConnectedEnterStudy={() => onSwitchWorkspace('study')}
      onStatus={onStatus}
      onPullOnce={onPullConnectMove}
      onOpenImageImport={onOpenImageImport}
    />
  );
};
