import React, {useRef, useState} from 'react';
import {api, formatMoney, type Row} from './api';
import {Avatar, Dialog, ErrorText, Icon} from './components';
import {Price} from './message-view';

export function HistoryReview({
  actions,
  render,
  busy,
}: {
  actions: Row[];
  render: (action: Row) => React.ReactNode;
  busy: boolean;
}) {
  const [selection, setSelection] = useState<Array<{id: string; signature: string}> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = (selection ?? []).flatMap(ref => {
    const action = actions.find(row => row.id === ref.id && row.signature === ref.signature);
    return action ? [action] : [];
  });
  const close = () => {
    setSelection(null);
    requestAnimationFrame(() =>
      (trigger.current ?? document.getElementById('return-to-recent'))?.focus({preventScroll: true}),
    );
  };

  return (
    <>
      {actions.length > 0 && (
        <button
          ref={trigger}
          type="button"
          className="history-review-open"
          aria-label="核对当前操作"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => setSelection(actions.map(({id, signature}) => ({id, signature})))}
        >
          <Icon name="clock" size={16} />
          <span>{actions.length} 项操作等待核对</span>
          <strong>核对</strong>
          <Icon name="chevron" size={14} />
        </button>
      )}
      {selection && (
        <Dialog title="当前待核对操作" className="history-review-dialog" close={close} busy={busy}>
          {current.length ? current.map(render) : <p role="status">这次选择的提议已处理或失效。</p>}
        </Dialog>
      )}
    </>
  );
}

export function Approval({
  action: a,
  busy,
  decide,
  stop,
}: {
  action: Row;
  busy: boolean;
  decide: (approved: boolean) => void;
  stop: () => void;
}) {
  const p = a.args;
  const titles: Record<string, string> = {
    create_role: '创建这个角色',
    delegate: '交给这个角色',
    create_artifact: '保存这份附件',
    remember: '记住这条信息',
    correct_memory: '更正这条记忆',
    forget: '撤回这条记忆',
    record_price: '记下这笔价格',
    correct_price: '更正这条记录',
    delete_price: '撤回这条价格',
    mcp_call: '调用这项远程工具',
  };

  if (!a.reviewable || !Object.hasOwn(titles, a.type)) {
    return (
      <section className="approval unverified" aria-label="提议无法核验">
        <h3>提议无法核验</h3>
        <p>当前记录与原提议不一致，本次操作尚未执行。</p>
        <button type="button" onClick={stop} disabled={busy}>
          结束这次请求
        </button>
      </section>
    );
  }

  return (
    <section className="approval" aria-label={titles[a.type] ?? '核对操作'}>
      <div className="approval-label">
        <span />
        等待你确认
      </div>
      <h3>{titles[a.type] ?? '核对操作'}</h3>
      {a.type === 'create_role' ? (
        <>
          <strong>{p.name}</strong>
          <p>{p.purpose}</p>
          <small>使用当前 API 的角色，不会安装或创建独立模型。</small>
        </>
      ) : a.type === 'delegate' ? (
        <>
          <div className="recipient">
            <Avatar name={p.recipient?.name ?? '角色'} seed={p.recipient?.avatar ?? 1} />
            <strong>交给 {p.recipient?.name ?? '此角色'}</strong>
          </div>
          <p>{p.task}</p>
          {p.recipient?.purpose && (
            <details>
              <summary>角色职责</summary>
              <p>{p.recipient.purpose}</p>
            </details>
          )}
          {p.synthesizeResult && (
            <p className="synthesis-consent">
              同意角色完成后由 Iris 在本任务预算内汇成最终成果，最多追加两次模型请求；新附件仍需核对。
            </p>
          )}
          <small>
            {p.handoff
              ? '同时共享以下本次输入快照及角色设定；不共享其他会话历史。'
              : '分享本段任务、角色设定及下列明确选择的记忆（若有），结果返回 Iris。'}
          </small>
          {p.selectedMemories?.map((m: Row) => (
            <details key={m.id} open className="handoff-preview">
              <summary>选择的记忆 · 版本 {m.revision}</summary>
              <blockquote>{m.body}</blockquote>
              <SharedMemorySource memory={m} />
            </details>
          ))}
          {p.handoff && (
            <details open className="handoff-preview">
              <summary>本次共享资料{p.handoff.attachment ? ' · ' + p.handoff.attachment.filename : ''}</summary>
              <blockquote>{p.handoff.body}</blockquote>
              {p.handoff.attachment && <pre>{p.handoff.attachment.text}</pre>}
            </details>
          )}
        </>
      ) : a.type === 'create_artifact' ? (
        <>
          <strong>{p.filename}</strong>
          <pre className="proposal">{p.body}</pre>
        </>
      ) : a.type === 'correct_memory' ? (
        <>
          <del>{p.current?.body}</del>
          <blockquote>{p.body}</blockquote>
          <small>更正后旧版本依赖会失效，原聊天保留。</small>
        </>
      ) : a.type === 'remember' ? (
        <blockquote>{p.body}</blockquote>
      ) : a.type === 'record_price' ? (
        <>
          <strong>
            {p.item} · {formatMoney(Math.round(p.amount * 100), p.currency)}
          </strong>
          <p>
            {[
              p.quantity !== undefined && p.quantity !== null
                ? [p.quantity, p.unit].filter(x => x != null && x !== '').join(' ')
                : '数量未提供',
              p.spec,
              p.date,
              p.channel,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </>
      ) : a.type === 'correct_price' ? (
        <>
          <Price record={p.current} />
          {(() => {
            const changes: string[] = [];
            if (p.item !== undefined && p.item !== p.current?.item) {
              changes.push(`品名：${p.current?.item ?? '无'} → ${p.item}`);
            }
            if (p.amount !== undefined || (p.currency !== undefined && p.currency !== p.current?.currency)) {
              const nextCurrency = p.currency ?? p.current?.currency;
              const nextAmount = p.amount !== undefined ? Math.round(p.amount * 100) : p.current?.amount_minor;
              const oldFormatted =
                p.current?.amount_minor !== undefined ? formatMoney(p.current.amount_minor, p.current.currency) : '未填';
              const newFormatted = nextAmount !== undefined ? formatMoney(nextAmount, nextCurrency) : String(nextCurrency ?? '');
              changes.push(`金额：${oldFormatted} → ${newFormatted}`);
            }
            if (p.quantity !== undefined && p.quantity !== p.current?.quantity) {
              changes.push(`数量：${p.current?.quantity ?? '未提供'} → ${p.quantity ?? '未提供'}`);
            }
            if (p.unit !== undefined && p.unit !== p.current?.unit) {
              changes.push(`单位：${p.current?.unit || '无'} → ${p.unit || '无'}`);
            }
            if (p.date !== undefined && p.date !== p.current?.date) {
              changes.push(`日期：${p.current?.date || '无'} → ${p.date || '无'}`);
            }
            if (p.channel !== undefined && p.channel !== p.current?.channel) {
              changes.push(`渠道：${p.current?.channel || '无'} → ${p.channel || '无'}`);
            }
            return (
              <p>
                更正为：{changes.length ? changes.join(' · ') : '本次明确提供的内容'}
              </p>
            );
          })()}
        </>
      ) : a.type === 'mcp_call' ? (
        <>
          <strong>{p.toolName}</strong>
          <p className="destination">{p.endpoint}</p>
          <pre>{JSON.stringify(p.input, null, 2)}</pre>
          <small>只发送这些参数，不共享聊天、文件或模型密钥。远端可能收费，停止不保证回滚。</small>
        </>
      ) : (
        <>
          <p>{p.current?.body ?? p.current?.item}</p>
          <small>原聊天仍可查看，后续任务将停用这条记录。</small>
        </>
      )}
      <details>
        <summary>来源与范围</summary>
        <blockquote>{a.source_body}</blockquote>
      </details>
      <footer>
        <button type="button" disabled={busy} onClick={() => decide(false)}>
          拒绝
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => decide(true)}>
          允许这一次
          <Icon name="check" size={15} />
        </button>
      </footer>
    </section>
  );
}

export function SharedMemorySource({memory: m}: {memory: Row}) {
  const [source, setSource] = useState<Row | null>(null);
  const [error, setError] = useState('');

  return (
    <>
      <small>
        保存于 {new Date(m.createdAt).toLocaleString('zh-CN', {dateStyle: 'medium', timeStyle: 'short'})}
      </small>
      <button
        type="button"
        className="source-button"
        onClick={() =>
          void api('source.read', {sourceId: m.sourceId})
            .then(setSource)
            .catch(err => setError((err as Error).message))
        }
      >
        核对来源原话
      </button>
      {source && <blockquote>{source.body}</blockquote>}
      <ErrorText>{error}</ErrorText>
    </>
  );
}
