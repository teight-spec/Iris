import React, {useEffect, useRef, useState} from 'react';
import {api, command, Row} from './api';
import {Dialog, ErrorText} from './components';
import './context-handoff.css';

type Quote = {
  id: string;
  digest: string;
  text: string;
  createdAt: string;
};

type Preview = {
  conversationId: string;
  epoch: number;
  segment: number;
  receiver: {fingerprint: string; model: string; host: string};
  candidates: Quote[];
  limited?: boolean;
};

type ContextHandoffProps = {
  cid: string;
  name: string;
  prepare: () => Promise<boolean>;
  close: () => void;
  staged: () => Promise<void>;
};

export function ContextHandoff({cid, name, prepare, close, staged}: ContextHandoffProps) {
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [chosen, setChosen] = useState<Quote[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const active = useRef(true);
  const submissionLock = useRef(false);
  const identity = useRef('');
  const request = useRef({signature: '', id: ''});

  useEffect(() => () => {
    active.current = false;
    sequence.current++;
  }, []);

  useEffect(() => {
    const currentSequence = ++sequence.current;
    setLoading(true);
    setError('');

    const load = async () => {
      const isCurrent = () => active.current && currentSequence === sequence.current;
      try {
        const next = await api<Preview>('context.handoff.preview', {conversationId: cid, query});
        if (!isCurrent()) return;
        if (next.conversationId !== cid || !next.receiver?.fingerprint || !Array.isArray(next.candidates)) {
          throw Error('原话范围尚未核验。');
        }
        const nextIdentity = JSON.stringify([cid, next.epoch, next.receiver.fingerprint]);
        if (identity.current !== nextIdentity) {
          setChosen([]);
          identity.current = nextIdentity;
        }
        setPreview(next);
      } catch (e) {
        if (isCurrent()) {
          setPreview(null);
          setChosen([]);
          setError((e as Error).message);
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    };

    const timer = setTimeout(() => void load(), 180);
    return () => clearTimeout(timer);
  }, [cid, query]);

  const removeQuote = (id: string) => {
    setChosen(previous => previous.filter(quote => quote.id !== id));
  };

  const toggleQuote = (quote: Quote) => {
    setChosen(previous => previous.some(item => item.id === quote.id)
      ? previous.filter(item => item.id !== quote.id)
      : [...previous, quote]);
  };

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submissionLock.current || loading || !preview || !chosen.length) return;
    submissionLock.current = true;
    setBusy(true);
    setError('');
    try {
      if (!await prepare()) return;
      const payload = {
        conversationId: cid,
        expectedEpoch: preview.epoch,
        receiver: preview.receiver.fingerprint,
        items: chosen.map(({id, digest}) => ({id, digest})),
      };
      const signature = JSON.stringify(payload);
      if (request.current.signature !== signature) {
        request.current = {signature, id: crypto.randomUUID()};
      }
      await command('context.handoff.stage', payload, request.current.id);
      if (active.current) await staged();
    } catch (e) {
      if (active.current) {
        setChosen([]);
        setError((e as Error).message);
      }
    } finally {
      submissionLock.current = false;
      if (active.current) setBusy(false);
    }
  };

  return (
    <Dialog title="带原话开始新上下文" close={close} busy={busy} className="context-handoff-dialog">
      <form onSubmit={event => void confirm(event)}>
        <p className="handoff-receiver">
          {name}
          {preview && <>
            {' · 接收方 '}<strong>{preview.receiver.model}</strong>
            <small>{preview.receiver.host}</small>
          </>}
        </p>
        <p className="handoff-boundary">
          可选 1 至 3 条完整原话。原草稿和附件保留，点击发送后才交给本次接收模型。
        </p>
        <label htmlFor="handoff-search">搜索本会话原话</label>
        <input
          autoFocus
          id="handoff-search"
          type="search"
          maxLength={100}
          value={query}
          disabled={busy}
          onChange={event => setQuery(event.target.value)}
        />
        <p className="handoff-count" role="status">
          已选 {chosen.length} / 3{loading ? ' · 正在查找…' : ''}
        </p>
        {!!chosen.length && <details className="handoff-selected">
          <summary>查看已选原话</summary>
          {chosen.map(quote => <div key={quote.id}>
            <p>{quote.text}</p>
            <button type="button" disabled={busy} onClick={() => removeQuote(quote.id)}>
              移除这条原话
            </button>
          </div>)}
        </details>}
        <div className="handoff-candidates" aria-label="可选原话" aria-busy={loading}>
          {!loading && preview?.candidates.map(quote => {
            const checked = chosen.some(item => item.id === quote.id);
            return <label className="handoff-candidate" key={quote.id}>
              <input
                type="checkbox"
                checked={checked}
                disabled={busy || !checked && chosen.length >= 3}
                onChange={() => toggleQuote(quote)}
              />
              <span>
                <span>{quote.text}</span>
                <time>{new Date(quote.createdAt).toLocaleString('zh-CN', {
                  dateStyle: 'medium', timeStyle: 'short',
                })}</time>
              </span>
            </label>;
          })}
          {!loading && preview && !preview.candidates.length && <p>
            没有匹配的短原话。可修改搜索，或使用不带原话的新上下文。
          </p>}
        </div>
        {preview?.limited && <p className="handoff-boundary">
          仅检索当前段最近 80 次交办，每次最多显示 12 条完整短原话。
        </p>}
        <ErrorText>{error}</ErrorText>
        <footer>
          <button type="button" disabled={busy} onClick={close}>取消</button>
          <button type="submit" className="primary" disabled={busy || loading || !preview || !chosen.length}>
            {busy ? '正在建立…' : '仅建立新段，保留草稿'}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

export function HandoffSelection({handoff, disabled, clear, reconnect}: {
  handoff: Row;
  disabled: boolean;
  clear: () => void;
  reconnect: () => void;
}) {
  const offline=handoff.state==='reconnectable';
  const title=handoff.usable?'本轮带入原话 '+handoff.count+' 条':offline?'已保留 '+handoff.count+' 条原话':'所选原话已失效';
  return <div className="handoff-composer">
    <details>
      <summary>{title}</summary>
      {handoff.usable&&handoff.items?.map((quote: Row) => <p key={quote.id}>{quote.text}</p>)}
      <small>{handoff.usable?'仅随你下一次发送提供，不是长期记忆或操作授权。':
        offline?'原接收方 '+handoff.receiver.model+' · '+handoff.receiver.host:'请移除后重新选择；不会随发送带入。'}</small>
    </details>
    <div className="handoff-actions">{offline&&<button type="button" className="handoff-reconnect"
      disabled={disabled} onClick={reconnect}>重新连接原接收方</button>}
      <button type="button" disabled={disabled} onClick={clear}>移除所选原话</button></div>
  </div>;
}
