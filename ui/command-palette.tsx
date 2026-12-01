import React, {useEffect, useMemo, useRef, useState} from 'react';
import {fetchVaultOverview, type VaultArtifact, type VaultMemory, type VaultOverviewData} from './api';
import {Dialog, Icon} from './components';
import {EDITORIAL_THEMES, type EditorialTheme} from './theme';

export interface PlaybookItem {
  id: string;
  title: string;
  subtitle: string;
  target: 'iris' | 'prices';
  draft: string;
}

export const LIFE_PLAYBOOKS: readonly PlaybookItem[] = [
  {
    id: 'brain-dump',
    title: '把碎念理成行动清单',
    subtitle: '把杂乱想法拆成「今天做 / 本周做 / 可以放下」三栏',
    target: 'iris',
    draft: '以下是我的零散想法和待办，请帮我理顺优先级，整理成「今天最重要的 3 件事 / 本周推进 / 暂缓或放弃」并说明理由：\n\n',
  },
  {
    id: 'important-talk',
    title: '模拟一次重要沟通',
    subtitle: '谈薪、汇报、艰难拒绝 — 预演对方反应与高情商话术',
    target: 'iris',
    draft: '我马上要进行一场重要沟通，对象是【】，我的核心目标是【】，最担心的问题是【】。请帮我预演对方可能的回应，并给我一版温和但坚定的表达草稿。',
  },
  {
    id: 'price-check',
    title: '记一笔消费并查历史底价',
    subtitle: '写入防买贵雷达，自动核对历史最低价与单位价',
    target: 'prices',
    draft: '今天在【渠道】买了【商品名】【规格/数量】，花了【金额】元，帮我记一笔并对比我之前的历史最低价。',
  },
  {
    id: 'weekly-review',
    title: '生成本周复盘简报',
    subtitle: '提炼本周成果、卡点教训与下周 3 个核心杠杆',
    target: 'iris',
    draft: '这是我本周完成的事和遇到的卡点：\n\n请帮我提炼一份精炼的周复盘（成果、可复用经验、下周最值得专注的 3 件事），适合留档。',
  },
  {
    id: 'decision-matrix',
    title: '多选项理性权衡矩阵',
    subtitle: '给纠结的 2-3 个选项做权重打分与最坏情况检验',
    target: 'iris',
    draft: '我在下面几个选项里纠结：【选项 A / 选项 B】。我最看重的因素是【】。请帮我列出关键评估维度、隐性成本和最坏情况兜底方案。',
  },
] as const;

interface PaletteCommand {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  keywords: string;
  badge?: string;
  icon: string;
  run: () => void;
}

export function CommandPalette({
  currentTheme,
  close,
  onNavigate,
  onOpenVault,
  onOpenUsage,
  onOpenSettings,
  onFillDraft,
  onSelectTheme,
  onOpenArtifact,
  onQuoteMemory,
}: {
  currentTheme: EditorialTheme;
  close: () => void;
  onNavigate: (target: 'iris' | 'prices' | 'rooms') => void;
  onOpenVault: () => void;
  onOpenUsage: () => void;
  onOpenSettings: () => void;
  onFillDraft: (target: 'iris' | 'prices', text: string) => void;
  onSelectTheme: (theme: EditorialTheme) => void;
  onOpenArtifact: (artifactId: string) => void;
  onQuoteMemory: (memory: VaultMemory) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [vault, setVault] = useState<VaultOverviewData | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let active = true;
    void fetchVaultOverview()
      .then(data => {
        if (active) setVault(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      {
        id: 'nav-iris',
        group: '工作台导航',
        title: 'Iris 主会话',
        subtitle: '回到个人主力助理对话与草稿',
        keywords: 'iris main chat 主会话 首页 对话',
        icon: 'chat',
        run: () => onNavigate('iris'),
      },
      {
        id: 'nav-prices',
        group: '工作台导航',
        title: '价格记录 · 省钱雷达',
        subtitle: '离线比价、历史好价与减量涨价监测',
        keywords: 'price radar 价格 省钱 雷达 比价 防买贵',
        icon: 'clock',
        run: () => onNavigate('prices'),
      },
      {
        id: 'nav-rooms',
        group: '工作台导航',
        title: '私密智囊团 · 讨论房间',
        subtitle: '多视角模板建房与决策纪要海报导出',
        keywords: 'rooms boardroom 讨论 房间 智囊团 辩论 模板',
        icon: 'room',
        run: () => onNavigate('rooms'),
      },
      {
        id: 'nav-vault',
        group: '工作台导航',
        title: '个人记忆与数字资产',
        subtitle: '浏览长期记忆与成果作品集',
        keywords: 'vault memory artifact 记忆 资产 作品 成果',
        icon: 'memory',
        run: () => onOpenVault(),
      },
      {
        id: 'nav-usage',
        group: '工作台导航',
        title: '本月用量账本与上下文',
        subtitle: '核对本机预算、token 估算与账本导出',
        keywords: 'usage ledger token cost 用量 账本 费用 上下文',
        icon: 'clock',
        run: () => onOpenUsage(),
      },
      {
        id: 'nav-settings',
        group: '工作台导航',
        title: '连接与设置',
        subtitle: '配置本机或云端模型、听写、备份与恢复',
        keywords: 'settings connect backup 设置 连接 模型 备份',
        icon: 'settings',
        run: () => onOpenSettings(),
      },
    ];

    for (const pb of LIFE_PLAYBOOKS) {
      list.push({
        id: 'pb-' + pb.id,
        group: '灵感胶囊（仅填入草稿）',
        title: pb.title,
        subtitle: pb.subtitle,
        keywords: `playbook 模板 灵感 ${pb.title} ${pb.subtitle}`,
        badge: '填草稿',
        icon: 'spark',
        run: () => onFillDraft(pb.target, pb.draft),
      });
    }

    for (const theme of EDITORIAL_THEMES) {
      list.push({
        id: 'theme-' + theme.id,
        group: '情绪质感主题',
        title: `切换主题 · ${theme.name}`,
        subtitle: theme.subtitle,
        keywords: `theme 主题 暗夜 深色 浅色 ${theme.name} ${theme.id}`,
        badge: currentTheme === theme.id ? '当前' : undefined,
        icon: 'layers',
        run: () => onSelectTheme(theme.id),
      });
    }

    if (vault) {
      for (const art of vault.artifacts.slice(0, 8) as VaultArtifact[]) {
        list.push({
          id: 'art-' + art.id,
          group: '最近成果作品',
          title: art.filename,
          subtitle: `${art.conversationName} · ${art.preview || '已保存成果'}`,
          keywords: `artifact 成果 附件 ${art.filename} ${art.preview}`,
          icon: 'file',
          run: () => onOpenArtifact(art.id),
        });
      }
      for (const mem of vault.memories.slice(0, 8)) {
        list.push({
          id: 'mem-' + mem.id,
          group: '长期记忆（点击引用到草稿）',
          title: mem.body.length > 52 ? mem.body.slice(0, 52) + '…' : mem.body,
          subtitle: `${mem.ownerName} · 第 ${mem.revision} 版`,
          keywords: `memory 记忆 ${mem.body} ${mem.ownerName}`,
          badge: '引用',
          icon: 'memory',
          run: () => onQuoteMemory(mem),
        });
      }
    }

    return list;
  }, [
    currentTheme,
    vault,
    onNavigate,
    onOpenVault,
    onOpenUsage,
    onOpenSettings,
    onFillDraft,
    onSelectTheme,
    onOpenArtifact,
    onQuoteMemory,
  ]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return commands;
    return commands.filter(cmd => {
      const hay = `${cmd.title} ${cmd.subtitle} ${cmd.keywords} ${cmd.group}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    close();
    cmd.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(filtered[activeIndex]);
    }
  };

  // Group filtered commands while keeping flat keyboard index
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{cmd: PaletteCommand; index: number}>>();
    filtered.forEach((cmd, index) => {
      const arr = map.get(cmd.group) ?? [];
      arr.push({cmd, index});
      map.set(cmd.group, arr);
    });
    return [...map.entries()];
  }, [filtered]);

  return (
    <Dialog title="快捷命令面板" close={close} className="palette-dialog">
      <div className="palette-search" onKeyDown={onKeyDown}>
        <Icon name="spark" size={16}/>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索页面、灵感胶囊、主题、记忆或成果…"
          aria-label="搜索命令与资产"
        />
        <kbd>Esc</kbd>
      </div>

      <div className="palette-results" role="listbox" aria-label="匹配结果">
        {grouped.map(([group, entries]) => (
          <div key={group} className="palette-group">
            <div className="palette-group-title">{group}</div>
            {entries.map(({cmd, index}) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={'palette-item ' + (index === activeIndex ? 'active' : '')}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => execute(cmd)}
              >
                <span className="palette-item-icon"><Icon name={cmd.icon} size={16}/></span>
                <span className="palette-item-copy">
                  <strong>{cmd.title}</strong>
                  <small>{cmd.subtitle}</small>
                </span>
                {cmd.badge && <span className="palette-item-badge">{cmd.badge}</span>}
              </button>
            ))}
          </div>
        ))}
        {!filtered.length && (
          <p className="palette-empty">没有匹配「{query}」的指令、记忆或成果。</p>
        )}
      </div>

      <footer className="palette-foot">
        <span>↑↓ 选择 · Enter 执行</span>
        <span>所有灵感与引用仅写入本机草稿，绝不自动发送</span>
      </footer>
    </Dialog>
  );
}
