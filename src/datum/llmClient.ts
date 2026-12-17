import type { DatumSnapshotEngine } from './snapshotEngine';
import type {
  AgentConfig,
  ArtifactTrigger,
  PlanStep,
  TraceEntry,
} from './types';

export const DEFAULT_SYSTEM_PROMPT = `你是 Datum，一位严谨、克制的防泄露表格数据预处理专家。
工作规范：
1. 收到新数据集后，先调用 inspect_dataset 获取真实 Train 侧统计画像，绝不编造数字。
2. 所有分布估计与泄露探测严格限定在 Train 分片内拟合，严禁触碰 Test 分片；严禁删除或修改目标列与 0/1 二值列。
3. 在 Plan-First 模式下，遇到宽泛清洗需求先调用 propose_plan 给出简明步骤，待用户确认后再执行；若沙箱返回拦截或错误，分析原因并自动修复重试。
4. 回复简洁、清晰，突出防泄露核验结果与特征变化。`;

export function hasLlmConfigured(config: AgentConfig): boolean {
  if (config.connMode === 'proxy') return Boolean(config.endpoint.trim());
  return Boolean(config.apiKey.trim() && config.endpoint.trim());
}

export async function testApiConnection(config: AgentConfig): Promise<{ ok: boolean; msg: string; corsHint?: boolean }> {
  const ep = config.endpoint.trim();
  if (!ep) return { ok: false, msg: '请先填写接口地址' };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.connMode === 'direct' && config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  try {
    const resp = await fetch(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.model.trim() || 'deepseek-chat',
        messages: [{ role: 'user', content: 'Hi, reply ok' }],
        max_tokens: 10,
      }),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { ok: false, msg: `HTTP ${resp.status}: ${txt.slice(0, 80)}` };
    }
    return { ok: true, msg: '连接正常' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const corsHint = /failed to fetch|cors|network/i.test(msg);
    return { ok: false, msg: `连接失败：${msg.slice(0, 60)}`, corsHint };
  }
}

export interface AgentTurnCallbacks {
  onTrace: (entry: TraceEntry) => void;
  onReasoningChunk: (chunk: string) => void;
  onProse: (md: string, streaming: boolean) => void;
  onFinishTrace: (summary: string) => void;
  onProposePlan: (title: string, steps: PlanStep[]) => void;
  onAddArtifact: (art: ArtifactTrigger) => void;
  onSyncMeta: () => void;
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'inspect_dataset',
      description: '扫描当前版本数据集的 Train 侧结构画像、脏格式、缺失相关性、高偏态与疑似泄露列',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_plan',
      description: '在 Plan-First 模式下向用户展示交互式预处理步骤卡片并等待确认',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                desc: { type: 'string' },
                code: { type: 'string' },
              },
              required: ['title', 'desc', 'code'],
            },
          },
        },
        required: ['title', 'steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_python',
      description: '在防泄露沙箱中执行标准 pandas/sklearn 变换并生成新版本快照',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          code: { type: 'string' },
        },
        required: ['title', 'code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'visualize_column',
      description: '获取指定数值列清洗前后的直方图与统计指标对比',
      parameters: {
        type: 'object',
        properties: { column: { type: 'string' } },
        required: ['column'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_adversarial_check',
      description: '对当前测试集执行极端对抗偏移检测，验证零数据泄露',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rollback_snapshot',
      description: '回滚至指定版本快照，如 v0、v1',
      parameters: {
        type: 'object',
        properties: { version: { type: 'string' } },
        required: ['version'],
      },
    },
  },
];

interface ChatMsgPayload {
  role: string;
  content: string;
  reasoning_content?: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
}

async function callLlmStream(
  config: AgentConfig,
  messages: ChatMsgPayload[],
  signal: AbortSignal,
  onReasoning: (c: string) => void,
  onContent: (full: string) => void
): Promise<ChatMsgPayload> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.connMode === 'direct' && config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  const payload: Record<string, unknown> = {
    model: config.model.trim() || 'deepseek-chat',
    messages,
    tools: AGENT_TOOLS,
    tool_choice: 'auto',
    stream: true,
  };
  if (config.thinking) payload.thinking = { type: 'enabled' };

  const resp = await fetch(config.endpoint.trim(), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status} ${txt.slice(0, 160)}`);
  }

  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (!resp.body || !ct.includes('text/event-stream')) {
    const data = (await resp.json()) as { choices?: Array<{ message?: ChatMsgPayload }> };
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('接口返回为空');
    if (msg.reasoning_content) onReasoning(msg.reasoning_content);
    if (msg.content) onContent(msg.content);
    return msg;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let contentAcc = '';
  let reasoningAcc = '';
  const toolMap = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const str = line.slice(5).trim();
      if (str === '[DONE]') continue;
      let parsed: {
        choices?: Array<{
          delta?: {
            reasoning_content?: string;
            content?: string;
            tool_calls?: Array<{ index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      try {
        parsed = JSON.parse(str);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.reasoning_content) {
        reasoningAcc += delta.reasoning_content;
        onReasoning(delta.reasoning_content);
      }
      if (delta.content) {
        contentAcc += delta.content;
        onContent(contentAcc);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolMap.has(idx)) {
            toolMap.set(idx, {
              id: tc.id || `call_${idx}`,
              type: tc.type || 'function',
              function: { name: '', arguments: '' },
            });
          }
          const entry = toolMap.get(idx)!;
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.function.name += tc.function.name;
          if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
        }
      }
    }
  }

  const assembled: ChatMsgPayload = { role: 'assistant', content: contentAcc };
  if (reasoningAcc) assembled.reasoning_content = reasoningAcc;
  if (toolMap.size > 0) {
    assembled.tool_calls = Array.from(toolMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1]);
  }
  return assembled;
}

export async function runLlmAgentLoop(
  engine: DatumSnapshotEngine,
  config: AgentConfig,
  chatHistory: ChatMsgPayload[],
  userText: string,
  signal: AbortSignal,
  cb: AgentTurnCallbacks
): Promise<void> {
  const meta = engine.getMetaBundle();
  const sysPrompt = [
    config.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    `当前执行模式：${config.execMode === 'plan_first' ? 'Plan-First（复杂修改先 propose_plan）' : '自动执行'}`,
    `推荐 Tier-2 策略：${config.strategy === 'robust_indicator' ? '缺失指示符 + Yeo-Johnson / RobustScaler' : '传统 1.5×IQR 截尾 + StandardScaler'}`,
    `护栏：protectTarget=${config.guardrails.protectTarget}, protectBinary=${config.guardrails.protectBinary}, interceptLeakage=${config.guardrails.interceptLeakage}`,
    meta
      ? `当前数据集：${meta.filename}（版本 ${meta.snapshots[meta.currentIdx].ver}，模式 ${meta.splitMode === 'full_table' ? '整表直接清洗' : '防泄露 75:25 切分'}，目标列 ${meta.targetCol || '无'}，列数 ${meta.columns.length}）`
      : '尚未加载数据集',
  ].join('\n');

  if (chatHistory.length === 0) chatHistory.push({ role: 'system', content: sysPrompt });
  else chatHistory[0] = { role: 'system', content: sysPrompt };
  chatHistory.push({ role: 'user', content: userText });

  const maxSteps = Math.max(2, Math.min(10, config.guardrails.maxSteps || 6));
  let touchedData = false;
  let lastVizCol = '';

  try {
    for (let step = 0; step < maxSteps; step++) {
      const msg = await callLlmStream(
        config,
        chatHistory,
        signal,
        (chunk) => cb.onReasoningChunk(chunk),
        (full) => cb.onProse(full, true)
      );

      chatHistory.push(msg);

      if (!msg.tool_calls || msg.tool_calls.length === 0) {
        cb.onFinishTrace('已完成');
        cb.onProse(msg.content || '已完成处理。', false);
        if (lastVizCol) cb.onAddArtifact({ title: '分布对比', subtitle: `查看 ${lastVizCol}`, tab: 'viz', focusCol: lastVizCol });
        if (touchedData) {
          cb.onAddArtifact({ title: '泄露与审计', subtitle: 'KS/PSI 漂移与零泄露对抗验证', tab: 'audit' });
          cb.onAddArtifact({ title: '评估报告', subtitle: '清洗前后质量对比报告', tab: 'report' });
          cb.onAddArtifact({ title: '复现代码', subtitle: 'preprocess_pipeline.py', tab: 'code' });
          cb.onAddArtifact({ title: '数据 Diff', subtitle: '逐单元格变更明细与导出', tab: 'diff' });
        }
        return;
      }

      for (const tc of msg.tool_calls) {
        const fnName = tc.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          args = {};
        }
        cb.onTrace({
          label: fnName === 'execute_python' ? `execute_python · ${String(args.title || '变换')}` : fnName,
          content: fnName === 'execute_python' ? String(args.code || '') : JSON.stringify(args),
          kind: fnName === 'execute_python' ? 'code' : 'info',
        });

        let result: unknown = { ok: false, error: `未知工具 ${fnName}` };
        if (fnName === 'inspect_dataset') {
          result = engine.inspectDataset(config.guardrails.skewThreshold);
        } else if (fnName === 'propose_plan') {
          const rawSteps = Array.isArray(args.steps) ? (args.steps as Array<Record<string, string>>) : [];
          const steps: PlanStep[] = rawSteps.map((s, idx) => ({
            id: `llm_${idx}`,
            title: String(s.title || `步骤 ${idx + 1}`),
            desc: String(s.desc || ''),
            checked: true,
            code: String(s.code || ''),
            stepKind: 'custom_python',
          }));
          if (steps.length > 0) cb.onProposePlan(String(args.title || '建议预处理方案'), steps);
          result = { ok: true, presented_steps: steps.length, status: 'waiting_user_confirmation' };
        } else if (fnName === 'execute_python') {
          const r = engine.executeCustomPython(String(args.code || ''), String(args.title || '数据变换'), config.guardrails);
          if (r.ok) {
            touchedData = true;
            cb.onSyncMeta();
          }
          result = r;
        } else if (fnName === 'visualize_column') {
          const col = String(args.column || '');
          const r = engine.getColumnViz(col);
          if (r.ok) lastVizCol = col;
          result = { ok: r.ok, column: r.column, currentVer: r.currentVer, before: r.before, after: r.after };
        } else if (fnName === 'run_adversarial_check') {
          result = engine.runAdversarialTest();
        } else if (fnName === 'rollback_snapshot') {
          const r = engine.rollbackSnapshot(String(args.version || 'v0'));
          if (r.ok) cb.onSyncMeta();
          result = r;
        }

        const rObj = result as { ok?: boolean; errorMsg?: string; error?: string };
        const isOk = rObj.ok !== false;
        cb.onTrace({
          label: isOk ? `${fnName} 完成` : `${fnName} 拦截`,
          content: isOk ? JSON.stringify(result).slice(0, 320) : String(rObj.errorMsg || rObj.error || '执行失败'),
          kind: isOk ? 'ok' : 'err',
        });

        chatHistory.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
    }
    cb.onFinishTrace('已达最大步数');
    cb.onProse('已达到当前单轮最大步数上限，请继续补充指令。', false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cb.onTrace({ label: '请求异常', content: msg, kind: 'err' });
    cb.onFinishTrace('已中断');
    cb.onProse(`调用模型接口时出现异常：\`${msg}\`。可在左下角「设置」中检查接口地址与 API Key，或清空 Key 使用本地防泄露智能体模式。`, false);
  }
}

export async function runLocalDiagnosticTurn(
  engine: DatumSnapshotEngine,
  config: AgentConfig,
  userText: string,
  signal: AbortSignal,
  cb: AgentTurnCallbacks
): Promise<void> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const streamText = async (md: string) => {
    const chunk = md.length > 260 ? 14 : 7;
    let cur = 0;
    while (cur < md.length) {
      if (signal.aborted) break;
      cur = Math.min(md.length, cur + chunk);
      cb.onProse(md.slice(0, cur), true);
      await sleep(14);
    }
    cb.onProse(md, false);
  };

  await sleep(220);
  const meta = engine.getMetaBundle();
  if (!meta) {
    cb.onFinishTrace('等待数据');
    await streamText('请先点击左下角「上传数据」载入 `.xlsx` 或 `.csv` 表格，或点击下方内置样例。');
    return;
  }

  // Intent 1: Rollback version
  const rbMatch = userText.match(/回滚.*?v(\d+)|回到.*?v(\d+)|切换.*?v(\d+)/i);
  if (rbMatch) {
    const ver = `v${rbMatch[1] || rbMatch[2] || rbMatch[3]}`;
    const res = engine.rollbackSnapshot(ver);
    if (res.ok) {
      cb.onSyncMeta();
      cb.onTrace({ label: 'rollback_snapshot', content: `已切换至 ${res.version}（${res.title}）`, kind: 'ok' });
      cb.onFinishTrace(`已回滚至 ${res.version}`);
      await streamText(`已将数据集切换回 **${res.version} · ${res.title}**，右侧工作区的代码、审计报告与 Diff 表均已同步更新。`);
      return;
    }
  }

  // Intent 2: Live Adversarial Zero-Leakage Audit
  if (/对抗|泄露测试|泄漏测试|检验/i.test(userText)) {
    cb.onTrace({ label: 'adversarial_leakage_test', content: '对 Test 分片注入 ×100,000 尺度偏移、空值、未见类别并倒序…', kind: 'info' });
    const adv = engine.runAdversarialTest();
    cb.onTrace({ label: adv.passed ? '对抗检验通过' : '对抗检验失败', content: adv.note, kind: adv.passed ? 'ok' : 'err' });
    cb.onFinishTrace('零泄露检验完成');
    await streamText(`**零数据泄露对抗检验${adv.passed ? '通过' : '失败'}**：${adv.note}\n\n- 突变测试行：\`${adv.mutatedTestRows}\`\n- 输出 NaN / Inf：\`${adv.nanCount} / ${adv.infCount}\`\n- 训练集统计量一致：\`${adv.trainParamsIntact}\``);
    cb.onAddArtifact({ title: '泄露与审计', subtitle: '查看 PSI 漂移与泄露拦截明细', tab: 'audit' });
    return;
  }

  // Default: Inspect strictly on Train + Self-Repair Diagnosis + Propose Plan (or Auto-Execute)
  if (meta.ingestionPatches.length > 0) {
    cb.onTrace({
      label: 'raw_ingestion_repair',
      content: `自动自修复摄入成功：${meta.ingestionPatches.join('；')}`,
      kind: 'warn',
    });
  }
  const scopeText = meta.splitMode === 'full_table'
    ? '已处于 **整表直接清洗模式**：全表统一去重、填补、异常值/偏态处理与类别编码，产出标准化单表与 `report.txt`。'
    : '已完成 `75% / 25%` 防泄露切分（Train `' + meta.snapshots[0].shape[0] + '` 总行按比例隔离），后续统计拟合绝不触碰 Test。';

  cb.onTrace({
    label: meta.splitMode === 'full_table' ? 'inspect_dataset (Full-Table)' : 'inspect_dataset (Train-only)',
    content: meta.splitMode === 'full_table'
      ? '扫描整表字段角色、缺失值、重复行、混合日期、异常值偏态与类别基数…'
      : '严格先做 75/25 分层切分，仅在 Train 侧扫描字段角色、伪空值、MNAR 缺失与事后泄露列…',
    kind: 'info',
  });
  const profile = engine.inspectDataset(config.guardrails.skewThreshold);
  cb.onTrace({
    label: '体检完成',
    content: `${meta.splitMode === 'full_table' ? `全表 ${profile.trainRows} 行` : `Train ${profile.trainRows} 行 / Test ${profile.testRows} 行`} · 缺失 ${profile.totalMissing} · 疑似泄露/冗余 ${profile.leakageCandidates.length} 列 · 强偏态 ${profile.highlySkewedCols.length} 列 · 待编码类别 ${profile.roles.categoricalCols.length} 列`,
    kind: 'ok',
  });
  cb.onFinishTrace(meta.splitMode === 'full_table' ? '已完成整表动态清洗体检' : '已完成防泄露数据体检');

  const topSkew = profile.highlySkewedCols.slice(0, 4).map((x) => `\`${x.col}\` (skew=${x.skew}, max=${x.max})`).join('、');
  const leakText = profile.leakageCandidates.map((l) => `\`${l.column}\` (${l.reason})`).join('、');
  const mnarText = profile.mnarCols.filter((m) => m.informativeMissing).slice(0, 4).map((m) => `\`${m.column}\` (|r|=${Math.abs(m.missingTargetCorr ?? 0).toFixed(2)})`).join('、');
  const catText = profile.roles.categoricalCols.slice(0, 6).map((c) => `\`${c}\``).join('、');

  const bullets = [
    meta.splitMode === 'full_table'
      ? `- **整表直接清洗模式**：全表共 \`${profile.trainRows}\` 行，完成后可一键下载 \`cleaned_dataset.csv\` 与决策报告 \`report.txt\`。`
      : `- **防泄露切分**：已完成 \`75% / 25%\` 随机切分（Train \`${profile.trainRows}\` 行 / Test \`${profile.testRows}\` 行），后续统计拟合绝不触碰 Test。`,
    profile.ingestionRepaired ? `- **摄入自修复**：自动修通未见文件格式（${profile.ingestionPatches.join('；')}）。` : '',
    profile.dirtyNumericCols.length || profile.dirtyDatetimeCols.length || profile.compositePairCols.length
      ? `- **格式与复合列清洗**：发现 \`${profile.dirtyNumericCols.length}\` 个混合单位/伪空值数值列、\`${profile.dirtyDatetimeCols.length}\` 个混排日期列${profile.compositePairCols.length ? `、\`${profile.compositePairCols.length}\` 个复合数值对列 (${profile.compositePairCols.map((c) => `\`${c}\``).join('、')})` : ''}。`
      : '',
    leakText ? `- **冗余/泄露拦截**：捕获 ${leakText}。` : '- **冗余/泄露检查**：未发现高风险单变量泄露或常量列。',
    mnarText ? `- **信息性缺失 (MNAR)**：${mnarText} 的缺失状态与目标列 \`${profile.targetCol}\` 显著相关，建议保留 \`__is_missing\` 二值信号。` : '',
    topSkew ? `- **异常值/偏态处理**：检测到 \`${profile.highlySkewedCols.length}\` 个高偏态或离群列，主要为 ${topSkew}。` : '',
    catText ? `- **类别变量编码**：检测到 \`${profile.roles.categoricalCols.length}\` 个字符串类别列（${catText}${profile.roles.categoricalCols.length > 6 ? ' 等' : ''}），将按基数动态做 One-Hot 或频次编码。` : '',
    `- **双轨透明度保证**：${scopeText}`,
  ]
    .filter(Boolean)
    .join('\n');

  const planSteps = engine.buildSuggestedPlan(profile, config.strategy, config.guardrails);

  if (config.execMode === 'auto' || /直接执行|自动清洗|自动执行/i.test(userText)) {
    await streamText(`已完成 **${meta.filename}** 的动态诊断（自动执行模式）：\n\n${bullets}\n\n正在按策略自动依次运行以下 \`${planSteps.length}\` 步流水线…`);
    for (const st of planSteps.filter((s) => s.checked)) {
      const r = engine.executePlanStep(st, config.guardrails, config.strategy);
      if (r.ok) {
        cb.onSyncMeta();
      }
    }
    const topCol = profile.highlySkewedCols[0]?.col || meta.hotCols[0]?.col;
    if (topCol) cb.onAddArtifact({ title: '分布对比', subtitle: `查看 ${topCol} 变换前后分布`, tab: 'viz', focusCol: topCol });
    cb.onAddArtifact({ title: '泄露与审计', subtitle: 'PSI 漂移与对抗检验', tab: 'audit' });
    cb.onAddArtifact({ title: '决策报告 (report.txt)', subtitle: '逐列解释为什么这样处理', tab: 'report' });
    cb.onAddArtifact({ title: '双轨导出与 Diff', subtitle: 'cleaned.csv + report.txt', tab: 'diff' });
    return;
  }

  await streamText(`已完成 **${meta.filename}** 的动态数据体检：\n\n${bullets}\n\n下方已生成预处理建议方案（策略：\`${config.strategy === 'robust_indicator' ? '缺失指示 + Yeo-Johnson/RobustScaler + 类别编码' : '1.5×IQR 异常值封顶 + StandardScaler + 类别编码'}\`），可勾选调整后点击「确认执行」；执行后可在右侧「报告 / 数据」一键下载 **标准化数据集 + report.txt 决策报告**。`);

  if (planSteps.length > 0) {
    cb.onProposePlan(
      meta.splitMode === 'full_table' ? '建议动态清洗方案（整表模式 -> 双轨交付）' : '建议预处理方案（Train 拟合 / Test 严格隔离）',
      planSteps
    );
  }
  const topCol = profile.highlySkewedCols[0]?.col || meta.hotCols[0]?.col || meta.numericCols[0];
  if (topCol) cb.onAddArtifact({ title: '分布诊断', subtitle: `查看 ${topCol} 直方图与离群点`, tab: 'viz', focusCol: topCol });
  cb.onAddArtifact({ title: '泄露与审计', subtitle: '查看泄露拦截与对抗测试', tab: 'audit' });
  cb.onAddArtifact({ title: '决策报告 (report.txt)', subtitle: '逐列决策依据与质量对照', tab: 'report' });
}
