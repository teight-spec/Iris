import React, {useEffect, useRef, useState} from 'react';
import {api, type Row} from './api';
import {Dialog, ErrorText} from './components';
import {CONNECTION_PRESETS, FLASH_REFERENCE, isOfficialFlash, type CorrectionField} from './connection-presets';
import './connection-form.css';
import {DictationSettings} from './dictation';
import {LocalBindings} from './local-bindings';
import {MonthlyUsageRows} from './usage-view';

export function Settings({
  tab = '连接',
  close,
  changed,
  conversationId = 'iris',
  onConnected,
  returnToReview = false,
  correction = null,
}: {
  tab?: string;
  close: () => void;
  changed: () => void;
  conversationId?: string;
  onConnected?: () => void;
  returnToReview?: boolean;
  correction?: CorrectionField | null;
}) {
  const tabs = ['连接', '工具 MCP', '用量', '数据', '能力'];
  const [active, setActive] = useState(tab);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width:760px)').matches);
  const pane = useRef<HTMLElement>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const index = tabs.indexOf(active);

  useEffect(() => {
    const media = window.matchMedia('(max-width:760px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [active]);

  const move = (event: React.KeyboardEvent, i: number) => {
    let next = i;
    if (['ArrowRight', 'ArrowDown'].includes(event.key)) next = (i + 1) % tabs.length;
    else if (['ArrowLeft', 'ArrowUp'].includes(event.key)) next = (i + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    setActive(tabs[next]);
    buttons.current[next]?.focus();
  };

  return (
    <Dialog title="设置" close={close} wide className="settings-dialog">
      <div className="settings">
        <nav role="tablist" aria-label="设置分类" aria-orientation={narrow ? 'horizontal' : 'vertical'}>
          {tabs.map((x, i) => (
            <button
              type="button"
              key={x}
              ref={element => {
                buttons.current[i] = element;
              }}
              role="tab"
              id={'settings-tab-' + i}
              aria-selected={active === x}
              aria-controls={'settings-panel-' + i}
              tabIndex={active === x ? 0 : -1}
              onKeyDown={e => move(e, i)}
              onClick={() => setActive(x)}
            >
              {x}
            </button>
          ))}
        </nav>
        <section
          ref={pane}
          className="settings-content"
          role="tabpanel"
          id={'settings-panel-' + index}
          aria-labelledby={'settings-tab-' + index}
          tabIndex={0}
        >
          {active === '连接' ? (
            <Connection
              changed={changed}
              cid={conversationId}
              correction={correction}
              onConnected={onConnected}
              returnToReview={returnToReview}
            />
          ) : active === '工具 MCP' ? (
            <Mcp />
          ) : active === '用量' ? (
            <Usage />
          ) : active === '数据' ? (
            <Data changed={changed} />
          ) : (
            <Capabilities />
          )}
        </section>
      </div>
    </Dialog>
  );
}

function Connection({
  changed,
  cid,
  onConnected,
  returnToReview,
  correction,
}: {
  changed: () => void;
  cid: string;
  onConnected?: () => void;
  returnToReview: boolean;
  correction: CorrectionField | null;
}) {
  const [current, setCurrent] = useState<Row | null>(null);
  const [saved, setSaved] = useState(false);
  const [service, setService] = useState('');
  const [endpoint, setEndpoint] = useState('https://api.openai.com/v1/chat/completions');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [contextTokens, setContextTokens] = useState(16000);
  const [outputTokens, setOutputTokens] = useState(1024);
  const [allowLocal, setAllowLocal] = useState(false);
  const [consent, setConsent] = useState(false);
  const [persist, setPersist] = useState(false);
  const [useSaved, setUseSaved] = useState(false);
  const [continueContext, setContinue] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<Row | null>(null);

  const probeTicket = useRef<string | null>(null);
  const submitLock = useRef(false);
  const edited = useRef(false);
  const origins = useRef({input: 'empty', output: 'empty'});
  const official = isOfficialFlash(endpoint, model);

  const cancelProbe = () => {
    const ticket = probeTicket.current;
    probeTicket.current = null;
    setProbing(false);
    if (ticket) void api('connect.probe.cancel', {probeId: ticket}).catch(() => {});
  };

  useEffect(
    () => () => {
      const ticket = probeTicket.current;
      probeTicket.current = null;
      if (ticket) void api('connect.probe.cancel', {probeId: ticket}).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void api('snapshot')
      .then(r => {
        if (!active) return;
        setCurrent(r.connection ?? {});
        const p = r.connection?.profile;
        if (p && !edited.current) {
          setEndpoint(p.endpoint);
          setModel(p.model);
          setAllowLocal(!!p.local);
          setInput(String(p.inputPrice));
          setOutput(String(p.outputPrice));
          origins.current = {
            input:
              isOfficialFlash(p.endpoint, p.model) && String(p.inputPrice) === FLASH_REFERENCE.inputPrice
                ? 'preset'
                : 'user',
            output:
              isOfficialFlash(p.endpoint, p.model) && String(p.outputPrice) === FLASH_REFERENCE.outputPrice
                ? 'preset'
                : 'user',
          };
          setContextTokens(p.contextTokens);
          setOutputTokens(p.outputTokens);
          setService(isOfficialFlash(p.endpoint, p.model) ? 'deepseek' : 'custom');
        }
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    void api('vault.status')
      .then(r => {
        if (active) setSaved(r.saved);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const correctionFocused = useRef(false);
  useEffect(() => {
    if (!current?.configured || !service || !correction || correctionFocused.current) return;
    const field = document.getElementById('iris-connection-' + correction) as HTMLInputElement | null;
    if (!field || field.disabled) return;
    const details = field.closest('details');
    if (details) details.open = true;
    field.focus();
    correctionFocused.current = true;
  }, [current?.configured, service, correction]);

  const resetReceiver = () => {
    edited.current = true;
    cancelProbe();
    setProbe(null);
    setConsent(false);
    setContinue(false);
    setUseSaved(false);
    setPersist(false);
    setKey('');
    setNotice('');
  };

  const removePresetPrices = () => {
    if (origins.current.input === 'preset') {
      setInput('');
      origins.current.input = 'empty';
    }
    if (origins.current.output === 'preset') {
      setOutput('');
      origins.current.output = 'empty';
    }
  };

  const chooseService = (id: string) => {
    const preset = CONNECTION_PRESETS.find(p => p.id === id);
    if (!preset) return;
    resetReceiver();
    setService(id);
    setEndpoint(preset.endpoint);
    setModel(preset.model);
    setAllowLocal(preset.local);
    if (id === 'deepseek') {
      if (!input) {
        setInput(FLASH_REFERENCE.inputPrice);
        origins.current.input = 'preset';
      }
      if (!output) {
        setOutput(FLASH_REFERENCE.outputPrice);
        origins.current.output = 'preset';
      }
    } else {
      removePresetPrices();
    }
  };

  const check = async () => {
    if (probeTicket.current) return;
    const probeId = crypto.randomUUID();
    probeTicket.current = probeId;
    setProbing(true);
    setProbe(null);
    try {
      const result = await api('connect.probe', {probeId, endpoint, allowLoopback: allowLocal});
      if (probeTicket.current === probeId) setProbe(result);
    } catch (e) {
      if (probeTicket.current === probeId) setProbe({message: (e as Error).message});
    } finally {
      if (probeTicket.current === probeId) {
        probeTicket.current = null;
        setProbing(false);
      }
    }
  };

  const validPrice = (value: string) =>
    value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 10000;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitLock.current || busy || !consent) return;
    if (!endpoint.trim() || !model.trim() || !validPrice(input) || !validPrice(output)) {
      setError('请核对接收地址、模型 ID 和两项估算单价。');
      return;
    }
    if (official && !useSaved && !key.trim()) {
      setError('请输入此连接的 API key。');
      return;
    }
    submitLock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('connect', {
        endpoint,
        model,
        allowLoopback: allowLocal,
        apiKey: key,
        inputPrice: Number(input),
        outputPrice: Number(output),
        contextTokens,
        outputTokens,
        saveKey: persist,
        useSavedKey: useSaved,
        continueContextFor: continueContext ? cid : null,
      });
      setCurrent({...current, configured: true, connected: true});
      setNotice('连接配置已保存，尚未发送消息。');
      changed();
      onConnected?.();
    } catch (e) {
      setError(
        (e as Error).message +
          (useSaved ? '；请核对保存的密钥或改为本次输入。' : '；输入的密钥已清空，请重新填写。'),
      );
    } finally {
      setKey('');
      setBusy(false);
      submitLock.current = false;
    }
  };

  return (
    <div className="connection-form">
      <h3>连接模型</h3>
      <p className="muted">保存后回到当前工作，不会自动发送。</p>
      {current === null && !error ? (
        <p role="status" className="footnote">
          正在读取连接配置…
        </p>
      ) : (
        <form onSubmit={event => void save(event)}>
          <label>
            连接服务
            <select value={service} disabled={busy} onChange={e => chooseService(e.target.value)}>
              <option value="">选择服务…</option>
              {CONNECTION_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {service && (
            <>
              {official && (
                <div className="connection-target">
                  <strong>deepseek-flash</strong>
                  <span>{endpoint}</span>
                </div>
              )}
              <details className="connection-address" open={!official}>
                <summary>地址与模型</summary>
                <label>
                  API 地址
                  <input
                    id="iris-connection-address"
                    type="url"
                    required
                    disabled={busy}
                    value={endpoint}
                    onChange={e => {
                      resetReceiver();
                      removePresetPrices();
                      setEndpoint(e.target.value);
                      setService('custom');
                    }}
                  />
                </label>
                <label>
                  模型 ID
                  <input
                    id="iris-connection-model"
                    required
                    disabled={busy}
                    value={model}
                    maxLength={150}
                    onChange={e => {
                      resetReceiver();
                      removePresetPrices();
                      setModel(e.target.value);
                    }}
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={allowLocal}
                    onChange={e => {
                      resetReceiver();
                      setAllowLocal(e.target.checked);
                    }}
                  />
                  允许回环地址的本机服务（其是否转云端需自行核实）
                </label>
                <div className="probe-row">
                  <button type="button" disabled={busy || probing || !endpoint} onClick={() => void check()}>
                    检查地址
                  </button>
                  {probing && (
                    <button type="button" onClick={cancelProbe}>
                      取消检查
                    </button>
                  )}
                  {probe && (
                    <small role="status">
                      {probe.status
                        ? '地址响应 HTTP ' + probe.status + ' · ' + (probe.message ?? '尚未验证模型 ID 或工具能力。')
                        : probe.message}
                    </small>
                  )}
                </div>
              </details>
              <label>
                API key
                <input
                  id="iris-connection-key"
                  type="password"
                  autoComplete="off"
                  required={official && !useSaved}
                  disabled={busy || useSaved}
                  value={key}
                  onChange={e => {
                    edited.current = true;
                    setKey(e.target.value);
                  }}
                />
              </label>
              <div className="two">
                <label>
                  输入估算单价 <small>¥ / 百万 token</small>
                  <input
                    type="number"
                    required
                    min="0"
                    max="10000"
                    step="any"
                    disabled={busy}
                    value={input}
                    onChange={e => {
                      edited.current = true;
                      setInput(e.target.value);
                      origins.current.input = e.target.value ? 'user' : 'empty';
                      setConsent(false);
                    }}
                  />
                </label>
                <label>
                  输出估算单价 <small>¥ / 百万 token</small>
                  <input
                    type="number"
                    required
                    min="0"
                    max="10000"
                    step="any"
                    disabled={busy}
                    value={output}
                    onChange={e => {
                      edited.current = true;
                      setOutput(e.target.value);
                      origins.current.output = e.target.value ? 'user' : 'empty';
                      setConsent(false);
                    }}
                  />
                </label>
              </div>
              {official ? (
                <p className="connection-price-note">
                  参考 {FLASH_REFERENCE.checkedAt} 中文官方价表：高峰缓存未命中输入 ¥2、输出 ¥8 / 百万
                  tokens。可编辑；仅作本机估价，不是账单。
                </p>
              ) : (
                <p className="connection-price-note">填写此接收方的人民币估算单价，不自动套用官方价格。</p>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={busy}
                  onChange={e => setConsent(e.target.checked)}
                />
                允许此接收方处理我发送的消息及明确选择的资料，按所填单价估价
              </label>
              <ErrorText>{error}</ErrorText>
              {notice && (
                <p role="status" className="success">
                  {notice}
                </p>
              )}
              <div className="connection-submit">
                <button
                  type="submit"
                  className="primary"
                  disabled={
                    busy ||
                    !consent ||
                    !model.trim() ||
                    !validPrice(input) ||
                    !validPrice(output) ||
                    (official && !useSaved && !key.trim())
                  }
                >
                  {busy ? '正在保存…' : onConnected ? (returnToReview ? '保存并返回核对' : '保存并返回草稿') : '保存连接'}
                </button>
                <small>仅保存配置 · 0 推理请求</small>
              </div>
              <details className="advanced connection-options">
                <summary>更多连接选项</summary>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={persist}
                    disabled={busy || useSaved}
                    onChange={e => setPersist(e.target.checked)}
                  />
                  用此 Mac 的系统安全存储保存密钥
                </label>
                <p className="footnote">
                  默认密钥仅本次打开有效。系统安全存储可能弹出提示，真实 Keychain 与签名更新尚未验收。
                </p>
                {saved && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={useSaved}
                      disabled={busy}
                      onChange={e => {
                        setUseSaved(e.target.checked);
                        setPersist(false);
                      }}
                    />
                    使用已保存密钥（地址与模型须一致）
                  </label>
                )}
                {current?.configured && (
                  <label className="check">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={continueContext}
                      onChange={e => setContinue(e.target.checked)}
                    />
                    沿用当前会话已授权的聊天、记忆与成果
                  </label>
                )}
                <p className="footnote">
                  更换连接默认开始新会话段；模型会收到应用工具与角色目录。月度预算上限 ¥100，父任务 ¥20。
                </p>
                <div className="two">
                  <label>
                    上下文 token 上限
                    <input
                      type="number"
                      min="2048"
                      max="32000"
                      disabled={busy}
                      value={contextTokens}
                      onChange={e => setContextTokens(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    单次输出 token 上限
                    <input
                      type="number"
                      min="64"
                      max="4096"
                      disabled={busy}
                      value={outputTokens}
                      onChange={e => setOutputTokens(Number(e.target.value))}
                    />
                  </label>
                </div>
                <div className="actions">
                  {saved && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void api('vault.retire')
                          .then(() => {
                            setSaved(false);
                            setUseSaved(false);
                          })
                          .catch(e => setError((e as Error).message))
                      }
                    >
                      移出保存密钥
                    </button>
                  )}
                  {current?.connected && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void api('disconnect')
                          .then(() => {
                            setCurrent({...current, connected: false});
                            changed();
                            setNotice('连接已断开。');
                          })
                          .catch(e => setError((e as Error).message))
                      }
                    >
                      断开
                    </button>
                  )}
                </div>
              </details>
            </>
          )}
        </form>
      )}
      {current === null && error && <ErrorText>{error}</ErrorText>}
      <details className="connection-extras">
        <summary>具名模型与听写</summary>
        <LocalBindings changed={changed} />
        <DictationSettings />
      </details>
    </div>
  );
}

function Mcp() {
  const [current, setCurrent] = useState<Row | null>(null);
  const [endpoint, setEndpoint] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listed, setListed] = useState<Row | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void api('mcp.status')
      .then(r => {
        if (!active) return;
        setCurrent(r ?? {});
        setEndpoint(r.config?.endpoint ?? '');
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, []);

  const save = async (config: Row | null) => {
    setBusy(true);
    setError('');
    try {
      await api('mcp.save', {config});
      setCurrent(await api('mcp.status'));
      setNotice(config ? '已固定工具；每次调用仍需确认。' : '已断开远程工具。');
      setListed(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3>远程 MCP 工具</h3>
      <p className="muted">只连接你指定的公网 HTTPS 地址，不启动本地进程，不共享模型密钥。</p>
      {current === null && !error ? (
        <p role="status" className="footnote">
          正在读取远程工具状态…
        </p>
      ) : (
        <>
          {current?.configured && (
            <p className="connection-summary">
              已固定 <strong>{current.config.tool.name}</strong>
              <small>{current.config.endpoint}</small>
            </p>
          )}
          <label>
            MCP 地址
            <input
              type="url"
              disabled={busy}
              value={endpoint}
              placeholder="https://服务域名/mcp"
              onChange={e => {
                setEndpoint(e.target.value);
                setConsent(false);
                setListed(null);
              }}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            允许向此地址读取工具列表，不发送聊天和密钥
          </label>
          <button
            type="button"
            disabled={!consent || busy || !endpoint}
            onClick={() => {
              setBusy(true);
              setError('');
              void api('mcp.inspect', {endpoint})
                .then(r => {
                  setListed(r);
                  setSelected('');
                })
                .catch(e => setError((e as Error).message))
                .finally(() => setBusy(false));
            }}
          >
            读取工具列表
          </button>
          {listed && (
            <>
              <label>
                固定一项工具
                <select
                  aria-label="固定一项工具"
                  value={selected}
                  onChange={e => setSelected(e.target.value)}
                >
                  <option value="">选择工具</option>
                  {listed.tools.map((t: Row, i: number) => (
                    <option key={i} disabled={!t.supported} value={String(i)}>
                      {t.supported ? t.tool.name : t.name + '（结构不支持）'}
                    </option>
                  ))}
                </select>
              </label>
              {selected && (
                <pre className="raw">{JSON.stringify(listed.tools[Number(selected)].tool.inputSchema, null, 2)}</pre>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!selected || busy || endpoint !== listed.endpoint}
                  onClick={() => void save({endpoint: listed.endpoint, tool: listed.tools[Number(selected)].tool})}
                >
                  固定工具
                </button>
              </div>
            </>
          )}
          <p className="footnote">
            纯文本、简单参数；15秒/次、4KB输入、16KB结果，每个父任务最多4次。不支持
            OAuth、私网、IPv6-only、资源读取或宿主控制。远端可能收费，不计入模型估算。
          </p>
          {current?.configured && (
            <button type="button" onClick={() => void save(null)} disabled={busy}>
              断开工具
            </button>
          )}
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
    </>
  );
}

function Usage() {
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void api('snapshot')
      .then(r => {
        if (active) setData(r.usage ?? {});
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <h3>本月本机账本</h3>
      {data === null && !error ? (
        <p role="status" className="footnote">
          正在读取本月用量…
        </p>
      ) : (
        data !== null && <MonthlyUsageRows usage={data} />
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

export function Data({changed, restoreOnly = false}: {changed: () => void; restoreOnly?: boolean}) {
  const [pass, setPass] = useState('');
  const [prepared, setPrepared] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const run = async (kind: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await api(kind, {passphrase: pass});
      if (r.cancelled) {
        setNotice('没有选择文件，数据未改变。');
        return;
      }
      if (kind === 'recovery.prepare') {
        setPrepared(r);
        setPass('');
      } else {
        setNotice('加密备份已保存。请单独保管密码。');
        if (r.cleanupPending) {
          setError(r.cleanupMessage ?? '本次临时明文快照尚未完成清理，请核对本机备份临时目录。');
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3>{restoreOnly ? '核验已有的加密备份' : '备份与恢复'}</h3>
      <p className="muted">
        {restoreOnly
          ? '选择本机已有的 Iris 备份。核验通过后可以查看内容数量，再决定是否恢复。'
          : '聊天、角色、房间、记忆、价格、附件与用量。不包含保存的 API 密钥。'}
      </p>
      {!prepared ? (
        <>
          <label>
            备份密码
            <input
              type="password"
              autoComplete="new-password"
              value={pass}
              onChange={e => setPass(e.target.value)}
              minLength={12}
              maxLength={256}
            />
          </label>
          <p className="footnote">密码12至256字符，不保存，遗失无法解密。支持64MB以内的本版本数据库，保留旧数据。</p>
          <div className="actions">
            {!restoreOnly && (
              <button type="button" disabled={busy || pass.length < 12} onClick={() => void run('recovery.export')}>
                导出加密备份
              </button>
            )}
            <button type="button" disabled={busy || pass.length < 12} onClick={() => void run('recovery.prepare')}>
              选择备份并核验
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="setting-row">
            <span>消息 / 角色 / 附件</span>
            <strong>
              {prepared.summary.messages} / {prepared.summary.roles} / {prepared.summary.artifacts}
            </strong>
          </div>
          <p className="footnote">
            确认后停止当前工作，切换到独立核验的数据，再退出并重开。旧目录与恢复前费用占额保留，不自动重发。
          </p>
          <div className="actions">
            <button type="button" onClick={() => setPrepared(null)}>
              返回
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api('recovery.activate', {restoreId: prepared.restoreId})
                  .then(changed)
                  .catch(e => setError((e as Error).message))
                  .finally(() => setBusy(false));
              }}
            >
              停止工作并恢复
            </button>
          </div>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {notice && (
        <p role="status" className="success">
          {notice}
        </p>
      )}
      {busy && (
        <p role="status" className="footnote">
          正在本机处理…
        </p>
      )}
    </>
  );
}

function Capabilities() {
  const items: readonly [string, string][] = [
    ['对话与角色交办', '连接支持工具的 API 后可用'],
    ['讨论房间', '可保存设置；API角色需单独批准云端范围'],
    ['文本附件与成果', 'UTF-8文本输入，Markdown/纯文本交付'],
    ['记忆与历史价格', '对话内确认、来源追溯、查询与撤销'],
    ['远程 MCP', '固定 HTTPS 纯文本工具，逐次确认'],
    ['具名本机模型', '在连接页逐名字绑定并核验；不自动安装，不默认共用同一模型'],
    ['浏览器、shell、原生插件、OAuth', '未开放'],
    ['听写', '单独配置转写服务后可录音、核对文字并编辑'],
    ['PDF、Office 与多媒体文件解析', '未提供'],
    ['真实 API / Keychain / 正式签名', '尚未完成外部验收'],
  ];

  return (
    <>
      <h3>可用能力</h3>
      <p className="muted">能力来自应用和已连接的服务，模型不能自行扩大权限。</p>
      {items.map(([title, status]) => (
        <div className="capability" key={title}>
          <strong>{title}</strong>
          <span>{status}</span>
        </div>
      ))}
    </>
  );
}
