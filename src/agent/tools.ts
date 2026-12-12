export interface AgentToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string }>;
      required?: string[];
    };
  };
}

export const CLEANING_TOOLS: AgentToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'diagnose_quality',
      description: '对当前数据集执行全面质量审计，输出 5 维质量评分与具体脏数据问题列表',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_smart_clean',
      description: '按最优依赖顺序一键执行全套智能数据清洗（表头规范→伪缺失与文本统一→单位提取→日期标准化→去重→删常数列→缺失填补→IQR截尾）',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'normalize_headers',
      description: '清理字段表头首尾空格、修正常见拼写错误（如 distirct→district）并统一为 snake_case',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'standardize_text_and_nulls',
      description: '清除文本首尾空格、统一类别大小写，并将 NA / N/A / - / ? / null 等伪缺失占位符转换为标准 NULL',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract_numeric_units',
      description: '从带单位或千分位逗号的字符串中剥离单位并提取纯浮点数（如 120.5 mg/dL, 38.2℃, 45%, 1,250）',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'standardize_dates',
      description: '将 YYYY/M/D、YYYY.M.D 等混合日期统一格式化为 ISO YYYY-MM-DD',
      parameters: {
        type: 'object',
        properties: {
          deriveYear: { type: 'string', description: '是否派生 _year 年份数值列（true/false）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_duplicates',
      description: '检测并移除整行内容完全重复的记录',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drop_redundant_columns',
      description: '移除零方差常数列及可选移除主键 ID 列',
      parameters: {
        type: 'object',
        properties: {
          dropId: { type: 'string', description: '是否同时移除 ID 主键列（true/false）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'impute_missing',
      description: '对缺失单元格执行填补或删除含缺失行',
      parameters: {
        type: 'object',
        properties: {
          strategy: { type: 'string', description: 'median | mean | mode | drop_rows' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'handle_outliers',
      description: '对连续数值列中的离群异常点与非法负值执行 1.5×IQR 截尾、±3σ 截尾或删行',
      parameters: {
        type: 'object',
        properties: {
          method: { type: 'string', description: 'iqr_winsorize | zscore_clip | remove_rows' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'undo_last_step',
      description: '撤销最近一次清洗步骤，恢复到上一步历史快照',
      parameters: { type: 'object', properties: {} },
    },
  },
];
