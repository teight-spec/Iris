import React, {useEffect, useMemo, useState} from 'react';
import {api, fetchVaultOverview, type Row, type VaultArtifact, type VaultMemory, type VaultOverviewData} from './api';
import {Dialog, ErrorText, Icon} from './components';
import {markdownToPosterSections, type PosterPayload} from './poster-export';

export function VaultDrawer({
  revision,
  close,
  onQuoteMemory,
  onOpenArtifact,
  onExportPoster,
  onNavigatePrices,
}: {
  revision?: string | number;
  close: () => void;
  onQuoteMemory: (memory: VaultMemory) => void;
  onOpenArtifact: (artifactId: string) => void;
  onExportPoster: (payload: PosterPayload, filename: string) => void;
  onNavigatePrices: () => void;
}) {
  const [vault, setVault] = useState<VaultOverviewData | null>(null);
  const [tab, setTab] = useState<'memories' | 'artifacts'>('memories');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void fetchVaultOverview()
      .then(data => {
        if (active) {
          setVault(data);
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

  const filteredMemories = useMemo(() => {
    if (!vault) return [];
    const q = query.trim().toLowerCase();
    if (!q) return vault.memories;
    return vault.memories.filter(m =>
      m.body.toLowerCase().includes(q) || m.ownerName.toLowerCase().includes(q)
    );
  }, [vault, query]);

  const filteredArtifacts = useMemo(() => {
    if (!vault) return [];
    const q = query.trim().toLowerCase();
    if (!q) return vault.artifacts;
    return vault.artifacts.filter(a =>
      a.filename.toLowerCase().includes(q) ||
      a.preview.toLowerCase().includes(q) ||
      a.conversationName.toLowerCase().includes(q)
    );
  }, [vault, query]);

  const copyArtifactMarkdown = async (item: VaultArtifact) => {
    setBusyId(item.id);
    setNotice('');
    setError('');
    try {
      const full = await api<Row>('artifact.read', {artifactId: item.id});
      await navigator.clipboard.writeText(String(full.body ?? ''));
      setNotice(`已复制「${item.filename}」的 Markdown 原文`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const exportArtifactPoster = async (item: VaultArtifact) => {
    setBusyId(item.id);
    setNotice('');
    setError('');
    try {
      const full = await api<Row>('artifact.read', {artifactId: item.id});
      const title = item.filename.replace(/\.(md|txt)$/i, '');
      const payload: PosterPayload = {
        kind: 'artifact',
        kicker: 'Iris · 个人数字成果',
        title,
        subtitle: `来自「${item.conversationName}」 · ${item.bytes.toLocaleString()} B 本机留档`,
        dateLabel: new Date(item.createdAt).toLocaleDateString('zh-CN'),
        badges: ['Markdown 成果', item.conversationName],
        sections: markdownToPosterSections(String(full.body ?? '')),
        footerNote: 'Iris 本机资产库 · 零云端上传',
      };
      onExportPoster(payload, title);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog title="个人记忆与数字资产" close={close} wide className="vault-dialog">
      {vault && (
        <div className="vault-stats" aria-label="个人数字资产概览">
          <div className="vault-stat">
            <strong>{vault.summary.activeMemories}</strong>
            <span>已核验记忆</span>
          </div>
          <div className="vault-stat">
            <strong>{vault.summary.savedArtifacts}</strong>
            <span>成果作品</span>
          </div>
          <button type="button" className="vault-stat vault-stat-btn" onClick={() => {close(); onNavigatePrices();}}>
            <strong>{vault.summary.trackedPriceItems}</strong>
            <span>追踪商品 · 看雷达</span>
          </button>
          <div className="vault-stat">
            <strong>{vault.summary.completedRuns}</strong>
            <span>已完成任务</span>
          </div>
        </div>
      )}

      <div className="vault-controls">
        <div className="vault-tabs" role="tablist" aria-label="资产分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'memories'}
            className={tab === 'memories' ? 'active' : ''}
            onClick={() => setTab('memories')}
          >
            <Icon name="memory" size={15}/>
            长期记忆 ({vault?.memories.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'artifacts'}
            className={tab === 'artifacts' ? 'active' : ''}
            onClick={() => setTab('artifacts')}
          >
            <Icon name="file" size={15}/>
            成果作品集 ({vault?.artifacts.length ?? 0})
          </button>
        </div>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={tab === 'memories' ? '检索 Iris 记住的偏好与事实…' : '检索成果文件名或内容摘要…'}
          aria-label="检索个人资产"
        />
      </div>

      <ErrorText>{error}</ErrorText>
      {notice && <p role="status" className="success">{notice}</p>}

      {!vault && !error && <p className="muted">正在读取本机资产库…</p>}

      {vault && tab === 'memories' && (
        <div className="vault-list" role="tabpanel">
          {filteredMemories.map(mem => (
            <article key={mem.id} className="vault-card">
              <div className="vault-card-meta">
                <span>{mem.ownerName}</span>
                <small>
                  第 {mem.revision} 版 · {new Date(mem.createdAt).toLocaleDateString('zh-CN')}
                </small>
              </div>
              <p className="vault-memory-body">{mem.body}</p>
              <footer className="vault-card-actions">
                <button
                  type="button"
                  onClick={() => {
                    onQuoteMemory(mem);
                    close();
                  }}
                >
                  引用到草稿
                  <Icon name="arrow" size={13}/>
                </button>
              </footer>
            </article>
          ))}
          {!filteredMemories.length && (
            <div className="vault-empty">
              <Icon name="memory" size={30}/>
              <p>{query ? '没有找到匹配的记忆' : '还没有保存长期记忆'}</p>
              <small>在对话中告诉 Iris 你的长期偏好或重要背景，经你确认后就会沉淀在这里，随时可追溯与撤回。</small>
            </div>
          )}
        </div>
      )}

      {vault && tab === 'artifacts' && (
        <div className="vault-list" role="tabpanel">
          {filteredArtifacts.map(art => (
            <article key={art.id} className="vault-card">
              <div className="vault-card-meta">
                <strong>{art.filename}</strong>
                <small>
                  {art.conversationName} · {art.bytes.toLocaleString()} B · {new Date(art.createdAt).toLocaleDateString('zh-CN')}
                </small>
              </div>
              <p className="vault-artifact-preview">{art.preview || '（空白文档）'}</p>
              <footer className="vault-card-actions">
                <button type="button" onClick={() => {close(); onOpenArtifact(art.id);}}>
                  预览原文
                </button>
                <button
                  type="button"
                  disabled={busyId === art.id}
                  onClick={() => void copyArtifactMarkdown(art)}
                >
                  复制 Markdown
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={busyId === art.id}
                  onClick={() => void exportArtifactPoster(art)}
                >
                  导出纪要卡 PNG
                </button>
              </footer>
            </article>
          ))}
          {!filteredArtifacts.length && (
            <div className="vault-empty">
              <Icon name="file" size={30}/>
              <p>{query ? '没有找到匹配的成果作品' : '还没有保存的成果作品'}</p>
              <small>让 Iris 帮你产出计划书、复盘报告或清单附件，确认保存后会汇总到你的个人数字资产库。</small>
            </div>
          )}
        </div>
      )}

      <p className="footnote">全部数据存储于本机 SQLite，查询与浏览零模型请求、零云端上传。</p>
    </Dialog>
  );
}
