import React, {useEffect, useRef, useState} from 'react';
import {api, command} from './api';
import {Dialog, ErrorText} from './components';
import './role-return.css';

type ReturnPreview = {
  source: {
    parentRunId: string; childRunId: string; grantId: string; noticeId: string;
    artifactId: string; roleId: string; roleName: string; task: string;
    filename: string; sha256: string; body: string; bytes: number;
  };
  receiver: {model: string; endpoint: string} | null;
  instruction: string;
  fingerprint: string;
  canSend: boolean;
  reason?: string;
  maxRequests: 1;
};
type Props = {
  artifactId: string;
  conversationId: string;
  receiverKey: string;
  suspended: boolean;
  close: () => void;
  configure: () => void;
  sent: () => Promise<void>;
};

export function RoleReturnReview({artifactId, conversationId, receiverKey, suspended, close, configure, sent}: Props) {
  const [instruction, setInstruction] = useState('请把这份交件整理成可直接使用的定稿。');
  const [preview, setPreview] = useState<ReturnPreview | null>(null);
  const [display, setDisplay] = useState<ReturnPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const sequence = useRef(0);
  const live = useRef(true);
  const lock = useRef(false);
  const request = useRef({signature: '', id: ''});

  useEffect(() => {
    live.current = true;
    return () => {live.current = false; sequence.current++;};
  }, []);

  useEffect(() => {
    setDisplay(previous => previous ? {...previous, receiver: null} : previous);
  }, [receiverKey]);

  useEffect(() => {
    const seq = ++sequence.current;
    setPreview(null);
    setLoading(true);
    setError('');
    if (suspended) return;
    if (!instruction.trim()) {
      setLoading(false);
      setError('请输入定稿要求。');
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void api<ReturnPreview>('roleReturn.preview', {conversationId, artifactId, instruction})
        .then(next => {
          if (cancelled || !live.current || seq !== sequence.current) return;
          if (next.source?.artifactId !== artifactId || !next.fingerprint || next.maxRequests !== 1) {
            throw Error('这份交件尚未核验，不能发送。');
          }
          setPreview(next);
          setDisplay(next);
        })
        .catch(e => {
          if (!cancelled && live.current && seq === sequence.current) {setDisplay(null);setError(e.message);}
        })
        .finally(() => {
          if (!cancelled && live.current && seq === sequence.current) setLoading(false);
        });
    }, 180);
    return () => {cancelled = true; clearTimeout(timer);};
  }, [artifactId, conversationId, receiverKey, suspended, instruction, refresh]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (lock.current || busy || loading || !preview?.canSend || !instruction.trim()) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const payload = {conversationId, artifactId, instruction, previewFingerprint: preview.fingerprint};
      const signature = JSON.stringify(payload);
      if (request.current.signature !== signature) request.current = {signature, id: crypto.randomUUID()};
      await command('work.finishReturn', payload, request.current.id);
      if (live.current) await sent();
    } catch (e) {
      if (live.current) {
        setPreview(null);
        setDisplay(null);
        setError((e as Error).message);
      }
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  };

  if (suspended) return null;
  return <Dialog title="用交件定稿" close={close} busy={busy} className="role-return-review">
    <form onSubmit={event => void submit(event)}>
      {display && <section className="return-source" aria-label="来源交件">
        <h3>来源交件</h3>
        <p><strong>{display.source.roleName}</strong> · {display.source.filename}</p>
        <details><summary>原交办任务</summary><p>{display.source.task}</p></details>
        <details open><summary>交件完整内容 · {display.source.bytes.toLocaleString()} B</summary>
          <pre tabIndex={0} aria-label="交件完整原文">{display.source.body}</pre>
        </details>
      </section>}
      <label htmlFor="return-instruction">定稿要求</label>
      <textarea id="return-instruction" value={instruction} rows={3} maxLength={2000} disabled={busy}
        onChange={event => {setInstruction(event.target.value);setPreview(null);setLoading(true);}}/>
      <section className="return-receiver" aria-label="本次接收模型">
        <h3>本次接收模型</h3>
        {display?.receiver ? <><strong>{display.receiver.model}</strong><p>{display.receiver.endpoint}</p></>
          : <p>{loading ? '正在核对接收方…' : '模型未连接。'}</p>}
      </section>
      <p className="return-boundary">只发送所示交件和定稿要求，调用一次模型；保存文件仍需另行批准。</p>
      {loading && <p role="status" className="return-status">正在本机核对…</p>}
      {preview?.reason && !preview.canSend && <p className="return-status">{preview.reason}</p>}
      <ErrorText>{error}</ErrorText>
      <footer>
        <button type="button" disabled={busy} onClick={close}>返回交件</button>
        {error && <button type="button" disabled={busy || loading} onClick={() => setRefresh(value => value + 1)}>重新核对</button>}
        {preview && !preview.receiver && <button type="button" disabled={busy} onClick={configure}>连接模型后继续</button>}
        <button type="submit" className="primary" disabled={busy || loading || !preview?.canSend || !instruction.trim()}>
          {busy ? '正在提交…' : '发送并定稿'}
        </button>
      </footer>
    </form>
  </Dialog>;
}
