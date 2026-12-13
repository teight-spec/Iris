import React from 'react';
import {api, type Row} from './api';
import {Avatar, Icon} from './components';
import {Markdown} from './markdown';
import {roomState} from './room-dialogs';
import type {PosterSource} from './boardroom';

export function RoomsWorkspace({
  room,
  rooms,
  roomReady,
  onLeaveRoom,
  onSelectRoom,
  onCreateRoom,
  onStartRoom,
  onOpenPoster,
  onOpenConnectionSettings,
  onPerform,
  onNotice,
}: {
  room: Row | undefined;
  rooms: Row;
  roomReady: boolean;
  onLeaveRoom: () => void;
  onSelectRoom: (id: string) => void;
  onCreateRoom: () => void;
  onStartRoom: (room: Row) => void;
  onOpenPoster: (source: PosterSource) => void;
  onOpenConnectionSettings: () => void;
  onPerform: (fn: () => Promise<unknown>) => Promise<boolean>;
  onNotice: (text: string) => void;
}) {
  if (!room) {
    return (
      <div className="rooms-view">
        <div className="section-heading">
          <div>
            <h2>讨论房间</h2>
            <p>有明确参与者、共享范围和结束条件。</p>
          </div>
          <button type="button" className="primary" onClick={onCreateRoom}>
            <Icon name="plus" size={16} />
            新建房间
          </button>
        </div>
        <div className="room-list">
          {rooms.rooms.map((r: Row) => (
            <button type="button" className="room-row" key={r.id} onClick={() => onSelectRoom(r.id)}>
              <Avatar seed={5} size={38} />
              <span>
                <strong>{r.name}</strong>
                <small>
                  {r.participants.map((p: Row) => p.name).join('、')} · {r.localOnly ? '本地限定' : 'API云端'}
                </small>
              </span>
              <span className="room-row-state">{roomState(r.state)}</span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
        </div>
        {!rooms.rooms.length && (
          <div className="empty-room">
            <Icon name="room" size={36} />
            <p>还没有共享讨论。</p>
            <small>先在连接页为每位参与者绑定模型，再选择讨论参与者与轮次上限。</small>
            <button type="button" className="empty-room-action" onClick={onOpenConnectionSettings}>
              前往连接页绑定模型
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rooms-view">
      <div className="room-heading">
        <button type="button" onClick={onLeaveRoom}>
          所有房间
        </button>
        <div className="room-participants">
          {room.participants.map((p: Row) => (
            <span key={p.id}>
              <Avatar seed={p.avatar} size={24} />
              {p.name}
              {p.model ? <small>{p.model}</small> : p.kind === 'future_local' && <small>未绑定</small>}
            </span>
          ))}
        </div>
      </div>
      <div className="room-topic">
        <span>共享主题</span>
        <p>{room.topic}</p>
        <small>
          {room.localOnly ? '本地限定' : '已选择 API 云端'} · 最多{room.participants.length * room.rounds}
          次发言 · 仅使用共享文本与角色职责
        </small>
      </div>
      <div className="room-transcript">
        {room.transcript.map((t: Row) => (
          <article key={t.id} className="message">
            <Avatar seed={t.avatar} size={30} />
            <div>
              <div className="message-meta">
                <strong>{t.actor}</strong>
                {t.model && <small>模型 · {typeof t.model === 'string' ? t.model : t.model.id}</small>}
                <small>
                  {t.complete
                    ? '已返回'
                    : t.status === 'streaming' && room.state === 'running'
                      ? '正在发言'
                      : '未完整结束'}
                </small>
              </div>
              <Markdown body={t.body || '正在接收…'} />
            </div>
          </article>
        ))}
      </div>
      <div className="room-controls">
        <span role="status">
          {roomState(room.state)}
          <small>{room.reason || (!roomReady ? '请核对参与者绑定和本地限定所需的连接。' : '')}</small>
        </span>
        {room.state === 'running' ? (
          <>
            <button type="button" onClick={() => void onPerform(() => api('rooms.pause', {id: room.id}))}>
              暂停
            </button>
            <button type="button" onClick={() => void onPerform(() => api('rooms.stop', {id: room.id}))}>
              停止
            </button>
          </>
        ) : (
          !['completed', 'stopped'].includes(room.state) && (
            <button type="button" className="primary" disabled={!roomReady} onClick={() => onStartRoom(room)}>
              {room.state === 'ready' ? '开始讨论' : '确认后继续'}
            </button>
          )
        )}
        {room.transcript.some((entry: Row) => entry.complete === true) && (
          <button type="button" onClick={() => onOpenPoster({kind: 'room', id: room.id})}>
            图片节选
          </button>
        )}
        {room.transcript.length > 0 && (
          <button
            type="button"
            onClick={() =>
              void onPerform(async () => {
                await api('rooms.publish', {id: room.id});
                onNotice('已将这段记录带回 Iris，尚未请求模型综合。');
              })
            }
          >
            带回 Iris
          </button>
        )}
      </div>
    </div>
  );
}
