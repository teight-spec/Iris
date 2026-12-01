import {Markdown} from './markdown';
import type {CorrectionField} from './connection-presets';
import React, {useEffect, useRef, useState} from 'react';
import {api, command, Row} from './api';
import {Dialog, ErrorText} from './components';
import {usageMoney} from './usage-view';
import './first-document.css';

type RetryWork = {conversationId: string; runId: string};
type DocumentWork = {conversationId: string; messageId: string};
type OriginalInput = {text: string; attachment?: {filename: string; text: string} | null};
type RetryPreview = RetryWork & {
  source: OriginalInput | null;
  receiver: {model: string; endpoint: string} | null;
  fingerprint: string | null;
  canSend: boolean;
  reason?: string;
  maxRequests: 1;
  failure: {code: string; category: string; heldUpperCost: number; unknownCost: boolean;
    guide?: {title: string; detail: string; status: number | null; field: CorrectionField | null} | null;
    attempted?: {model: string; endpoint: string} | null;
  } | null;
};
type DocumentPreview = {
  messageId: string;
  source: OriginalInput;
  body: string;
  fingerprint: string;
  filename: string;
  savedArtifactId: string | null;
  model: {model: string; endpoint: string};
};

function Original({source}: {source: OriginalInput}) {
  return <section className="first-original" aria-label="本次原始输入">
    <h3>本次原始输入</h3>
    <pre tabIndex={0} aria-label="原始要求完整内容">{source.text}</pre>
    {source.attachment && <details open>
      <summary>原附件 · {source.attachment.filename}</summary>
      <pre tabIndex={0} aria-label="原附件完整内容">{source.attachment.text}</pre>
    </details>}
  </section>;
}

export function FirstRetryReview({work, onConnect, suspended, connectionReviewed, close, retried}: {
  work: RetryWork;
  onConnect: (field: CorrectionField | null) => void;
  suspended: boolean;
  connectionReviewed: boolean;
  close: () => void;
  retried: (result: Row) => void | Promise<void>;
}) {
  const [preview, setPreview] = useState<RetryPreview | null>(null);
  const [display, setDisplay] = useState<RetryPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0), live = useRef(true), lock = useRef(false);
  const request = useRef({signature: '', id: ''});
  useEffect(() => {
    live.current = true;
    return () => {live.current = false; sequence.current++;};
  }, []);
  useEffect(() => {setDisplay(null);request.current={signature:'',id:''};}, [work.conversationId,work.runId]);
  useEffect(() => {
    const seq = ++sequence.current;
    setPreview(null); setLoading(true); setError('');
    if (suspended) return;
    void api<RetryPreview>('firstRetry.preview', work).then(next => {
      if (!live.current || seq !== sequence.current) return;
      if (next.conversationId !== work.conversationId || next.runId !== work.runId || next.maxRequests !== 1) {
        throw Error('这次输入的来源尚未核验。');
      }
      setPreview(next); setDisplay(next);
    }).catch(e => {
      if (live.current && seq === sequence.current) {setDisplay(null);setError(e.message);}
    }).finally(() => {if (live.current && seq === sequence.current) setLoading(false);});
    return () => {sequence.current++;};
  }, [work.conversationId, work.runId, suspended, revision]);

  const send = async () => {
    if (lock.current || loading || !preview?.canSend || !preview.source || !preview.fingerprint) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const latest = await api<RetryPreview>('firstRetry.preview', work);
      if (!live.current) return;
      if (!latest.canSend || latest.fingerprint !== preview.fingerprint) {
        setPreview(latest); setDisplay(latest);
        throw Error('接收方或原件状态已变化，请重新核对后再确认。');
      }
      const payload = {...work, previewFingerprint: preview.fingerprint};
      const signature = JSON.stringify(payload);
      if (request.current.signature !== signature) request.current = {signature, id: crypto.randomUUID()};
      const result = await command('work.retryFirst', payload, request.current.id);
      if (live.current) await retried(result);
    } catch (e) {
      if (live.current) {setPreview(null);setDisplay(null);setError((e as Error).message);}
    } finally {lock.current = false;if (live.current) setBusy(false);}
  };

  const attempted=display?.failure?.attempted;
  const current=preview?.receiver;
  const sameReceiver=!!attempted && attempted.model===current?.model && attempted.endpoint===current.endpoint;
  const repairFirst=!!preview?.failure?.guide?.field && !connectionReviewed && (!attempted || sameReceiver || !current);
  if (suspended) return null;
  return <Dialog title="取回这次输入" close={close} busy={busy} className="first-document-review">
    {display?.failure?.guide && <section className="failure-diagnosis" aria-label="上次请求">
      <h3>{display.failure.guide.title}{display.failure.guide.status && <small>HTTP {display.failure.guide.status}</small>}</h3>
      <p>{display.failure.guide.detail}</p>
      {attempted && !sameReceiver && <div className="attempted-receiver"><strong>上次接收模型 · {attempted.model}</strong><span>{attempted.endpoint}</span></div>}
    </section>}
    {display?.source && <Original source={display.source}/>}
    {display?.failure && <p className="first-review-note">上次请求费用未确认，保守占额 {usageMoney(display.failure.heldUpperCost)}，不是实际账单。</p>}
    <section className="first-receiver" aria-label="本次接收模型"><h3>本次接收模型</h3>
      {preview?.receiver ? <><strong>{preview.receiver.model}</strong><p>{preview.receiver.endpoint}</p></>
        : <p>{loading ? '正在核对接收方…' : '请先连接模型。'}</p>}
    </section>
    <p className="first-review-note">只发送上述原文和附件，重新请求一次文字回复；不带旧对话，不调用工具。旧请求不会重放。</p>
    {loading && <p role="status" className="first-review-note">正在本机核对…</p>}
    {!loading && preview?.reason && <p className="first-review-note">{preview.reason}</p>}
    <ErrorText>{error}</ErrorText>
    <footer>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      {error && <button type="button" disabled={busy || loading} onClick={() => setRevision(v => v + 1)}>重新核对</button>}
      <button type="button" className={repairFirst?'primary':undefined} disabled={busy || loading} onClick={() => onConnect(preview?.failure?.guide?.field ?? null)}>修正连接</button>
      <button type="button" className={repairFirst?undefined:'primary'} disabled={busy || loading || !preview?.canSend || !preview.source || !preview.fingerprint} onClick={() => void send()}>{busy ? '正在提交…' : '用原文重试'}</button>
    </footer>
  </Dialog>;
}

function DocumentBody({body}:{body:string}) {
  const head=body.slice(0,16000).split('\n',160).join('\n');
  return <section className="first-document-body" aria-label="文稿正文">
    <article className="document-preview-page" tabIndex={0}><Markdown body={head}/></article>
    {head.length<body.length&&<small>排版预览显示开头，可展开完整原文。</small>}
    <details><summary>查看 Markdown 原文</summary><pre tabIndex={0} aria-label="文稿完整正文">{body}</pre></details>
  </section>;
}

export function ReplyDocumentReview({work, close, saved}: {
  work: DocumentWork;
  close: () => void;
  saved: (artifactId: string) => void | Promise<void>;
}) {
  const [preview, setPreview] = useState<DocumentPreview | null>(null);
  const [filename, setFilename] = useState('');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const sequence = useRef(0), live = useRef(true), lock = useRef(false), edited = useRef(false);
  const request = useRef({signature: '', id: ''});
  useEffect(() => {live.current = true;return () => {live.current = false;sequence.current++;};}, []);
  useEffect(() => {edited.current=false;setFilename('');request.current={signature:'',id:''};}, [work.conversationId,work.messageId]);
  useEffect(() => {
    const seq = ++sequence.current;
    setLoading(true);setPreview(null);setError('');
    void api<DocumentPreview>('document.preview', work).then(next => {
      if (!live.current || seq !== sequence.current) return;
      if (next.messageId !== work.messageId || !next.fingerprint || typeof next.body !== 'string' || !next.source) throw Error('回复及来源尚未核验。');
      setPreview(next);if (!edited.current) setFilename(next.filename);
    }).catch(e => {if (live.current && seq === sequence.current) setError(e.message);})
      .finally(() => {if (live.current && seq === sequence.current) setLoading(false);});
    return () => {sequence.current++;};
  }, [work.conversationId, work.messageId, revision]);
  const validFilename = /^[^/\\\x00-\x1f]{1,100}\.(md|txt)$/i.test(filename) && !filename.startsWith('.') && new TextEncoder().encode(filename).length<=255 && !/[:\u202a-\u202e\u2066-\u2069]/u.test(filename);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();if (lock.current || loading || !preview || !validFilename) return;
    lock.current = true;setBusy(true);setError('');
    try {
      const payload = {...work, filename, previewFingerprint: preview.fingerprint};
      const signature = JSON.stringify(payload);
      if (request.current.signature !== signature) request.current = {signature, id: crypto.randomUUID()};
      const result = await command('document.saveReply', payload, request.current.id);
      if (typeof result.artifactId !== 'string') throw Error('文稿保存结果尚未核验，请重新查看原回复。');
      if (live.current) await saved(result.artifactId);
    } catch (e) {if (live.current) {setPreview(null);setError((e as Error).message);}}
    finally {lock.current = false;if (live.current) setBusy(false);}
  };
  return <Dialog title="存为文稿" close={close} busy={busy} className="first-document-review">
    <form onSubmit={event => void save(event)}>
      {preview && <>
        <DocumentBody body={preview.body}/>
        <details className="first-document-source"><summary>查看本次原始输入</summary><Original source={preview.source}/></details>
        <p className="first-review-note">生成模型 · {preview.model.model}<br/>{preview.model.endpoint}</p>
        {preview.savedArtifactId && <p className="first-review-note" role="status">这条回复已有文稿。再次确认会打开同一份文件。</p>}
      </>}
      <label htmlFor="reply-document-filename">文件名</label>
      <input id="reply-document-filename" value={filename} maxLength={104} disabled={busy || !!preview?.savedArtifactId} onChange={event => {edited.current = true;setFilename(event.target.value);}}/>
      {filename && !validFilename && <p className="first-review-note">请使用普通 .md 或 .txt 文件名，不含路径。</p>}
      <p className="first-review-note">仅在本机保存此回复，不追加模型请求。来源标记本次输入；普通回复可能同时使用有效历史和记忆。</p>
      {loading && <p role="status" className="first-review-note">正在本机核对…</p>}<ErrorText>{error}</ErrorText>
      <footer>
        <button type="button" disabled={busy} onClick={close}>取消</button>
        {error && <button type="button" disabled={busy || loading} onClick={() => setRevision(v => v + 1)}>重新核对</button>}
        <button type="submit" className="primary" disabled={busy || loading || !preview || !validFilename}>{busy ? '正在保存…' : preview?.savedArtifactId ? '查看已存文稿' : '确认存为文稿'}</button>
      </footer>
    </form>
  </Dialog>;
}
