import type { MetaBundle } from '../../datum/types';

interface SidebarProps {
  collapsed: boolean;
  meta: MetaBundle | null;
  onCollapse: () => void;
  onNewChat: () => void;
  onSelectSnapshot: (ver: string) => void;
  onOpenSettings: () => void;
}

export function DatumGridMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="datum-grid-mark"
    >
      <rect x="2" y="2" width="7" height="7" rx="1.5" fill="currentColor" />
      <rect x="11" y="2" width="7" height="7" rx="1.5" fill="#0047FF" />
      <rect x="2" y="11" width="7" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="11" width="7" height="7" rx="1.5" fill="currentColor" />
    </svg>
  );
}

export function DatumPrismMark({ size = 18 }: { size?: number }) {
  return <DatumGridMark size={size} />;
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
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`} aria-label="侧边栏">
      <div className="sidebar-top">
        <div className="brand">
          <DatumGridMark size={18} />
          <span className="brand-name">Datum</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onCollapse}
          aria-label="收起侧边栏"
          title="收起侧边栏"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <line x1="9" y1="4" x2="9" y2="20" />
          </svg>
        </button>
      </div>

      <div className="sidebar-action-bar">
        <button type="button" className="nav-action-btn" onClick={onNewChat}>
          <span>+</span>
          <span>新建会话</span>
        </button>
      </div>

      <div className="sidebar-section-header">
        <span>版本</span>
      </div>

      <div className="sidebar-scroll">
        {!meta ? (
          <div className="sidebar-empty">暂无记录</div>
        ) : (
          <div className="snapshot-list">
            {meta.snapshots.map((s, idx) => {
              const isActive = idx === meta.currentIdx;
              return (
                <button
                  key={s.ver}
                  type="button"
                  aria-current={isActive ? 'step' : undefined}
                  className={`snap-item ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectSnapshot(s.ver)}
                >
                  <div className="snap-top">
                    <span className="snap-title">{s.title}</span>
                    <span className="snap-ver mono">{s.ver}</span>
                  </div>
                  <div className="snap-meta mono">
                    {s.shape[0]}×{s.shape[1]}
                    {s.changedCells > 0 ? ` · ${s.changedCells} 处变更` : ''}
                  </div>
                </button>
              );
            })}
          </div>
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
          <span className="nav-tag mono">
            {meta ? (meta.splitMode === 'full_table' ? '整表' : '75/25') : '75/25'}
          </span>
        </button>
      </div>
    </aside>
  );
}
