import React, {useEffect, useRef, useState} from 'react';
import {Dialog, ErrorText, Icon} from './components';
import {
  POSTER_THEMES,
  copyPosterToClipboard,
  exportPosterPng,
  renderPosterToCanvas,
  type PosterPayload,
  type PosterThemeId,
} from './poster-export';

export interface BoardroomTemplate {
  id: string;
  tag: string;
  title: string;
  subtitle: string;
  recommendedRounds: number;
  defaultName: string;
  prompt: string;
}

export const BOARDROOM_TEMPLATES: readonly BoardroomTemplate[] = [
  {
    id: 'major-decision',
    tag: '人生抉择',
    title: '重大抉择红蓝军',
    subtitle: '跳槽 / 买房 / 创业 / 换城市 — 正反辩论 + 最坏情况兜底',
    recommendedRounds: 2,
    defaultName: '重大抉择红蓝军',
    prompt:
      '我正面临一个重要决定：【在此写下你的选项 A vs 选项 B、核心顾虑和截止时间】。\n\n请参与者分别从「激进收益派（看清上限与机会窗口）」和「冷静风控派（拆解隐性成本、不可逆风险与兜底方案）」展开交锋，最后给出最值得验证的 2 个关键问题。',
  },
  {
    id: 'spending-cooldown',
    tag: '消费清醒',
    title: '大额消费冷静期',
    subtitle: '买前灵魂三问：真刚需 vs 情绪冲动 vs 长期持有成本',
    recommendedRounds: 1,
    defaultName: '大额消费冷静期',
    prompt:
      '我在犹豫要不要买：【写下商品/服务、价格、预计使用频率与替代方案】。\n\n请从「理性财务视角（单次使用成本、折旧与机会成本）」和「生活品质视角（长期幸福感与省时价值）」各自评估，帮我判断是立刻买、等好价还是直接劝退。',
  },
  {
    id: 'weekly-focus',
    tag: '效率复盘',
    title: '每周复盘与聚焦',
    subtitle: '从繁忙琐事中提炼下周真正产生复利的 3 件事',
    recommendedRounds: 1,
    defaultName: '每周复盘与聚焦',
    prompt:
      '这周我忙了很多事：【粘贴你的本周流水账 / 待办清单 / 卡点】。\n\n请帮我做一次冷静复盘：1）哪些事只是看起来忙碌但低杠杆？2）下周只能做好 3 件事应该选哪 3 件？3）哪些事可以明确放弃或延后？',
  },
  {
    id: 'eq-rehearsal',
    tag: '沟通演练',
    title: '高情商沟通演练',
    subtitle: '谈薪 / 向上管理 / 艰难拒绝 — 立场与共情双视角',
    recommendedRounds: 2,
    defaultName: '高情商沟通演练',
    prompt:
      '我即将进行一场重要沟通：【写下对方身份、核心诉求、底线与最担心的反应】。\n\n请先站在对方立场模拟可能的质疑或顾虑，再打磨一套既守住底线又让对方舒服接受的开场白与应对策略。',
  },
  {
    id: 'idea-roast',
    tag: '创意打磨',
    title: '创意与产品毒舌评审',
    subtitle: '狂想派 vs 挑刺派 vs 落地派 — 10 分钟榨出真洞见',
    recommendedRounds: 2,
    defaultName: '创意毒舌评审会',
    prompt:
      '我有一个新想法/产品方案：【简述目标人群、核心痛点、解决方案与变现/推进方式】。\n\n请毫不留情地从「挑刺派（为什么用户不会买单）」「狂想派（如何放大 10 倍传播力）」和「最小可行落地派（本周就能验证的第一步）」多维度拆解。',
  },
  {
    id: 'doc-deconstruct',
    tag: '深度拆解',
    title: '长文 / 方案多维拆解',
    subtitle: '商业逻辑、用户心理与执行漏洞三视角体检',
    recommendedRounds: 1,
    defaultName: '方案多维拆解会',
    prompt:
      '请审阅以下方案/文章要点：【粘贴核心段落、提案或商业计划】。\n\n请分别从「底层逻辑是否自洽」「受众心理与说服力」「执行中最容易爆雷的隐蔽漏洞」三个维度给出具体修改建议。',
  },
] as const;

export function BoardroomTemplates({
  onSelect,
}: {
  onSelect: (template: BoardroomTemplate) => void;
}) {
  return (
    <section className="boardroom-gallery" aria-label="人生决策智囊团模板">
      <div className="boardroom-gallery-head">
        <div>
          <h3>人生决策智囊团模板</h3>
          <p>点击任一场景自动预填房间主题，仍由你亲自选择参与者、确认范围后才启动。</p>
        </div>
        <span className="boardroom-zero-badge">仅预填表单 · 零自动请求</span>
      </div>
      <div className="boardroom-grid">
        {BOARDROOM_TEMPLATES.map(tpl => (
          <button
            key={tpl.id}
            type="button"
            className="boardroom-card"
            onClick={() => onSelect(tpl)}
          >
            <div className="boardroom-card-top">
              <span className="boardroom-tag">{tpl.tag}</span>
              <small>建议 {tpl.recommendedRounds} 轮</small>
            </div>
            <strong>{tpl.title}</strong>
            <p>{tpl.subtitle}</p>
            <span className="boardroom-card-cta">
              使用模板建房
              <Icon name="arrow" size={13}/>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function PosterExportDialog({
  payload,
  filename,
  defaultTheme = 'morning',
  close,
}: {
  payload: PosterPayload;
  filename: string;
  defaultTheme?: PosterThemeId;
  close: () => void;
}) {
  const [theme, setTheme] = useState<PosterThemeId>(defaultTheme);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      renderPosterToCanvas(canvas, payload, theme);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [payload, theme]);

  const handleDownload = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const res = await exportPosterPng(canvas, filename);
      setNotice(res.cancelled ? '已取消保存' : `已保存纪要海报：${res.filename ?? filename}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await copyPosterToClipboard(canvas);
      setNotice('已复制高清 PNG 图片到剪贴板，可直接粘贴分享');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="导出精美纪要卡 PNG" close={close} wide busy={busy} className="poster-dialog">
      <div className="poster-toolbar">
        <div className="poster-theme-picker" role="radiogroup" aria-label="海报风格主题">
          {(Object.keys(POSTER_THEMES) as PosterThemeId[]).map(id => {
            const spec = POSTER_THEMES[id];
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={theme === id}
                className={'poster-theme-btn ' + (theme === id ? 'active' : '')}
                onClick={() => setTheme(id)}
              >
                <span className="poster-swatch" style={{background: spec.bgTop, borderColor: spec.accent}}>
                  <i style={{background: spec.accent}}/>
                </span>
                <span>
                  <strong>{spec.name}</strong>
                  <small>{spec.tagline}</small>
                </span>
              </button>
            );
          })}
        </div>
        <div className="poster-actions">
          <button type="button" disabled={busy} onClick={() => void handleCopy()}>
            复制图片
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void handleDownload()}>
            保存 PNG
          </button>
        </div>
      </div>

      <ErrorText>{error}</ErrorText>
      {notice && <p role="status" className="success">{notice}</p>}

      <div className="poster-preview-stage">
        <canvas ref={canvasRef} className="poster-canvas"/>
      </div>
      <p className="footnote">100% 在本机 Canvas 离屏渲染，不经任何外部服务器，适合直接分享到微信、小红书或留档。</p>
    </Dialog>
  );
}
