import React from 'react';
import { ShieldAlert, ExternalLink } from 'lucide-react';
import type { WorkspaceReconnectCardState } from '../types/soul';

interface WorkspaceReconnectCardProps {
  card: WorkspaceReconnectCardState;
  onReconnect: (missingScopes: string[]) => void;
}

export const WorkspaceReconnectCard: React.FC<WorkspaceReconnectCardProps> = ({
  card,
  onReconnect,
}) => {
  return (
    <div className="w-full rounded-xl border border-amber-500/30 bg-[#0B0C10] px-3.5 py-3 text-[#E4E6EF] shadow-md">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-amber-300">
            {card.serviceLabel} Access Needed
          </div>
          <p className="mt-1 text-[11px] text-[#A0A5B8]">
            Additional Google Workspace permissions are required to use {card.serviceLabel} tools.
          </p>
          {card.missingScopes.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {card.missingScopes.map((scope) => (
                <span
                  key={scope}
                  className="rounded border border-[#272730] bg-[#14151C] px-1.5 py-0.5 text-[10px] font-mono text-[#9898A6]"
                >
                  {scope.replace('https://www.googleapis.com/auth/', '')}
                </span>
              ))}
            </div>
          )}
          <div className="mt-2.5">
            <button
              type="button"
              onClick={() => onReconnect(card.missingScopes)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#4F46E5] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#4338CA] transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Grant Access / Reconnect Google Workspace
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
