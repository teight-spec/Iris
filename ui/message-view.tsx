import {useState} from 'react';
import {api, formatMoney, stateName, type Row} from './api';
import {Avatar, Icon} from './components';
import type {TextFile} from './draft-book';
import {Markdown} from './markdown';
import {MemorySlip, type RecordSelection} from './record-inline';

export function TaskOutcome({run, open}: {run: Row; open: () => void}) {
  const reason = String(run.reason ?? '').replace(/^[A-Z_0-9]+[：:]\s*/u, '');
  const guide = run.firstFailure?.guide;
  const summary = guide ? guide.title + (guide.status ? ' · HTTP ' + guide.status : '') : reason || stateName[run.state];

  return (
    <aside className="outcome message-outcome" aria-label="任务结束记录">
      <Icon name={run.state === 'cancelled' ? 'stop' : 'clock'} size={15} />
      <span>
        {summary}
        {guide && <small>{guide.detail}</small>}
        {run.decisionNotes?.[0] && <small>{run.decisionNotes[0].text}</small>}
      </span>
      <button type="button" className="record-link" onClick={open}>
        执行记录
        <Icon name="chevron" size={13} />
      </button>
    </aside>
  );
}

export function Message({
  message: m,
  conversation: c,
  go,
  openArtifact,
  openRecord,
  showFile,
  reviewDocument,
}: {
  message: Row;
  reviewDocument: (id: string) => void;
  showFile: (file: TextFile) => void;
  conversation?: Row;
  go: (id: string) => void;
  openArtifact: (id: string) => void;
  openRecord: (kind: RecordSelection['kind'], id: string) => void;
}) {
  const a = m.attachment;
  return (
    <article
      className={'message ' + m.role}
      data-message-id={m.id}
      aria-label={
        m.role === 'user'
          ? a?.type === 'delegated_task'
            ? 'Iris 的交办'
            : '你的消息'
          : m.role === 'system'
            ? '操作记录'
            : (m.actor_name ?? c?.name ?? 'Iris') + ' 的回复'
      }
    >
      {m.role === 'assistant' && <Avatar seed={c?.kind === 'price' && m.actor_name === 'Iris' ? 0 : c?.avatar ?? 0} size={30} />}
      <div className="message-content">
        {m.role !== 'system' && (
          <div className="message-meta">
            {a?.type === 'delegated_task' && <Avatar seed={0} size={20} />}
            <strong>
              {m.role === 'user' ? (a?.type === 'delegated_task' ? 'Iris 交办' : '你') : (m.actor_name ?? c?.name ?? 'Iris')}
            </strong>
            <time>{new Date(m.created_at).toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'})}</time>
            {m.status === 'partial' && <small>未完整结束</small>}
            {m.role === 'assistant' && m.status !== 'streaming' && (
              <button type="button" className="message-source" onClick={() => openRecord('reply', m.id)}>
                <Icon name="layers" size={13} />
                回复依据
              </button>
            )}
          </div>
        )}
        {a?.type === 'delegated_task' ? (
          <div className="delegated-brief">
            <p>{a.task ?? m.body.split(/\n\n\[/)[0]}</p>
            <details>
              <summary>共享资料{a.sharedMemories?.length ? ' · ' + a.sharedMemories.length + ' 条记忆' : ''}</summary>
              {a.sharedMemories?.length > 0 && (
                <ul>
                  {a.sharedMemories.map((body: string, i: number) => (
                    <li key={i}>{body}</li>
                  ))}
                </ul>
              )}
              <pre>{a.sharedInput ?? m.body}</pre>
            </details>
          </div>
        ) : a?.type === 'work_revision' ? (
          <div className="revision-message">
            <small>按修正继续 · 第 {a.revision} 版</small>
            <p>{a.changes ?? '已确认的新任务条件'}</p>
            <details>
              <summary>本次采用的资料</summary>
              <ul>
                {a.memories?.map((fact: Row, i: number) => (
                  <li key={i}>{fact.body}</li>
                ))}
              </ul>
            </details>
          </div>
        ) : (
          m.body &&
          a?.type !== 'memory' && (
            <div className="message-text">{m.role === 'assistant' ? <Markdown body={m.body} /> : m.body}</div>
          )
        )}
        {m.savedReplyDocument && (
          <button type="button" className="message-document-action" onClick={() => openArtifact(m.savedReplyDocument)}>
            <Icon name="file" size={15} />
            已存文稿
          </button>
        )}
        {m.canReviewDocument && (
          <button type="button" className="message-document-action" onClick={() => reviewDocument(m.id)}>
            <Icon name="file" size={15} />
            存为文稿
          </button>
        )}
        {!m.body && m.status === 'streaming' && (
          <span className="typing" aria-label="正在回复">
            •••
          </span>
        )}
        {a?.filename &&
          a.type !== 'artifact' &&
          (typeof a.text === 'string' ? (
            <button
              className="submitted-file"
              type="button"
              onClick={() => showFile({filename: a.filename, text: a.text})}
            >
              <Icon name="file" size={15} />
              {a.filename}
              <Icon name="chevron" size={12} />
            </button>
          ) : (
            <small className="attached-label">{a.filename}</small>
          ))}
        {a?.type === 'artifact' && (
          <button type="button" className="artifact-link" onClick={() => openArtifact(a.artifactId)}>
            <span className="file-symbol">
              <Icon name="file" />
            </span>
            <span>
              <strong>{a.filename}</strong>
              <small>
                {typeof a.bytes === 'number' && Number.isFinite(a.bytes) ? `${a.bytes.toLocaleString()} B · ` : ''}
                已存入 Iris
              </small>
            </span>
            <Icon name="chevron" size={16} />
          </button>
        )}
        {a?.type === 'role_created' && (
          <button type="button" className="inline-result" onClick={() => go(a.roleId)}>
            <Avatar seed={2} size={25} />
            <span>
              {a.name}
              <small>API 角色 · 已创建</small>
            </span>
            <Icon name="arrow" size={16} />
          </button>
        )}
        {a?.type === 'delegation' && (
          <button type="button" className="inline-result" onClick={() => go(a.roleId)}>
            <Icon name="arrow" size={16} />
            <span>
              已交给 {a.roleName}
              <small>{a.task}</small>
            </span>
          </button>
        )}
        {a?.type === 'role_result' && (
          <div className="role-return">
            <header>
              <span>角色返回</span>
              <strong>{a.roleName}</strong>
              <button type="button" onClick={() => go(a.roleId)}>
                查看会话
                <Icon name="chevron" size={13} />
              </button>
            </header>
            <details>
              <summary>{a.complete ? '原始结果' : '部分结果'}</summary>
              <pre>{a.body || '没有完整文字结果。'}</pre>
            </details>
            {a.artifacts?.map((f: Row) => (
              <button type="button" key={f.id} onClick={() => openArtifact(f.id)}>
                {f.filename}
              </button>
            ))}
          </div>
        )}
        {a?.type === 'memory' && <MemorySlip message={m} onOpen={() => openRecord('memory', m.id)} />}
        {a?.type === 'price_receipt' && <Price record={a.record} state={m.priceState} />}
        {a?.type === 'mcp_result' && (
          <details className="receipt">
            <summary>
              远程返回 · {a.tool}
              {a.isError ? ' · 错误' : ''}
            </summary>
            <small>{a.endpoint} · 未信任文本</small>
            <pre>{a.text}</pre>
          </details>
        )}
      </div>
    </article>
  );
}

export function Price({record: p, state}: {record?: Row; state?: string}) {
  const [source, setSource] = useState<Row | null>(null);
  const [error, setError] = useState('');

  if (state === 'withdrawn') return <p className="price-receipt">这条价格记录已撤回。</p>;
  if (!p || state === 'unknown') return <p className="price-receipt">这条价格记录待核实。</p>;
  let fields: Row = {};
  try {
    fields = JSON.parse(p.field_sources ?? '{}');
  } catch {
    // Ignore malformed field_sources.
  }

  return (
    <div className="price-receipt">
      {state === 'updated' && <small>历史收据 · 已有更正</small>}
      <header>
        <strong>{p.item}</strong>
        <span>{formatMoney(p.amount_minor, p.currency)}</span>
      </header>
      <p>
        {[
          p.spec,
          p.quantity !== null && fields.quantity
            ? [p.quantity, p.unit].filter(x => x != null && x !== '').join(' ')
            : '数量未提供',
          p.date ?? '日期未提供',
          p.channel,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <details
        onToggle={e => {
          if (e.currentTarget.open && !source) {
            void api('source.read', {sourceId: p.source_id})
              .then(setSource)
              .catch(err => setError((err as Error).message));
          }
        }}
      >
        <summary>
          {p.revision > 1 ? '查看此次修订的原话' : '查看购买原话'} · 第 {p.revision} 版
        </summary>
        <blockquote>{source?.body || error || '正在读取…'}</blockquote>
      </details>
    </div>
  );
}
