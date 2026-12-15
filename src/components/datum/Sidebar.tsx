import type { MetaBundle } from '../../datum/types';

interface SidebarProps {
  collapsed: boolean;
  meta: MetaBundle | null;
  onCollapse: () => void;
  onNewChat: () => void;
  onSelectSnapshot: (ver: string) => void;
  onOpenSettings: () => void;
}

export function DatumPrismMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3L20.5 7.8L12 12.6L3.5 7.8L12 3Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M4.5 12.2L12 16.5L19.5 12.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.8 16.4L12 19.4L17.2 16.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Sidebar({
  collapsed,
  meta,
  onCollapse,
  onNewChat,
  onSelectSnapshot,
  onOpenSettings,
}: SidebarProps) {
  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-top">
        <div className="brand">
          <span className="brand-mark">
            <DatumPrismMark size={22} />
          </span>
          <span>Datum</span>
        </div>
        <button type="button" className="icon-btn" onClick={onCollapse} aria-label="收起侧边栏">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="9" y1="4" x2="9" y2="20" />
          </svg>
        </button>
      </div>

      <div className="sidebar-action">
        <button type="button" className="btn-new-chat" onClick={onNewChat}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          <span>新对话</span>
        </button>
      </div>

      <div className="sidebar-section">版本</div>
      <div className="sidebar-scroll">
        {!meta ? (
          <div className="sidebar-empty">暂无记录</div>
        ) : (
          meta.snapshots.map((s, idx) => (
            <button
              key={s.ver}
              type="button"
              className={`snap-item ${idx === meta.currentIdx ? 'active' : ''}`}
              onClick={() => onSelectSnapshot(s.ver)}
            >
              <div className="snap-top">
                <span>{s.title}</span>
                <span className="snap-ver">{s.ver}</span>
              </div>
              <div className="snap-meta mono">
                {s.shape[0]}×{s.shape[1]}
                {s.changedCells > 0 ? ` · 变更 ${s.changedCells}` : ''}
              </div>
            </button>
          ))
        )}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="btn-settings" onClick={onOpenSettings}>
          <span className="settings-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>设置</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
