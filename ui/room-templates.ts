export const BOARDROOM_TEMPLATES = [
  {
    id: 'major-decision',
    title: '比较选项',
    defaultName: '选项讨论',
    recommendedRounds: 2,
    prompt: '我在比较的选项是：\n截止时间：\n请分别梳理每个选项的收益、代价和仍需核实的问题。',
  },
  {
    id: 'spending-cooldown',
    title: '购买决策',
    defaultName: '购买决策',
    recommendedRounds: 1,
    prompt: '想购买的东西：\n预算和使用频率：\n请讨论购买、等待和替代方案各自的影响。',
  },
  {
    id: 'weekly-focus',
    title: '每周复盘',
    defaultName: '每周复盘',
    recommendedRounds: 1,
    prompt: '这周完成了什么：\n卡住的事情：\n请讨论下周的优先事项。',
  },
  {
    id: 'eq-rehearsal',
    title: '沟通演练',
    defaultName: '沟通准备',
    recommendedRounds: 2,
    prompt: '我想和对方讨论：\n希望达成：\n请从双方视角讨论开场和可能的回应。',
  },
  {
    id: 'purchase-check',
    title: '方案评审',
    defaultName: '方案评审',
    recommendedRounds: 2,
    prompt: '待评审的方案：\n约束条件：\n请指出证据、风险和最值得先试的一步。',
  },
  {
    id: 'creative',
    title: '创意讨论',
    defaultName: '创意讨论',
    recommendedRounds: 1,
    prompt: '我想解决的问题：\n已有想法：\n请给出几个不同方向及各自可行的验证办法。',
  },
] as const;
