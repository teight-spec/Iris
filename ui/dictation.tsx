import React, {useEffect, useRef, useState} from 'react';
import {api, type Row} from './api';
import {Dialog, ErrorText} from './components';

export function DictationSettings() {
  const [endpoint, setEndpoint] = useState('');
  const [model, setModel] = useState('');
  const [price, setPrice] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void api('dictation.status')
      .then(s => {
        if (!active) return;
        if (s.config) {
          setEndpoint(s.config.endpoint);
          setModel(s.config.model);
          setPrice(String(s.config.minutePriceCNY));
        }
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <details>
      <summary>语音听写服务</summary>
      <p className="footnote">
        使用当前连接的密钥，地址须与当前 API 同源。录音后仍需单独确认上传；不启用后台监听。Iris
        不把原始录音保存到用户数据库。
      </p>
      <label>
        转写完整地址
        <input
          type="url"
          value={endpoint}
          onChange={e => setEndpoint(e.target.value)}
          placeholder="https://api.example.com/v1/audio/transcriptions"
        />
      </label>
      <label>
        转写模型
        <input value={model} onChange={e => setModel(e.target.value)} />
      </label>
      <label>
        每分钟单价（人民币）
        <input inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      {notice && <p role="status">{notice}</p>}
      <button
        type="button"
        onClick={async () => {
          setError('');
          try {
            await api('dictation.save', {endpoint, model, minutePriceCNY: Number(price)});
            setNotice('已保存听写配置，没有发送请求。');
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        保存听写配置
      </button>
    </details>
  );
}

export function DictationDialog({
  cid,
  close,
  apply,
  configure,
}: {
  cid: string;
  close: () => void;
  apply: (text: string) => void;
  configure: () => void;
}) {
  const [status, setStatus] = useState<Row | null>(null);
  const [phase, setPhase] = useState('idle');
  const [seconds, setSeconds] = useState(0);
  const [audio, setAudio] = useState<Blob | null>(null);
  const [consent, setConsent] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState('');

  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const token = useRef('');
  const alive = useRef(true);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const started = useRef(0);
  const stopping = useRef(false);

  const stopTracks = () => {
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
    if (tick.current) clearInterval(tick.current);
    tick.current = null;
  };

  const cancel = () => {
    stopping.current = true;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    stopTracks();
    if (token.current) void api('dictation.cancel', {token: token.current}).catch(() => {});
    token.current = '';
  };

  useEffect(() => {
    alive.current = true;
    void api('dictation.status')
      .then(s => {
        if (alive.current) setStatus(s ?? {ready: false});
      })
      .catch(e => {
        if (alive.current) setError((e as Error).message);
      });
    return () => {
      alive.current = false;
      cancel();
    };
  }, []);

  const finish = () => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
    stopTracks();
  };

  const capture = async () => {
    cancel();
    setError('');
    setAudio(null);
    setConsent(false);
    setTranscript('');
    stopping.current = false;
    setPhase('permission');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw Error('当前环境不支持录音，请使用文字输入。');
      }
      const arm = await api('dictation.arm', {conversationId: cid});
      token.current = arm.token;
      const media = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
      if (!alive.current || stopping.current) {
        media.getTracks().forEach(t => t.stop());
        return;
      }
      stream.current = media;
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(m =>
        MediaRecorder.isTypeSupported(m),
      );
      if (!mime) throw Error('当前环境没有受支持的录音格式。');
      const chunks: BlobPart[] = [];
      let bytes = 0;
      let tooLarge = false;
      const rec = new MediaRecorder(media, {mimeType: mime, audioBitsPerSecond: 32000});
      recorder.current = rec;
      rec.ondataavailable = e => {
        bytes += e.data.size;
        if (bytes > arm.maxBytes) {
          tooLarge = true;
          finish();
        } else {
          chunks.push(e.data);
        }
      };
      rec.onerror = () => {
        setError('录音中断，请重新录制。');
        cancel();
        setPhase('idle');
      };
      rec.onstop = () => {
        stopTracks();
        if (!alive.current || stopping.current) return;
        if (tooLarge || !bytes) {
          setError(tooLarge ? '录音超过256KB，请重新录制较短内容。' : '没有捕获声音，请重新录制。');
          setPhase('idle');
          return;
        }
        setAudio(new Blob(chunks, {type: rec.mimeType}));
        setPhase('recorded');
      };
      started.current = Date.now();
      setSeconds(0);
      setPhase('recording');
      rec.start(250);
      tick.current = setInterval(() => {
        const n = Math.floor((Date.now() - started.current) / 1000);
        setSeconds(n);
        if (n >= 30) finish();
      }, 200);
    } catch (e) {
      stopTracks();
      if (token.current) void api('dictation.cancel', {token: token.current}).catch(() => {});
      token.current = '';
      if (alive.current) {
        const name = (e as Error).name;
        setError(
          name === 'NotAllowedError'
            ? '没有获得麦克风权限。可继续使用文字输入；Iris 没有上传录音。'
            : name === 'NotFoundError'
              ? '没有找到麦克风。'
              : (e as Error).message,
        );
        setPhase('idle');
      }
    }
  };

  const transcribe = async () => {
    if (!audio || !consent) return;
    setError('');
    setPhase('uploading');
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(await audio.arrayBuffer());
      const parts: string[] = [];
      for (let i = 0; i < bytes.length; i += 0x8000) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
      }
      const result = await api('dictation.transcribe', {
        token: token.current,
        conversationId: cid,
        base64: btoa(parts.join('')),
        mime: audio.type,
        consent: true,
      });
      setAudio(null);
      token.current = '';
      if (alive.current) {
        setTranscript(result.text);
        setPhase('editing');
      }
    } catch (e) {
      if (!alive.current) return;
      const failure = e as Error & {code?: string};
      if (failure.code === 'DICTATION_CAPACITY') {
        setConsent(false);
        setError(failure.message);
        setPhase('recorded');
      } else {
        setAudio(null);
        token.current = '';
        setError(failure.message + ' 如需再试，请主动重新录制。');
        setPhase('idle');
      }
    } finally {
      bytes?.fill(0);
    }
  };

  const minutePrice = status?.config?.minutePriceCNY;
  const halfMinuteEstimate =
    typeof minutePrice === 'number' && Number.isFinite(minutePrice) && minutePrice >= 0
      ? '¥' + (minutePrice * 0.5).toFixed(4)
      : '待核实';

  return (
    <Dialog
      title="听写"
      close={() => {
        cancel();
        close();
      }}
    >
      <p className="footnote">最多30秒。Iris 不保存录音文件；停止后不会自动上传或发送消息。</p>
      <div role="status" aria-live="polite">
        {phase === 'recording'
          ? `正在录音 · ${seconds} / 30秒`
          : phase === 'permission'
            ? '等待麦克风授权'
            : phase === 'uploading'
              ? '正在转写 · 可停止，已发送请求可能计费'
              : phase === 'editing'
                ? '转写完成，请核对文字'
                : phase === 'recorded'
                  ? '录音已停止，尚未上传'
                  : '准备录音'}
      </div>
      <ErrorText>{error}</ErrorText>
      {status === null && !error && (
        <p role="status" className="footnote">
          正在检查听写服务状态…
        </p>
      )}
      {status !== null && !status.ready && (
        <p>
          听写服务尚未连接。
          <button
            type="button"
            onClick={() => {
              cancel();
              close();
              configure();
            }}
          >
            配置听写服务
          </button>
        </p>
      )}
      {['idle', 'recorded'].includes(phase) && (
        <button type="button" onClick={() => void capture()}>
          {audio ? '重新录音' : '开始录音'}
        </button>
      )}
      {phase === 'recording' && (
        <button type="button" className="primary" onClick={finish}>
          停止录音
        </button>
      )}
      {phase === 'recorded' && (
        <>
          <label className="check">
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            将这段声音上传到 {status?.config?.endpoint ?? '尚未配置的服务'} 转写
          </label>
          <p className="footnote">按配置单价，保守预留30秒费用约 {halfMinuteEstimate}，不是供应商账单。</p>
          <button type="button" className="primary" disabled={!consent || !status?.ready} onClick={() => void transcribe()}>
            转写录音
          </button>
        </>
      )}
      {phase === 'uploading' && (
        <button
          type="button"
          onClick={() => {
            cancel();
            setAudio(null);
            setPhase('idle');
            setError('已停止后续转写；服务可能已收到声音并计费。');
          }}
        >
          停止转写
        </button>
      )}
      {phase === 'editing' && (
        <>
          <label htmlFor="dictation-transcript">转写文字</label>
          <textarea
            id="dictation-transcript"
            rows={7}
            value={transcript}
            onChange={e => setTranscript(e.target.value)}
            maxLength={20000}
          />
          <p className="footnote">放入草稿后会按普通草稿保存在本机；仍需主动发送。</p>
          <button
            type="button"
            className="primary"
            disabled={!transcript.trim()}
            onClick={() => {
              apply(transcript.trim());
              close();
            }}
          >
            放入草稿
          </button>
        </>
      )}
    </Dialog>
  );
}
