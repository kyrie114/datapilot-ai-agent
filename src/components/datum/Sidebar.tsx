import type { MetaBundle } from '../../datum/types';

interface SidebarProps {
  collapsed: boolean;
  meta: MetaBundle | null;
  onCollapse: () => void;
  onNewChat: () => void;
  onSelectSnapshot: (ver: string) => void;
  onOpenSettings: () => void;
}

export function DatumPrismMark({ size = 18 }: { size?: number }) {
  return (
    <span className="datum-letter-badge" style={{ width: size + 4, height: size + 4, fontSize: Math.round(size * 0.88) }} aria-hidden="true">
      d<span>.</span>
    </span>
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
          <div className="brand-mark" aria-hidden="true">
            d<span>.</span>
          </div>
          <div>
            <div>Datum</div>
            <small>DATA FIELDNOTES</small>
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onCollapse} aria-label="收起侧边栏">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="9" y1="4" x2="9" y2="20" />
          </svg>
        </button>
      </div>

      <p className="sidebar-intro">一份面向任意表格的防泄露数据预处理工作台。</p>

      <div className="sidebar-section">开始使用</div>
      <div className="sidebar-action">
        <button type="button" className="nav-item nav-item--action" onClick={onNewChat}>
          <span className="nav-icon">+</span>
          <span>新对话</span>
          <span className="nav-tag">重置</span>
        </button>
      </div>

      <div className="sidebar-section">版本快照</div>
      <div className="sidebar-scroll">
        {!meta ? (
          <div className="sidebar-empty">暂无快照记录</div>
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
        <div className="sidebar-note">
          <span className="mini-spark" aria-hidden="true">✳</span>
          <p>表格千变万化。清洗有迹可循。</p>
        </div>
        <button type="button" className="btn-settings" onClick={onOpenSettings}>
          <span className="settings-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>设置与策略</span>
          </span>
          <span className="nav-tag">{meta ? (meta.splitMode === 'full_table' ? '整表' : '75/25') : '通用'}</span>
        </button>
      </div>
    </aside>
  );
}
