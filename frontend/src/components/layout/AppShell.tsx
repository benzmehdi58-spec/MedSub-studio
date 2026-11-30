import React from "react";
import "../../styles/timeline.css";
import "../../styles/preview.css";

export interface AppShellProps {
  topBarSlot?: React.ReactNode;
  sequenceTabsSlot?: React.ReactNode;
  leftPanelSlot?: React.ReactNode;
  previewSlot?: React.ReactNode;
  timelineSlot?: React.ReactNode;
  inspectorSlot?: React.ReactNode;
  statusBarSlot?: React.ReactNode;
  modalsSlot?: React.ReactNode;
  workspaceStyle?: React.CSSProperties;
  className?: string;
}

/**
 * Pure slot-driven workspace shell separating chrome, preview, timeline, inspector, and modals.
 */
export const AppShell: React.FC<AppShellProps> = ({
  topBarSlot,
  sequenceTabsSlot,
  leftPanelSlot,
  previewSlot,
  timelineSlot,
  inspectorSlot,
  statusBarSlot,
  modalsSlot,
  workspaceStyle,
  className,
}) => {
  const workspaceClass = leftPanelSlot
    ? "workspace has-left-panel"
    : "workspace no-left-panel";

  return (
    <div className={`nle-app-shell ${className ?? ""}`.trim()}>
      {topBarSlot}
      <main className={workspaceClass} style={workspaceStyle}>
        {leftPanelSlot}
        <section className="editor-panel">
          {sequenceTabsSlot}
          {previewSlot}
          {timelineSlot}
        </section>
        {inspectorSlot}
      </main>
      {statusBarSlot}
      {modalsSlot}
    </div>
  );
};

export default AppShell;
