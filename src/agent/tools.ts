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

export const AGENT_TOOLS: AgentToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'load_dataset',
      description: '切换或检查当前加载的数据集元信息，支持 aki（儿童急性肾损伤队列）或 house（城市房价数据集）',
      parameters: {
        type: 'object',
        properties: {
          datasetId: {
            type: 'string',
            description: '内置数据集标识：aki 或 house',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'audit_and_preprocess',
      description: '执行全表数据质量审计与预处理（去重、剔除ID/常数列、缺失值中位数/均值填补、类别编码与IQR异常值截尾）',
      parameters: {
        type: 'object',
        properties: {
          winsorizeIqr: {
            type: 'boolean',
            description: '是否对连续特征启用 1.5×IQR 截尾处理',
          },
          imputeMethod: {
            type: 'string',
            description: '缺失值处理策略：median | mean | mode | drop_rows',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_eda',
      description: '执行探索性数据分析：目标变量分布、相关性热力图、高共线性特征对(|r|>=0.60)审计与单变量关联排序',
      parameters: {
        type: 'object',
        properties: {
          focusFeature: {
            type: 'string',
            description: '可选：指定希望重点查看分布直方图的特征列名',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select_top_features',
      description: '基于当前模型全局重要度或单变量相关性筛选 Top-K 核心特征，用于轻量化重训对比',
      parameters: {
        type: 'object',
        properties: {
          topK: {
            type: 'number',
            description: '保留的特征数量，例如 8',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'train_and_compare_models',
      description: '执行零泄漏 7:3 分层划分与 5 折交叉验证多模型训练对比（分类：GBDT/随机森林/逻辑回归/决策树；回归：GBDT/随机森林/Ridge），按 CV 主指标自动选出冠军模型',
      parameters: {
        type: 'object',
        properties: {
          useTopK: {
            type: 'number',
            description: '可选：仅使用 Top-K 特征建模，不传则使用当前选中全部特征',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate_and_explain',
      description: '计算冠军模型的全局特征重要度（Permutation + 均值归因）及测试集个案局部归因瀑布图，并自动定位典型低/高风险样本',
      parameters: {
        type: 'object',
        properties: {
          caseFocus: {
            type: 'string',
            description: '关注样本类型：high_risk | low_risk | all',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'export_report',
      description: '汇总四个阶段的真实审计统计、CV对比表与SHAP归因结论，生成结构化 Markdown 分析报告',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];
