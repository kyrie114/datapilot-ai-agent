import {
  applyStepToSnapshot,
  dropRedundantColumns,
  extractNumericUnits,
  handleOutliers,
  imputeMissing,
  normalizeHeaders,
  removeDuplicates,
  runSmartCleanPipeline,
  standardizeDates,
  standardizeTextAndNulls,
} from '../engine/cleaner';
import { generatePandasScript } from '../engine/codegen';
import type {
  HistorySnapshot,
  LlmSettings,
  ToolCallRecord,
  ViewTab,
} from '../engine/types';
import { CLEANING_TOOLS } from './tools';

export interface AgentRunResult {
  replyText: string;
  thought: string;
  toolCalls: ToolCallRecord[];
  nextHistory: HistorySnapshot[];
  nextCursor: number;
  targetView?: ViewTab;
  mode: 'builtin' | 'llm';
}

function executeSingleCleanTool(
  toolName: string,
  args: Record<string, unknown>,
  history: HistorySnapshot[],
  cursor: number,
  datasetName: string
): {
  observation: string;
  nextHistory: HistorySnapshot[];
  nextCursor: number;
  targetView?: ViewTab;
} {
  const active = history[cursor];
  const baseHist = history.slice(0, cursor + 1);

  if (toolName === 'diagnose_quality') {
    const a = active.audit;
    const topIssues = a.issues.slice(0, 4).map((it) => it.title).join('；');
    return {
      observation:
        a.issues.length > 0
          ? `当前综合质量分 ${a.scores.overall}/100（完整度 ${a.scores.completeness}、一致性 ${a.scores.consistency}、有效性 ${a.scores.validity}）。检出 ${a.issues.length} 类问题：${topIssues}。`
          : `当前综合质量分 ${a.scores.overall}/100，未检出明显脏数据缺陷。`,
      nextHistory: history,
      nextCursor: cursor,
      targetView: 'diagnosis',
    };
  }

  if (toolName === 'undo_last_step') {
    if (cursor <= 0) {
      return {
        observation: '当前已是原始未清洗状态，无可撤销步骤。',
        nextHistory: history,
        nextCursor: cursor,
        targetView: 'pipeline',
      };
    }
    const prevSnap = history[cursor - 1];
    return {
      observation: `已撤销上一步操作，恢复至质量分 ${prevSnap.audit.scores.overall}/100（已执行 ${prevSnap.steps.length} 步）。`,
      nextHistory: history,
      nextCursor: cursor - 1,
      targetView: 'pipeline',
    };
  }

  if (toolName === 'run_smart_clean') {
    const beforeScore = active.audit.scores.overall;
    const { snapshots, executedSteps } = runSmartCleanPipeline(active);
    if (executedSteps.length === 0) {
      return {
        observation: `当前数据集已达到洁净状态（综合质量分 ${beforeScore}/100），无需额外清洗。`,
        nextHistory: history,
        nextCursor: cursor,
        targetView: 'diagnosis',
      };
    }
    const mergedHist = [...baseHist, ...snapshots];
    const finalSnap = mergedHist[mergedHist.length - 1];
    const totalCells = executedSteps.reduce((acc, s) => acc + s.cellsChanged, 0);
    const totalRowsDel = executedSteps.reduce((acc, s) => acc + s.rowsRemoved, 0);
    return {
      observation: `一键智能清洗完成！共串联执行 ${executedSteps.length} 个算子（修正单元格 ${totalCells} 处，剔除重复行 ${totalRowsDel} 条，移除常数列 ${executedSteps.reduce((a, s) => a + s.colsRemoved, 0)} 个），综合质量分由 ${beforeScore} 提升至 ${finalSnap.audit.scores.overall} (+${finalSnap.audit.scores.overall - beforeScore})。`,
      nextHistory: mergedHist,
      nextCursor: mergedHist.length - 1,
      targetView: 'table',
    };
  }

  let res;
  if (toolName === 'normalize_headers') {
    res = normalizeHeaders(active.rows, active.columns);
  } else if (toolName === 'standardize_text_and_nulls') {
    res = standardizeTextAndNulls(active.rows, active.columns);
  } else if (toolName === 'extract_numeric_units') {
    res = extractNumericUnits(active.rows, active.columns);
  } else if (toolName === 'standardize_dates') {
    const deriveYear = args.deriveYear === true || args.deriveYear === 'true';
    res = standardizeDates(active.rows, active.columns, deriveYear);
  } else if (toolName === 'remove_duplicates') {
    res = removeDuplicates(active.rows, active.columns);
  } else if (toolName === 'drop_redundant_columns') {
    const dropId = args.dropId === true || args.dropId === 'true';
    res = dropRedundantColumns(active.rows, active.columns, { dropConstant: true, dropId });
  } else if (toolName === 'impute_missing') {
    const strat = String(args.strategy ?? 'median');
    const validStrat = ['median', 'mean', 'mode', 'drop_rows'].includes(strat)
      ? (strat as 'median' | 'mean' | 'mode' | 'drop_rows')
      : 'median';
    res = imputeMissing(active.rows, active.columns, validStrat);
  } else if (toolName === 'handle_outliers') {
    const meth = String(args.method ?? 'iqr_winsorize');
    const validMeth = ['iqr_winsorize', 'zscore_clip', 'remove_rows'].includes(meth)
      ? (meth as 'iqr_winsorize' | 'zscore_clip' | 'remove_rows')
      : 'iqr_winsorize';
    res = handleOutliers(active.rows, active.columns, validMeth);
  } else {
    // fallback: generate python code view
    const scriptLen = generatePandasScript(datasetName, active.steps).length;
    return {
      observation: `已刷新 Python pandas 清洗脚本（共 ${scriptLen} 字符），可在「流水线与代码」视图一键复制或下载。`,
      nextHistory: history,
      nextCursor: cursor,
      targetView: 'pipeline',
    };
  }

  const nextSnap = applyStepToSnapshot(active, res);
  const nextHist = [...baseHist, nextSnap];
  return {
    observation: `${res.record.summary} 质量分：${active.audit.scores.overall} → ${nextSnap.audit.scores.overall}。`,
    nextHistory: nextHist,
    nextCursor: nextHist.length - 1,
    targetView: res.record.cellsChanged > 0 ? 'table' : 'diagnosis',
  };
}

interface PlanItem {
  toolName: string;
  args: Record<string, unknown>;
}

function planWithRules(query: string): { thought: string; plan: PlanItem[]; preferredView?: ViewTab } {
  const q = query.toLowerCase();

  if (q.includes('撤销') || q.includes('回退') || q.includes('undo')) {
    return {
      thought: '识别撤销请求，将历史快照指针回退一步并保持其余状态可重做。',
      plan: [{ toolName: 'undo_last_step', args: {} }],
      preferredView: 'pipeline',
    };
  }

  if (q.includes('代码') || q.includes('python') || q.includes('pandas') || q.includes('脚本')) {
    return {
      thought: '用户希望查看可复现的 Python pandas 清洗脚本，切换至代码与流水线视图。',
      plan: [{ toolName: 'show_python_script', args: {} }],
      preferredView: 'pipeline',
    };
  }

  if (
    (q.includes('诊断') || q.includes('审计') || q.includes('检查') || q.includes('有什么问题')) &&
    !q.includes('修复') &&
    !q.includes('清洗')
  ) {
    return {
      thought: '执行全表 5 维质量扫描，定位缺失、伪缺失、单位混入、日期与异常值问题。',
      plan: [{ toolName: 'diagnose_quality', args: {} }],
      preferredView: 'diagnosis',
    };
  }

  if (q.includes('一键') || q.includes('智能清洗') || q.includes('全部清洗') || q.includes('全套')) {
    return {
      thought: '用户请求一键全流程清洗，将按依赖顺序自动执行表头→文本/伪缺失→单位→日期→去重→删常数列→填补→IQR截尾。',
      plan: [{ toolName: 'run_smart_clean', args: {} }],
      preferredView: 'table',
    };
  }

  const plan: PlanItem[] = [];
  if (q.includes('表头') || q.includes('列名') || q.includes('拼写')) {
    plan.push({ toolName: 'normalize_headers', args: {} });
  }
  if (q.includes('空格') || q.includes('大小写') || q.includes('伪缺失') || q.includes('na')) {
    plan.push({ toolName: 'standardize_text_and_nulls', args: {} });
  }
  if (q.includes('单位') || q.includes('千分位') || q.includes('mg') || q.includes('转数值') || q.includes('数字')) {
    plan.push({ toolName: 'extract_numeric_units', args: {} });
  }
  if (q.includes('日期') || q.includes('时间')) {
    plan.push({ toolName: 'standardize_dates', args: { deriveYear: q.includes('年份') } });
  }
  if (q.includes('重复') || q.includes('去重')) {
    plan.push({ toolName: 'remove_duplicates', args: {} });
  }
  if (q.includes('常数') || q.includes('冗余') || q.includes('id列')) {
    plan.push({ toolName: 'drop_redundant_columns', args: { dropId: q.includes('id') } });
  }
  if (q.includes('缺失') || q.includes('填补') || q.includes('填充') || q.includes('均值') || q.includes('中位数')) {
    const strategy = q.includes('均值')
      ? 'mean'
      : q.includes('众数')
      ? 'mode'
      : q.includes('删行') || q.includes('删除含缺失')
      ? 'drop_rows'
      : 'median';
    plan.push({ toolName: 'impute_missing', args: { strategy } });
  }
  if (q.includes('异常') || q.includes('离群') || q.includes('截尾') || q.includes('iqr') || q.includes('负值')) {
    const method = q.includes('3σ') || q.includes('zscore')
      ? 'zscore_clip'
      : q.includes('删行')
      ? 'remove_rows'
      : 'iqr_winsorize';
    plan.push({ toolName: 'handle_outliers', args: { method } });
  }

  if (plan.length === 0) {
    plan.push({ toolName: 'run_smart_clean', args: {} });
    return {
      thought: '未匹配到单一窄算子，默认执行智能全套清洗并汇总前后质量分变化。',
      plan,
      preferredView: 'table',
    };
  }

  return {
    thought: `精准识别清洗意图，编排工具链：${plan.map((p) => p.toolName).join(' → ')}。`,
    plan,
  };
}

export async function runCleanAgentTurn(params: {
  userQuery: string;
  history: HistorySnapshot[];
  cursor: number;
  datasetName: string;
  llmSettings: LlmSettings;
}): Promise<AgentRunResult> {
  const { userQuery, history, cursor, datasetName, llmSettings } = params;
  const activeAudit = history[cursor].audit;

  let mode: 'builtin' | 'llm' = 'builtin';
  let thought = '';
  let plan: PlanItem[] = [];
  let preferredView: ViewTab | undefined;
  let llmCustomReply: string | null = null;

  if (llmSettings.enabled && llmSettings.apiKey.trim() && llmSettings.baseUrl.trim()) {
    try {
      const endpoint = llmSettings.baseUrl.replace(/\/+$/, '') + '/chat/completions';
      const issueDesc = activeAudit.issues.map((i) => `- ${i.title}`).join('\n') || '无明显缺陷';
      const sysPrompt = `你是专业数据清洗智能体 CleanPilot AI。当前数据集「${datasetName}」(${activeAudit.rowCount}×${activeAudit.columnCount})，综合质量分 ${activeAudit.scores.overall}/100。\n当前诊断问题：\n${issueDesc}\n请调用合适工具完成清洗，并用简明中文汇报。`;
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
          tools: CLEANING_TOOLS,
          tool_choice: 'auto',
          temperature: 0.15,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        const choice = data?.choices?.[0]?.message;
        if (choice?.tool_calls && Array.isArray(choice.tool_calls) && choice.tool_calls.length > 0) {
          mode = 'llm';
          thought = `外部大模型 (${llmSettings.model}) 规划了 ${choice.tool_calls.length} 步清洗工具调用。`;
          for (const tc of choice.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              parsedArgs = {};
            }
            plan.push({ toolName: tc.function?.name ?? 'diagnose_quality', args: parsedArgs });
          }
        } else if (choice?.content) {
          mode = 'llm';
          thought = `外部大模型 (${llmSettings.model}) 直接回复了清洗建议。`;
          llmCustomReply = String(choice.content);
        }
      }
    } catch {
      mode = 'builtin';
    }
  }

  if (plan.length === 0 && !llmCustomReply) {
    const ruled = planWithRules(userQuery);
    thought = ruled.thought;
    plan = ruled.plan;
    preferredView = ruled.preferredView;
  }

  let curHistory = history;
  let curCursor = cursor;
  let finalView: ViewTab | undefined = preferredView;
  const toolCalls: ToolCallRecord[] = [];

  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    const t0 = performance.now();
    const res = executeSingleCleanTool(step.toolName, step.args, curHistory, curCursor, datasetName);
    const dur = Math.max(1, Math.round(performance.now() - t0));
    curHistory = res.nextHistory;
    curCursor = res.nextCursor;
    if (res.targetView && !preferredView) finalView = res.targetView;

    toolCalls.push({
      id: `tc-${Date.now()}-${i}`,
      toolName: step.toolName,
      argsSummary: JSON.stringify(step.args),
      observation: res.observation,
      durationMs: dur,
    });
  }

  if (mode === 'llm' && toolCalls.length > 0 && llmSettings.apiKey.trim()) {
    try {
      const endpoint = llmSettings.baseUrl.replace(/\/+$/, '') + '/chat/completions';
      const obsText = toolCalls.map((t) => `[${t.toolName}] ${t.observation}`).join('\n');
      const resp2 = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmSettings.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: llmSettings.model || 'deepseek-chat',
          messages: [
            { role: 'system', content: '请基于工具真实返回的清洗观测结果，用简洁克制的中文向用户汇总变更与质量分变化（180字以内，禁止编造数字）。' },
            { role: 'user', content: `用户请求：${userQuery}\n\n执行结果：\n${obsText}` },
          ],
          temperature: 0.15,
        }),
      });
      if (resp2.ok) {
        const d2 = await resp2.json();
        if (d2?.choices?.[0]?.message?.content) {
          llmCustomReply = String(d2.choices[0].message.content);
        }
      }
    } catch {
      // keep builtin summary
    }
  }

  const finalSnap = curHistory[curCursor];
  const replyText =
    llmCustomReply ??
    [
      '已完成数据清洗调度：',
      '',
      ...toolCalls.map((t, idx) => `${idx + 1}. **${t.toolName}**：${t.observation}`),
      '',
      `**当前数据集状态**：${finalSnap.audit.rowCount} 行 × ${finalSnap.audit.columnCount} 列，综合质量分 **${finalSnap.audit.scores.overall}/100**（剩余待处理问题 ${finalSnap.audit.issues.length} 项）。`,
    ].join('\n');

  return {
    replyText,
    thought,
    toolCalls,
    nextHistory: curHistory,
    nextCursor: curCursor,
    targetView: finalView,
    mode,
  };
}
