import React, {useEffect, useMemo, useState} from 'react';
import {fetchPriceRadar, formatMoney, type PriceRadarData, type PriceRadarItem} from './api';
import {Icon} from './components';

const QUICK_FILLS = [
  {label: '山姆 鲜牛奶 2L 19.9元', text: '今天在山姆买了鲜牛奶 2L，花了 19.9 元，帮我记一笔。'},
  {label: '盒马 鸡蛋 30枚 24.9元', text: '今天在盒马买了鲜鸡蛋 30枚，24.9 元，帮我记下。'},
  {label: '查一下历史最低价', text: '帮我查一下我记录过的商品历史最低价，看看最近有没有买贵。'},
];

const STATUS_META: Record<PriceRadarItem['status'], {label: string; tone: string}> = {
  new_low: {label: '历史好价', tone: 'low'},
  alert_high: {label: '防买贵提醒', tone: 'high'},
  fair: {label: '价格平稳', tone: 'fair'},
  single: {label: '首次记录', tone: 'single'},
};

function Sparkline({item}: {item: PriceRadarItem}) {
  const points = item.trend;
  if (points.length < 2) return null;
  const values = points.map(p => (item.unitComparable && p.unitPriceMinor !== null ? p.unitPriceMinor : p.amountMinor));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 112;
  const h = 32;
  const pad = 4;

  const coords = values.map((v, idx) => {
    const x = pad + (idx / (values.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return {x, y};
  });
  const path = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
  const last = coords[coords.length - 1];
  const tone = item.status === 'alert_high' ? 'high' : item.status === 'new_low' ? 'low' : 'neutral';

  return (
    <svg className={'radar-sparkline ' + tone} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-label="价格趋势折线">
      <path d={path} fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx={last.x} cy={last.y} r="3"/>
    </svg>
  );
}

export function PriceRadarPanel({
  revision,
  onFillDraft,
}: {
  revision?: string | number;
  onFillDraft: (text: string) => void;
}) {
  const [radar, setRadar] = useState<PriceRadarData | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'alert_high' | 'new_low'>('all');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void fetchPriceRadar()
      .then(result => {
        if (active) {
          setRadar(result);
          setError('');
        }
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [revision]);

  const filteredItems = useMemo(() => {
    if (!radar) return [];
    const q = query.trim().toLowerCase();
    return radar.items.filter(item => {
      if (filter !== 'all' && item.status !== filter) return false;
      if (!q) return true;
      const haystack = [
        item.item,
        item.latest.brand ?? '',
        item.latest.spec ?? '',
        ...item.channels.map(c => c.channel),
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [radar, query, filter]);

  if (error) {
    return (
      <section className="radar-strip" aria-label="省钱雷达">
        <span className="radar-muted">省钱雷达暂不可用：{error}</span>
      </section>
    );
  }

  if (!radar) return null;

  const {summary} = radar;
  const primarySavings = summary.currencies.find(c => c.estimatedSavingsMinor > 0);

  if (summary.totalRecords === 0) {
    return (
      <section className="radar-empty-bar" aria-label="省钱雷达快捷填入">
        <div className="radar-empty-head">
          <span className="radar-pill-tag"><Icon name="spark" size={13}/>省钱雷达</span>
          <span>100% 本机离线比价，记满 2 笔同名商品自动识别历史好价与变相涨价</span>
        </div>
        <div className="radar-quick-chips" role="group" aria-label="快速填入记价草稿">
          {QUICK_FILLS.map(chip => (
            <button
              key={chip.label}
              type="button"
              className="radar-chip"
              onClick={() => onFillDraft(chip.text)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className={'radar-shell ' + (expanded ? 'open' : 'collapsed')} aria-label="省钱雷达">
      <div className="radar-summary-bar">
        <button
          type="button"
          className="radar-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
        >
          <span className="radar-pill-tag"><Icon name="spark" size={13}/>省钱雷达</span>
          <span className="radar-metrics">
            <strong>{summary.trackedItems} 件追踪商品</strong>
            <span>{summary.totalRecords} 条记录</span>
            {summary.newLows > 0 && <em className="radar-metric-low">{summary.newLows} 项历史好价</em>}
            {summary.alertCount > 0 && <em className="radar-metric-high">{summary.alertCount} 项防买贵提醒</em>}
            {summary.shrinkflationCount > 0 && <em className="radar-metric-shrink">{summary.shrinkflationCount} 项疑似减量涨价</em>}
            {primarySavings && (
              <em className="radar-metric-save">
                较最高价省 {formatMoney(primarySavings.estimatedSavingsMinor, primarySavings.currency)}
              </em>
            )}
          </span>
          <span className="radar-toggle-cta">
            {expanded ? '收起雷达' : '展开雷达'}
            <Icon name="chevron" size={14}/>
          </span>
        </button>
      </div>

      {expanded && (
        <div className="radar-panel">
          <div className="radar-controls">
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="搜索商品名、渠道或规格…"
              aria-label="筛选追踪商品"
            />
            <div className="radar-filters" role="group" aria-label="按价格信号筛选">
              <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
                全部 ({summary.trackedItems})
              </button>
              <button
                type="button"
                className={filter === 'alert_high' ? 'active' : ''}
                onClick={() => setFilter('alert_high')}
              >
                防买贵 ({summary.alertCount})
              </button>
              <button
                type="button"
                className={filter === 'new_low' ? 'active' : ''}
                onClick={() => setFilter('new_low')}
              >
                历史好价 ({summary.newLows})
              </button>
            </div>
          </div>

          {summary.bestChannels.length > 0 && (
            <div className="radar-channels-bar">
              <span>口碑低价渠道</span>
              {summary.bestChannels.map(ch => (
                <small key={ch.channel}>
                  {ch.channel} · {ch.bestCount} 项最低
                </small>
              ))}
            </div>
          )}

          <div className="radar-grid">
            {filteredItems.map(item => {
              const badge = STATUS_META[item.status];
              const askText = `帮我比对一下「${item.item}」的历史成交记录（最近一次 ${formatMoney(item.latest.amountMinor, item.currency)}${item.latest.channel ? ' · ' + item.latest.channel : ''}），看看哪个渠道和规格最划算。`;
              return (
                <article key={item.key} className={'radar-card ' + badge.tone}>
                  <header className="radar-card-head">
                    <div className="radar-card-title">
                      <strong>{item.item}</strong>
                      <small>
                        {[item.latest.spec, item.latest.channel, item.latest.date].filter(Boolean).join(' · ')}
                      </small>
                    </div>
                    <span className={'radar-badge ' + badge.tone}>
                      {item.status === 'alert_high'
                        ? `偏贵 +${item.deltaFromBestPct}%`
                        : badge.label}
                    </span>
                  </header>

                  <div className="radar-card-price">
                    <div>
                      <span className="radar-latest">{formatMoney(item.latest.amountMinor, item.currency)}</span>
                      {item.latestUnitPriceMinor !== null && item.unitBase && (
                        <small className="radar-unit">
                          约 {formatMoney(item.latestUnitPriceMinor, item.currency)}/{item.unitBase}
                        </small>
                      )}
                    </div>
                    <Sparkline item={item}/>
                  </div>

                  {item.shrinkflation && (
                    <p className="radar-shrink-note">
                      减量涨价提示：单位价较历史最低上涨 +{item.unitDeltaPct}%（包装变小但单价变贵）
                    </p>
                  )}

                  <dl className="radar-stats">
                    <div>
                      <dt>历史最低</dt>
                      <dd>
                        {item.unitComparable && item.bestUnitPriceMinor !== null && item.unitBase
                          ? `${formatMoney(item.bestUnitPriceMinor, item.currency)}/${item.unitBase}`
                          : formatMoney(item.minAmountMinor, item.currency)}
                      </dd>
                    </div>
                    <div>
                      <dt>历史均价</dt>
                      <dd>{formatMoney(item.avgAmountMinor, item.currency)}</dd>
                    </div>
                    <div>
                      <dt>记录次数</dt>
                      <dd>{item.recordCount} 次</dd>
                    </div>
                  </dl>

                  {item.channels.filter(c => c.named).length > 0 && (
                    <div className="radar-channel-tags">
                      {item.channels.filter(c => c.named).slice(0, 3).map(ch => (
                        <span key={ch.channel}>
                          {ch.channel} {formatMoney(ch.minAmountMinor, item.currency)}
                        </span>
                      ))}
                    </div>
                  )}

                  <footer className="radar-card-foot">
                    <button
                      type="button"
                      className="radar-ask-btn"
                      onClick={() => onFillDraft(askText)}
                    >
                      去问 Iris 比价
                      <Icon name="arrow" size={13}/>
                    </button>
                  </footer>
                </article>
              );
            })}
          </div>

          {!filteredItems.length && (
            <p className="radar-empty-filter">没有匹配当前筛选条件的商品记录。</p>
          )}
        </div>
      )}
    </section>
  );
}
