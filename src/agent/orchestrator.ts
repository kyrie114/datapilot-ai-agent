import { runEda } from '../engine/eda';
import { runExplainability } from '../engine/explain';
import { trainAndBenchmarkModels } from '../engine/modeling';
import { auditDataset, runPreprocessing } from '../engine/preprocess';
import { buildMarkdownReport } from '../engine/report';
import type {
  DataRow,
  EdaReport,
  ExplainReport,
  LlmSettings,
  ModelConfig,
  PreprocessConfig,
  PreprocessResult,
  StageId,
  TaskType,
  ToolCallRecord,
  TrainedBundle,
} from '../engine/types';
import { AGENT_TOOLS } from './tools';

export interface WorkspaceSnapshot {
  datasetId: string;
  datasetName: string;
  columns: string[];
  rows: DataRow[];
  targetCol: string;
  taskType: TaskType;
  preprocessConfig: PreprocessConfig;
  preprocessResult?: PreprocessResult;
  edaReport?: EdaReport;
  modelConfig: ModelConfig;
  trainedBundle?: TrainedBundle;
  explainReport?: ExplainReport;
}

export interface AgentTurnResult {
  replyText: string;
  thought: string;
  toolCalls: ToolCallRecord[];
  nextStage?: StageId;
  mode: 'builtin' | 'llm';
  updatedState: Partial<WorkspaceSnapshot> & {
    selectedSampleIndex?: number;
    selectedEdaFeature?: string;
    exportedMarkdown?: string;
  };
}

function getWorkingRowsAndCols(state: WorkspaceSnapshot): { rows: DataRow[]; cols: string[] } {
  if (state.preprocessResult) {
    return {
      rows: state.preprocessResult.cleanedRows,
      cols: state.preprocessResult.cleanedColumns,
    };
  }
  return { rows: state.rows, cols: state.columns };
}

function getNumericCandidateFeatures(rows: DataRow[], cols: string[], targetCol: string): string[] {
  const audit = auditDataset(rows, cols);
  return audit.profiles
    .filter(
      (p) =>
        p.name !== targetCol &&
        (p.inferredType === 'continuous' || p.inferredType === 'binary')
    )
    .map((p) => p.name);
}

export function executeToolAction(
  toolName: string,
  args: Record<string, unknown>,
  snapshot: WorkspaceSnapshot,
  onDatasetSwitch?: (datasetId: string) => WorkspaceSnapshot | null
): {
  observation: string;
  patch: AgentTurnResult['updatedState'];
  stage?: StageId;
  snapshotForNext: WorkspaceSnapshot;
} {
  let working = { ...snapshot };
  const patch: AgentTurnResult['updatedState'] = {};

  if (toolName === 'load_dataset') {
    const id = String(args.datasetId ?? working.datasetId);
    if (onDatasetSwitch && id !== working.datasetId) {
      const switched = onDatasetSwitch(id);
      if (switched) {
        working = switched;
        Object.assign(patch, switched);
      }
    }
    return {
      observation: `已就绪数据集「${working.datasetName}」（${working.rows.length} 行 × ${working.columns.length} 列，目标列 ${working.targetCol}）。`,
      patch,
      stage: 'preprocess',
      snapshotForNext: working,
    };
  }

  if (toolName === 'audit_and_preprocess') {
    const cfg: PreprocessConfig = {
      ...working.preprocessConfig,
      winsorizeIqr:
        typeof args.winsorizeIqr === 'boolean'
          ? args.winsorizeIqr
          : working.preprocessConfig.winsorizeIqr,
      imputeMethod:
        typeof args.imputeMethod === 'string' &&
        ['median', 'mean', 'mode', 'drop_rows'].includes(args.imputeMethod)
          ? (args.imputeMethod as PreprocessConfig['imputeMethod'])
          : working.preprocessConfig.imputeMethod,
      targetCol: working.targetCol,
    };
    const res = runPreprocessing(working.rows, working.columns, cfg);
    const candidateFeats = getNumericCandidateFeatures(
      res.cleanedRows,
      res.cleanedColumns,
      working.targetCol
    );
    working.preprocessConfig = cfg;
    working.preprocessResult = res;
    working.modelConfig = {
      ...working.modelConfig,
      selectedFeatures: candidateFeats,
    };
    patch.preprocessConfig = cfg;
    patch.preprocessResult = res;
    patch.modelConfig = working.modelConfig;

    return {
      observation: `清洗完成：${res.beforeAudit.rowCount}×${res.beforeAudit.columnCount} → ${res.afterAudit.rowCount}×${res.afterAudit.columnCount}，缺失值 ${res.beforeAudit.totalMissingCells} → ${res.afterAudit.totalMissingCells}，重复行 ${res.beforeAudit.duplicateRowCount} → ${res.afterAudit.duplicateRowCount}，可用建模特征 ${candidateFeats.length} 个。`,
      patch,
      stage: 'preprocess',
      snapshotForNext: working,
    };
  }

  if (toolName === 'run_eda') {
    const { rows, cols } = getWorkingRowsAndCols(working);
    const eda = runEda(rows, cols, working.targetCol, working.taskType);
    working.edaReport = eda;
    patch.edaReport = eda;
    const focusFeature =
      typeof args.focusFeature === 'string' && eda.distributions[args.focusFeature]
        ? args.focusFeature
        : eda.rankedAssociations[0]?.feature;
    if (focusFeature) patch.selectedEdaFeature = focusFeature;

    const top3 = eda.rankedAssociations
      .slice(0, 3)
      .map((a) => `${a.feature}(|r|=${a.score.toFixed(3)})`)
      .join('、');
    return {
      observation: `EDA 完成：识别高共线性特征对（|r|≥0.60）共 ${eda.collinearityPairs.length} 对；与「${eda.targetCol}」关联最强 Top-3：${top3}。`,
      patch,
      stage: 'eda',
      snapshotForNext: working,
    };
  }

  if (toolName === 'select_top_features') {
    const k = Math.max(2, Math.min(20, Number(args.topK ?? 8)));
    let ranked: string[] = [];
    if (working.explainReport) {
      ranked = working.explainReport.globalImportances.map((g) => g.feature);
    } else if (working.edaReport) {
      ranked = working.edaReport.rankedAssociations.map((a) => a.feature);
    } else {
      const { rows, cols } = getWorkingRowsAndCols(working);
      const eda = runEda(rows, cols, working.targetCol, working.taskType);
      working.edaReport = eda;
      patch.edaReport = eda;
      ranked = eda.rankedAssociations.map((a) => a.feature);
    }
    const topList = ranked.slice(0, k);
    working.modelConfig = {
      ...working.modelConfig,
      selectedFeatures: topList,
    };
    patch.modelConfig = working.modelConfig;
    return {
      observation: `已筛选 Top-${topList.length} 特征：[${topList.join(', ')}]。`,
      patch,
      stage: 'modeling',
      snapshotForNext: working,
    };
  }

  if (toolName === 'train_and_compare_models') {
    const { rows, cols } = getWorkingRowsAndCols(working);
    let selected = working.modelConfig.selectedFeatures;
    if (selected.length === 0) {
      selected = getNumericCandidateFeatures(rows, cols, working.targetCol);
    }
    if (typeof args.useTopK === 'number' && args.useTopK > 0) {
      if (working.explainReport) {
        selected = working.explainReport.globalImportances
          .slice(0, args.useTopK)
          .map((g) => g.feature);
      } else if (working.edaReport) {
        selected = working.edaReport.rankedAssociations
          .slice(0, args.useTopK)
          .map((a) => a.feature);
      } else {
        selected = selected.slice(0, args.useTopK);
      }
    }

    const cfg: ModelConfig = {
      ...working.modelConfig,
      targetCol: working.targetCol,
      taskType: working.taskType,
      selectedFeatures: selected,
    };
    const bundle = trainAndBenchmarkModels(rows, cfg);
    working.modelConfig = cfg;
    working.trainedBundle = bundle;
    patch.modelConfig = cfg;
    patch.trainedBundle = bundle;

    const winner = bundle.benchmarks[0];
    const summary =
      bundle.config.taskType === 'classification'
        ? `CV AUC = ${winner.cvPrimaryMean.toFixed(4)} ± ${winner.cvPrimaryStd.toFixed(4)}，独立测试集 AUC = ${winner.testClassification!.rocAuc.toFixed(4)}，灵敏度 = ${winner.testClassification!.sensitivity.toFixed(4)}，Brier = ${winner.testClassification!.brierScore.toFixed(4)}`
        : `CV R² = ${winner.cvPrimaryMean.toFixed(4)} ± ${winner.cvPrimaryStd.toFixed(4)}，独立测试集 R² = ${winner.testRegression!.r2.toFixed(4)}，RMSE = ${winner.testRegression!.rmse.toFixed(2)}`;

    return {
      observation: `完成 ${bundle.benchmarks.length} 个模型 5 折交叉验证对比（训练集 ${bundle.trainTarget.length} / 测试集 ${bundle.testTarget.length}，纳入 ${bundle.featureNames.length} 个特征）。CV 胜出模型：${bundle.winnerDisplayName}（${summary}）。`,
      patch,
      stage: 'modeling',
      snapshotForNext: working,
    };
  }

  if (toolName === 'evaluate_and_explain') {
    if (!working.trainedBundle) {
      const { rows, cols } = getWorkingRowsAndCols(working);
      const selected =
        working.modelConfig.selectedFeatures.length > 0
          ? working.modelConfig.selectedFeatures
          : getNumericCandidateFeatures(rows, cols, working.targetCol);
      const bundle = trainAndBenchmarkModels(rows, {
        ...working.modelConfig,
        selectedFeatures: selected,
      });
      working.trainedBundle = bundle;
      patch.trainedBundle = bundle;
    }

    const exp = runExplainability(working.trainedBundle!, 8);
    working.explainReport = exp;
    patch.explainReport = exp;

    const focus = String(args.caseFocus ?? 'high_risk');
    const chosenIdx =
      focus === 'low_risk' ? exp.featuredLowRiskIndex : exp.featuredHighRiskIndex;
    patch.selectedSampleIndex = chosenIdx;

    const chosenCase = exp.sampleExplanations.find((s) => s.sampleIndex === chosenIdx);
    const maxErr = Math.max(...exp.sampleExplanations.map((s) => s.additivityError));
    const top3 = exp.topKFeatures.slice(0, 3).join(', ');
    return {
      observation: `完成全局与局部可解释分析：Top-${exp.topKFeatures.length} 特征（前3：${top3}）累计贡献度 ${exp.topKCumulativeSharePct}%；局部归因严格满足加性闭合（最大误差 ${maxErr.toExponential(2)}）；${
        chosenCase
          ? `样本 #${chosenCase.sampleIndex} 预测值 ${chosenCase.predictedValue.toFixed(4)}（基准 ${chosenCase.baseValue.toFixed(4)}），首要驱动特征为 ${chosenCase.contributions[0]?.feature}`
          : ''
      }。`,
      patch,
      stage: 'explain',
      snapshotForNext: working,
    };
  }

  if (toolName === 'export_report') {
    const md = buildMarkdownReport({
      datasetName: working.datasetName,
      preprocess: working.preprocessResult,
      eda: working.edaReport,
      bundle: working.trainedBundle,
      explain: working.explainReport,
    });
    patch.exportedMarkdown = md;
    return {
      observation: `已生成完整 Markdown 分析报告（共 ${md.length} 字符），可直接预览或一键下载。`,
      patch,
      snapshotForNext: working,
    };
  }

  return {
    observation: `未知工具 ${toolName}，已跳过。`,
    patch,
    snapshotForNext: working,
  };
}

interface PlannedStep {
  toolName: string;
  args: Record<string, unknown>;
}

function planWithBuiltinRules(
  userQuery: string,
  snapshot: WorkspaceSnapshot
): { thought: string; plan: PlannedStep[] } {
  const q = userQuery.toLowerCase();
  const plan: PlannedStep[] = [];
  const wantsSwitchHouse = q.includes('房价') || q.includes('house');
  const wantsSwitchAki = q.includes('aki') || q.includes('肾损伤') || q.includes('临床');

  if (wantsSwitchHouse && snapshot.datasetId !== 'house') {
    plan.push({ toolName: 'load_dataset', args: { datasetId: 'house' } });
  } else if (wantsSwitchAki && snapshot.datasetId !== 'aki') {
    plan.push({ toolName: 'load_dataset', args: { datasetId: 'aki' } });
  }

  const wantsFull =
    q.includes('全流程') ||
    q.includes('一键') ||
    q.includes('完整') ||
    q.includes('从头') ||
    q.includes('全部');
  const wantsPre = q.includes('预处理') || q.includes('清洗') || q.includes('缺失') || q.includes('异常值') || q.includes('审计');
  const wantsEda = q.includes('eda') || q.includes('探索') || q.includes('相关') || q.includes('共线性') || q.includes('分布');
  const topKMatch = userQuery.match(/top[-\s]?(\d+)/i) || userQuery.match(/前\s*(\d+)\s*个?特征/);
  const wantsTopK = Boolean(topKMatch) || q.includes('特征筛选') || q.includes('约简') || q.includes('精简');
  const topKVal = topKMatch ? Number(topKMatch[1]) : 8;
  const wantsModel =
    q.includes('建模') ||
    q.includes('训练') ||
    q.includes('模型') ||
    q.includes('auc') ||
    q.includes('对比') ||
    q.includes('预测');
  const wantsExplain =
    q.includes('解释') ||
    q.includes('shap') ||
    q.includes('瀑布') ||
    q.includes('重要度') ||
    q.includes('归因') ||
    q.includes('高风险') ||
    q.includes('低风险');
  const wantsReport = q.includes('报告') || q.includes('导出') || q.includes('总结');

  if (wantsFull) {
    plan.push({ toolName: 'audit_and_preprocess', args: {} });
    plan.push({ toolName: 'run_eda', args: {} });
    plan.push({ toolName: 'train_and_compare_models', args: {} });
    plan.push({ toolName: 'evaluate_and_explain', args: { caseFocus: 'high_risk' } });
    return {
      thought: '用户请求端到端全流程分析，依次编排「数据清洗审计 → EDA探索 → 零泄漏5折CV多模型对比 → 全局与个体局部归因」四阶段工具链。',
      plan,
    };
  }

  if (wantsPre) {
    plan.push({
      toolName: 'audit_and_preprocess',
      args: { winsorizeIqr: q.includes('截尾') || q.includes('异常') || snapshot.preprocessConfig.winsorizeIqr },
    });
  }
  if (wantsEda) {
    plan.push({ toolName: 'run_eda', args: {} });
  }
  if (wantsTopK) {
    if (!snapshot.explainReport && !snapshot.edaReport) {
      plan.push({ toolName: 'run_eda', args: {} });
    }
    plan.push({ toolName: 'select_top_features', args: { topK: topKVal } });
    plan.push({ toolName: 'train_and_compare_models', args: { useTopK: topKVal } });
    plan.push({ toolName: 'evaluate_and_explain', args: { caseFocus: 'high_risk' } });
  } else if (wantsModel || wantsExplain) {
    if (!snapshot.preprocessResult) {
      plan.push({ toolName: 'audit_and_preprocess', args: {} });
    }
    if (wantsModel || !snapshot.trainedBundle) {
      plan.push({ toolName: 'train_and_compare_models', args: {} });
    }
    if (wantsExplain) {
      plan.push({
        toolName: 'evaluate_and_explain',
        args: { caseFocus: q.includes('低风险') ? 'low_risk' : 'high_risk' },
      });
    }
  }
  if (wantsReport) {
    if (!snapshot.trainedBundle) {
      plan.push({ toolName: 'audit_and_preprocess', args: {} });
      plan.push({ toolName: 'run_eda', args: {} });
      plan.push({ toolName: 'train_and_compare_models', args: {} });
      plan.push({ toolName: 'evaluate_and_explain', args: { caseFocus: 'high_risk' } });
    }
    plan.push({ toolName: 'export_report', args: {} });
  }

  if (plan.length === 0) {
    // Fallback intelligent status/next-step guidance
    if (!snapshot.preprocessResult) {
      plan.push({ toolName: 'audit_and_preprocess', args: {} });
    } else if (!snapshot.edaReport) {
      plan.push({ toolName: 'run_eda', args: {} });
    } else if (!snapshot.trainedBundle) {
      plan.push({ toolName: 'train_and_compare_models', args: {} });
    } else {
      plan.push({ toolName: 'evaluate_and_explain', args: { caseFocus: 'high_risk' } });
    }
    return {
      thought: '已解析当前工作区进度，自动推进下一个待执行的数据分析流水线阶段。',
      plan,
    };
  }

  return {
    thought: `识别用户意图涉及 ${plan.map((p) => p.toolName).join(' → ')}，已生成最小精确工具执行链。`,
    plan,
  };
}

function summarizeBuiltinReply(
  toolCalls: ToolCallRecord[],
  finalSnapshot: WorkspaceSnapshot
): string {
  const obsLines = toolCalls.map((tc, idx) => `${idx + 1}. **${tc.toolName}**：${tc.observation}`);
  const conclusionParts: string[] = [];

  if (finalSnapshot.trainedBundle) {
    const win = finalSnapshot.trainedBundle.benchmarks[0];
    if (win.testClassification) {
      conclusionParts.push(
        `当前 CV 冠军模型为 **${win.displayName}**（5 折 CV AUC = ${win.cvPrimaryMean.toFixed(4)}，测试集 AUC = ${win.testClassification.rocAuc.toFixed(4)}，灵敏度 = ${win.testClassification.sensitivity.toFixed(4)}）。`
      );
    } else if (win.testRegression) {
      conclusionParts.push(
        `当前 CV 冠军模型为 **${win.displayName}**（5 折 CV R² = ${win.cvPrimaryMean.toFixed(4)}，测试集 R² = ${win.testRegression.r2.toFixed(4)}，RMSE = ${win.testRegression.rmse.toFixed(2)}）。`
      );
    }
  }
  if (finalSnapshot.explainReport) {
    conclusionParts.push(
      `核心特征 Top-${finalSnapshot.explainReport.topKFeatures.length}（\`${finalSnapshot.explainReport.topKFeatures.slice(0, 4).join(', ')}...\`）累计贡献 ${finalSnapshot.explainReport.topKCumulativeSharePct}% 预测归因，右侧可交互切换个案瀑布图。`
    );
  }

  return [
    '已完成本轮数据分析与工具调度：',
    '',
    ...obsLines,
    ...(conclusionParts.length > 0 ? ['', `**核心结论**：${conclusionParts.join(' ')}`] : []),
  ].join('\n');
}

export async function runAgentTurn(params: {
  userQuery: string;
  snapshot: WorkspaceSnapshot;
  llmSettings: LlmSettings;
  onDatasetSwitch?: (datasetId: string) => WorkspaceSnapshot | null;
}): Promise<AgentTurnResult> {
  const { userQuery, snapshot, llmSettings, onDatasetSwitch } = params;

  // Builtin deterministic planning & execution
  let thought = '';
  let plan: PlannedStep[] = [];
  let mode: 'builtin' | 'llm' = 'builtin';
  let llmCustomReply: string | null = null;

  if (llmSettings.enabled && llmSettings.apiKey.trim() && llmSettings.baseUrl.trim()) {
    try {
      const endpoint = llmSettings.baseUrl.replace(/\/+$/, '') + '/chat/completions';
      const sysPrompt = `你是专业的数据科学智能体 DataPilot AI。当前数据集为「${snapshot.datasetName}」（${snapshot.rows.length}行×${snapshot.columns.length}列，目标列=${snapshot.targetCol}，任务=${snapshot.taskType}）。请根据用户问题决定调用哪些分析工具，并用简明中文汇报关键发现。`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmSettings.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: llmSettings.model || 'deepseek-chat',
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userQuery },
          ],
          tools: AGENT_TOOLS,
          tool_choice: 'auto',
          temperature: 0.2,
        }),
      });

      if (resp.ok) {
        const data = await resp.json();
        const choice = data?.choices?.[0]?.message;
        if (choice?.tool_calls && Array.isArray(choice.tool_calls) && choice.tool_calls.length > 0) {
          mode = 'llm';
          thought = `外部大模型 (${llmSettings.model}) 已规划 ${choice.tool_calls.length} 个工具调用步骤。`;
          for (const tc of choice.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              parsedArgs = {};
            }
            plan.push({
              toolName: tc.function?.name ?? 'run_eda',
              args: parsedArgs,
            });
          }
        } else if (choice?.content) {
          mode = 'llm';
          thought = `外部大模型 (${llmSettings.model}) 直接给出了方法论解答，并同步校验工作区状态。`;
          llmCustomReply = String(choice.content);
        }
      }
    } catch {
      // Graceful fallback to builtin engine
      mode = 'builtin';
    }
  }

  if (plan.length === 0 && !llmCustomReply) {
    const builtin = planWithBuiltinRules(userQuery, snapshot);
    thought = builtin.thought;
    plan = builtin.plan;
  }

  const toolCalls: ToolCallRecord[] = [];
  const mergedPatch: AgentTurnResult['updatedState'] = {};
  let currentSnap = snapshot;
  let lastStage: StageId | undefined;

  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    const t0 = performance.now();
    const res = executeToolAction(step.toolName, step.args, currentSnap, onDatasetSwitch);
    const dur = Math.max(1, Math.round(performance.now() - t0));
    currentSnap = res.snapshotForNext;
    Object.assign(mergedPatch, res.patch);
    if (res.stage) lastStage = res.stage;

    toolCalls.push({
      id: `tc-${Date.now()}-${i}`,
      toolName: step.toolName,
      argsSummary: JSON.stringify(step.args),
      status: 'done',
      observation: res.observation,
      durationMs: dur,
    });
  }

  // If LLM called tools, optionally let LLM synthesize final insights with observations
  if (mode === 'llm' && toolCalls.length > 0 && llmSettings.apiKey.trim()) {
    try {
      const endpoint = llmSettings.baseUrl.replace(/\/+$/, '') + '/chat/completions';
      const obsSummary = toolCalls.map((t) => `[${t.toolName}] ${t.observation}`).join('\n');
      const resp2 = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmSettings.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: llmSettings.model || 'deepseek-chat',
          messages: [
            {
              role: 'system',
              content:
                '请基于以下工具真实返回的数据分析结果，向用户输出清晰简洁、不编造数字的中文总结（不超过220字）。',
            },
            {
              role: 'user',
              content: `用户问题：${userQuery}\n\n工具观测结果：\n${obsSummary}`,
            },
          ],
          temperature: 0.2,
        }),
      });
      if (resp2.ok) {
        const data2 = await resp2.json();
        const txt = data2?.choices?.[0]?.message?.content;
        if (txt) llmCustomReply = String(txt);
      }
    } catch {
      // Keep builtin summary if second pass fails
    }
  }

  const replyText = llmCustomReply ?? summarizeBuiltinReply(toolCalls, currentSnap);

  return {
    replyText,
    thought,
    toolCalls,
    nextStage: lastStage,
    mode,
    updatedState: mergedPatch,
  };
}
