import React, {useEffect, useRef, useState} from 'react';
import {api, Row} from './api';
import {ErrorText} from './components';

export function LocalBindings({changed}: {changed: () => void}) {
  const [bindings, setBindings] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const reload = async () => {
    const result = await api('rooms.bindings');
    if (alive.current) setBindings(result.bindings);
  };
  useEffect(() => {
    alive.current = true;
    void reload().catch(e => setError(e.message)).finally(() => setLoading(false));
    return () => {alive.current = false;};
  }, []);
  return <section className="local-bindings" aria-label="具名本机模型">
    <h3>具名本机模型</h3>
    <p className="footnote">每个名字分别绑定模型。核验只检查指定的本机服务，不生成回复；不会安装模型。绑定不改变 Iris 主聊的连接。</p>
    {loading && <p role="status">正在读取本机绑定…</p>}
    {!loading && !error && !bindings.length && <p className="footnote">暂无可绑定的具名本机模型。</p>}
    {bindings.map(binding => <Binding key={binding.identityId} binding={binding} saved={async () => {await reload();changed();}}/>)}
    <ErrorText>{error}</ErrorText>
  </section>;
}

function Binding({binding, saved}: {binding: Row; saved: () => Promise<void>}) {
  const [endpoint, setEndpoint] = useState(binding.endpoint ?? '');
  const [model, setModel] = useState(binding.model ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  useEffect(() => {setEndpoint(binding.endpoint ?? '');setModel(binding.model ?? '');}, [binding.endpoint,binding.model]);
  const update = async (unbind = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);setError('');setNotice('');
    try {
      await api(unbind ? 'rooms.unbind' : 'rooms.bind', unbind
        ? {identityId: binding.identityId}
        : {identityId: binding.identityId, endpoint: endpoint.trim(), model: model.trim()});
      await saved();
      setNotice(unbind ? '绑定已解除。' : '模型已核验并绑定，尚未开始讨论。');
    } catch (e) {setError((e as Error).message);}
    finally {lock.current = false;setBusy(false);}
  };
  return <details className="local-binding">
    <summary><strong>{binding.name}</strong><span>{binding.model ? binding.model+(binding.checking?' · 正在核验':binding.available===false?' · 待核验':'') : '未绑定'}</span></summary>
    {binding.verifiedAt && <p className="footnote">上次核验 {new Date(binding.verifiedAt).toLocaleString('zh-CN')}</p>}
    <label>{binding.name} 的本机地址
      <input type="url" value={endpoint} placeholder="http://127.0.0.1:11434/v1/chat/completions" disabled={busy} onChange={e => {setEndpoint(e.target.value);setNotice('');}}/>
    </label>
    <label>{binding.name} 的模型 ID
      <input value={model} maxLength={150} disabled={busy} onChange={e => {setModel(e.target.value);setNotice('');}}/>
    </label>
    <div className="actions">
      {binding.model && <button type="button" disabled={busy} onClick={() => void update(true)}>解除 {binding.name} 绑定</button>}
      <button type="button" disabled={busy || !endpoint.trim() || !model.trim()} onClick={() => void update()}>{busy ? '正在处理…' : '核验并绑定 '+binding.name}</button>
    </div>
    <ErrorText>{error}</ErrorText>
    {notice && <p role="status" className="footnote">{notice}</p>}
  </details>;
}
