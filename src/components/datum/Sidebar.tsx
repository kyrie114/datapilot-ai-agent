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
      <rect x="1" y="1" width="8" height="8" fill="currentColor" />
      <rect x="11" y="1" width="8" height="8" fill="#0047FF" />
      <rect x="1" y="11" width="8" height="8" stroke="currentColor" strokeWidth="1.5" />
      <rect x="11" y="11" width="8" height="8" fill="currentColor" />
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
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`} aria-label="会话与版本快照导览">
      <div className="sidebar-top">
        <div className="brand">
          <div className="brand-mark-box" aria-hidden="true">
            <DatumGridMark size={18} />
          </div>
          <div className="brand-text">
            <span className="brand-name">DATUM</span>
            <span className="brand-sub mono">PRECISION PREP 02</span>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onCollapse}
          aria-label="收起侧边栏"
          title="收起侧边栏"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square">
            <rect x="3" y="4" width="18" height="16" />
            <line x1="9" y1="4" x2="9" y2="20" />
          </svg>
        </button>
      </div>

      <div className="sidebar-action-bar">
        <button type="button" className="nav-action-btn" onClick={onNewChat}>
          <span className="mono">[ + ]</span>
          <span>新建清洗会话</span>
        </button>
      </div>

      <div className="sidebar-section-header">
        <span className="mono">SNAPSHOT TIMELINE</span>
        <span className="mono">{meta ? `${meta.snapshots.length} VER` : '00 VER'}</span>
      </div>

      <div className="sidebar-scroll">
        {!meta ? (
          <div className="sidebar-empty">
            <div className="mono" style={{ fontSize: 11, marginBottom: 4 }}>NO ACTIVE DATASET</div>
            <div>载入 CSV / Excel 后将按步骤记录 v0–v5 不可变快照。</div>
          </div>
        ) : (
          <div className="snapshot-timeline">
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
                  <span className="snap-rail-dot" aria-hidden="true" />
                  <div className="snap-content">
                    <div className="snap-top">
                      <span className="snap-ver mono">{s.ver}</span>
                      <span className="snap-dims mono">
                        {s.shape[0]}×{s.shape[1]}
                      </span>
                    </div>
                    <div className="snap-title">{s.title}</div>
                    {s.changedCells > 0 && (
                      <div className="snap-delta mono">DELTA {s.changedCells} CELLS</div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        <div className="sidebar-status-box">
          <div className="mono status-kicker">ISOLATION BOUNDARY</div>
          <div className="status-value">
            {meta
              ? meta.splitMode === 'full_table'
                ? 'MODE · 全表直接清洗'
                : 'MODE · 75% TRAIN / 25% TEST'
              : 'fit(Train) -> transform(Test)'}
          </div>
        </div>
        <button type="button" className="btn-settings" onClick={onOpenSettings}>
          <span className="settings-left">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>参数与模型设置</span>
          </span>
          <span className="nav-tag mono">
            {meta ? (meta.splitMode === 'full_table' ? 'FULL' : '75/25') : 'CFG'}
          </span>
        </button>
      </div>
    </aside>
  );
}
