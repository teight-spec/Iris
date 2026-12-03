import {useState} from 'react';
import {api, type Row} from './api';
import {Avatar, Dialog, ErrorText} from './components';
import {BOARDROOM_TEMPLATES} from './room-templates';

export type RoomTemplate = (typeof BOARDROOM_TEMPLATES)[number];

export function EditRole({role, close, save}: {role: Row; close: () => void; save: (values: Row) => Promise<void>}) {
  const [name, setName] = useState(role.name);
  const [purpose, setPurpose] = useState(role.purpose);
  const [avatar, setAvatar] = useState(role.avatar);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return (
    <Dialog title="角色设定" close={close} busy={busy}>
      <form
        onSubmit={e => {
          e.preventDefault();
          setBusy(true);
          void save({conversationId: role.id, name, purpose, avatar, expectedRevision: role.revision})
            .catch(err => setError((err as Error).message))
            .finally(() => setBusy(false));
        }}
      >
        <label>
          名字
          <input value={name} onChange={e => setName(e.target.value)} maxLength={40} required />
        </label>
        <label>
          职责
          <textarea value={purpose} onChange={e => setPurpose(e.target.value)} required maxLength={4000} />
        </label>
        <fieldset>
          <legend>头像</legend>
          <div className="avatar-options">
            {[1, 2, 3, 4, 5, 6].map(n => (
              <button
                type="button"
                className={n === avatar ? 'chosen' : ''}
                key={n}
                aria-label={'头像 ' + n}
                aria-pressed={n === avatar}
                onClick={() => setAvatar(n)}
              >
                <Avatar seed={n} size={34} />
              </button>
            ))}
          </div>
        </fieldset>
        <ErrorText>{error}</ErrorText>
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>
            保存设定
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function RoomCreate({
  roster,
  templates = BOARDROOM_TEMPLATES,
  close,
  created,
}: {
  roster: Row[];
  templates?: readonly RoomTemplate[];
  close: () => void;
  created: (r: Row) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [participants, setParticipants] = useState<string[]>([]);
  const [localOnly, setLocal] = useState(true);
  const [invite, setInvite] = useState(false);
  const [rounds, setRounds] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <Dialog title="新建讨论房间" close={close} busy={busy}>
      <form
        onSubmit={e => {
          e.preventDefault();
          setBusy(true);
          void api('rooms.create', {name, topic, participants, localOnly, inviteIris: invite, rounds})
            .then(created)
            .catch(err => setError((err as Error).message))
            .finally(() => setBusy(false));
        }}
      >
        {!name && !topic && (
          <label>
            从模板起草
            <select
              aria-label="从模板起草"
              value=""
              onChange={e => {
                const selected = templates.find(t => t.id === e.target.value);
                if (selected) {
                  setName(selected.defaultName);
                  setTopic(selected.prompt);
                  setRounds(selected.recommendedRounds);
                }
              }}
            >
              <option value="">空白主题</option>
              {templates.map(t => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          房间名字
          <input value={name} onChange={e => setName(e.target.value)} maxLength={50} required />
        </label>
        <label>
          共享主题
          <textarea value={topic} onChange={e => setTopic(e.target.value)} maxLength={2000} required />
        </label>
        <fieldset>
          <legend>参与者</legend>
          {roster
            .filter(p => p.id !== 'iris')
            .map(p => (
              <label className="check participant-option" key={p.id}>
                <input
                  type="checkbox"
                  checked={participants.includes(p.id)}
                  onChange={e =>
                    setParticipants(v => (e.target.checked ? [...v, p.id] : v.filter(x => x !== p.id)))
                  }
                />
                <Avatar seed={p.avatar} size={25} />
                <span>
                  {p.name}
                  <small>
                    {p.kind === 'future_local'
                      ? p.model
                        ? '本机模型 · ' + p.model
                        : '未绑定本机模型'
                      : '当前 API 角色'}
                  </small>
                </span>
              </label>
            ))}
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={localOnly} onChange={e => setLocal(e.target.checked)} />
          本地限定，禁止转到云端
        </label>
        <label className="check">
          <input type="checkbox" checked={invite} onChange={e => setInvite(e.target.checked)} />
          明确邀请 Iris 参加
        </label>
        <label>
          讨论轮数
          <select aria-label="讨论轮数" value={rounds} onChange={e => setRounds(Number(e.target.value))}>
            {[1, 2, 3].map(n => (
              <option key={n} value={n}>
                {n}轮
              </option>
            ))}
          </select>
        </label>
        <p className="footnote">最多3位参与者、6次发言。保存不会运行；云端讨论开始前还需确认共享和费用。</p>
        <ErrorText>{error}</ErrorText>
        <div className="actions">
          <button type="submit" className="primary" disabled={busy || !participants.length}>
            保存房间
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function RoomStart({room, close, start}: {room: Row; close: () => void; start: () => Promise<void>}) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return (
    <Dialog title="确认讨论范围" close={close} busy={busy}>
      <h3>{room.name}</h3>
      <p>
        {room.participants.map((p: Row) => p.name).join('、')}
        {room.inviteIris ? ' · 已明确邀请 Iris' : ' · Iris 不参加'}
      </p>
      <blockquote>{room.topic}</blockquote>
      <p className="footnote">
        主题、参与者职责及最近4段发言（每段最多2000字）交给本次选择的模型，不读取私人会话、记忆或附件。发言次数和预算有上限；云端模型可能收费。
      </p>
      <details className="room-scope">
        <summary>参与者的职责设定（也会发送）</summary>
        {room.participants.map((p: Row) => (
          <p key={p.id}>
            <strong>{p.name}</strong>
            {p.model && <span> · 模型 {p.model}</span>} · {p.purpose}
          </p>
        ))}
      </details>
      {room.state !== 'ready' && <p className="footnote">继续将跳过未完整结束的发言，不会自动重发未知请求。</p>}
      <label className="check">
        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
        同意以上参与者、共享范围与模型使用
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="actions">
        <button type="button" disabled={busy} onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={!consent || busy}
          onClick={() => {
            setBusy(true);
            void start()
              .catch(err => setError((err as Error).message))
              .finally(() => setBusy(false));
          }}
        >
          确认并开始
        </button>
      </div>
    </Dialog>
  );
}

export function roomState(state: string) {
  return (
    (
      {
        ready: '未开始',
        running: '讨论中',
        paused: '已暂停',
        interrupted: '已中断',
        failed: '未完成',
        stopped: '已停止',
        completed: '已结束',
      } as Record<string, string>
    )[state] ?? state
  );
}
