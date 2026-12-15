import { useMemo, useState } from 'react';
import rawDatasets from './data/workbench_datasets.json';
import { ControlStrip } from './components/ControlStrip';
import { WorkbenchHeader, type WorkbenchTab } from './components/WorkbenchHeader';
import { RunTraceView } from './components/RunTraceView';
import { AuditView } from './components/AuditView';
import { BenchmarkView } from './components/BenchmarkView';
import { ExportView } from './components/ExportView';
import { parseRawCsv, parseUploadedFileToRawCsv } from './prep/ingestion';
import { runPrepAgent } from './prep/engine';
import type { ArchMode, StrategyMode, TaskType, WorkbenchDataset } from './prep/types';

const INITIAL_DATASETS = rawDatasets as WorkbenchDataset[];

export default function App() {
  const [datasets, setDatasets] = useState<WorkbenchDataset[]>(INITIAL_DATASETS);
  const [selectedId, setSelectedId] = useState<string>(INITIAL_DATASETS[0].id);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('trace');
  const [architecture, setArchitecture] = useState<ArchMode>('iterative');
  const [strategy, setStrategy] = useState<StrategyMode>('robust_indicator');
  const [targetCol, setTargetCol] = useState<string>(INITIAL_DATASETS[0].targetCol);
  const [taskType, setTaskType] = useState<TaskType>(INITIAL_DATASETS[0].taskType);
  const [runNonce, setRunNonce] = useState<number>(0);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.id === selectedId) ?? datasets[0],
    [datasets, selectedId]
  );

  const availableHeaders = useMemo(() => {
    const parsed = parseRawCsv(
      activeDataset.rawCsv,
      activeDataset.defaultDelimiter || ',',
      activeDataset.defaultHeaderRow || 0
    );
    return parsed.headers.filter((h) => h && !h.startsWith('#') && !h.startsWith('Unnamed:'));
  }, [activeDataset]);

  const result = useMemo(() => {
    const dsWithOverrides: WorkbenchDataset = {
      ...activeDataset,
      targetCol,
      taskType,
    };
    return runPrepAgent(dsWithOverrides, architecture, strategy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDataset, architecture, strategy, targetCol, taskType, runNonce]);

  const handleSelectDataset = (id: string) => {
    const ds = datasets.find((d) => d.id === id);
    if (!ds) return;
    setSelectedId(id);
    setTargetCol(ds.targetCol);
    setTaskType(ds.taskType);
  };

  const handleUploadFile = async (file: File) => {
    const { rawCsv, encodingNote, columns } = await parseUploadedFileToRawCsv(file);
    const guessedTarget = columns[columns.length - 1] ?? 'target';
    const newDs: WorkbenchDataset = {
      id: `upload_${Date.now()}`,
      name: `${file.name} (${encodingNote})`,
      group: 'custom',
      taskType: 'classification',
      targetCol: guessedTarget,
      defaultDelimiter: ',',
      defaultHeaderRow: 0,
      summary: `本地上传数据 (${file.name}, 解码方式=${encodingNote})；如目标列或任务类型不同，请在控制栏调整后点击运行。`,
      rawCsv,
    };
    setDatasets((prev) => [newDs, ...prev]);
    setSelectedId(newDs.id);
    setTargetCol(guessedTarget);
    setTaskType('classification');
    setActiveTab('trace');
  };

  return (
    <div className="app-shell">
      <WorkbenchHeader
        activeTab={activeTab}
        onTabChange={setActiveTab}
        datasets={datasets}
        selectedDatasetId={selectedId}
        onSelectDataset={handleSelectDataset}
        onUploadFile={(f) => {
          void handleUploadFile(f);
        }}
      />

      <main className="main-stage">
        <ControlStrip
          dataset={activeDataset}
          architecture={architecture}
          strategy={strategy}
          targetCol={targetCol}
          taskType={taskType}
          availableHeaders={availableHeaders}
          onChangeArchitecture={setArchitecture}
          onChangeStrategy={setStrategy}
          onChangeTargetCol={setTargetCol}
          onChangeTaskType={setTaskType}
          onRun={() => setRunNonce((n) => n + 1)}
        />

        {activeTab === 'trace' && <RunTraceView result={result} />}
        {activeTab === 'audit' && <AuditView result={result} />}
        {activeTab === 'benchmark' && <BenchmarkView activeDataset={activeDataset} />}
        {activeTab === 'export' && <ExportView result={result} />}
      </main>
    </div>
  );
}
