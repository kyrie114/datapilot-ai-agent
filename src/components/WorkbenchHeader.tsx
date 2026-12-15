import { useRef } from 'react';
import {
  Activity,
  BarChart3,
  Download,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { WorkbenchDataset } from '../prep/types';

export type WorkbenchTab = 'trace' | 'audit' | 'benchmark' | 'export';

interface WorkbenchHeaderProps {
  activeTab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
  datasets: WorkbenchDataset[];
  selectedDatasetId: string;
  onSelectDataset: (id: string) => void;
  onUploadFile: (file: File) => void;
}

export function WorkbenchHeader({
  activeTab,
  onTabChange,
  datasets,
  selectedDatasetId,
  onSelectDataset,
  onUploadFile,
}: WorkbenchHeaderProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const devList = datasets.filter((d) => d.group === 'dev');
  const holdoutList = datasets.filter((d) => d.group === 'holdout');
  const customList = datasets.filter((d) => d.group === 'custom');

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Sparkles size={17} />
          </div>
          <div>
            <h1 className="brand-title">CleanPilot PrepAgent</h1>
            <p className="brand-sub">面向表格 ML 的防泄露数据预处理智能体 · 纯静态自修复版</p>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="主工作区导航">
          <button
            type="button"
            className={`nav-tab ${activeTab === 'trace' ? 'active' : ''}`}
            onClick={() => onTabChange('trace')}
          >
            <Activity size={14} />
            运行与修复轨迹
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === 'audit' ? 'active' : ''}`}
            onClick={() => onTabChange('audit')}
          >
            <ShieldCheck size={14} />
            泄露与分布审计
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === 'benchmark' ? 'active' : ''}`}
            onClick={() => onTabChange('benchmark')}
          >
            <BarChart3 size={14} />
            实验对比 (A/B)
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === 'export' ? 'active' : ''}`}
            onClick={() => onTabChange('export')}
          >
            <Download size={14} />
            导出与脚本
          </button>
        </nav>

        <div className="topbar-actions">
          <select
            aria-label="选择评测或示例数据集"
            className="select-input"
            value={selectedDatasetId}
            onChange={(e) => onSelectDataset(e.target.value)}
            style={{ maxWidth: 270 }}
          >
            {devList.length > 0 && (
              <optgroup label="开发基准集 (Dev)">
                {devList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
            {holdoutList.length > 0 && (
              <optgroup label="未见挑战集 (Holdout · 测自修复)">
                {holdoutList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
            {customList.length > 0 && (
              <optgroup label="本地上传">
                {customList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls,.txt"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadFile(file);
              e.target.value = '';
            }}
          />

          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            <Upload size={14} />
            上传 CSV / XLSX
          </button>
        </div>
      </div>
    </header>
  );
}
