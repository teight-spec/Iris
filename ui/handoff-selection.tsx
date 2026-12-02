import React from 'react';
import {type Row} from './api';
import './context-handoff.css';

export function HandoffSelection({
  handoff,
  disabled,
  clear,
  reconnect,
}: {
  handoff: Row;
  disabled: boolean;
  clear: () => void;
  reconnect: () => void;
}) {
  const offline = handoff.state === 'reconnectable';
  const title = handoff.usable
    ? '本轮带入原话 ' + handoff.count + ' 条'
    : offline
      ? '已保留 ' + handoff.count + ' 条原话'
      : '所选原话已失效';

  return (
    <div className="handoff-composer">
      <details>
        <summary>{title}</summary>
        {handoff.usable && handoff.items?.map((quote: Row) => <p key={quote.id}>{quote.text}</p>)}
        <small>
          {handoff.usable
            ? '仅随你下一次发送提供，不是长期记忆或操作授权。'
            : offline
              ? '原接收方 ' + handoff.receiver.model + ' · ' + handoff.receiver.host
              : '请移除后重新选择；不会随发送带入。'}
        </small>
      </details>
      <div className="handoff-actions">
        {offline && (
          <button
            type="button"
            className="handoff-reconnect"
            disabled={disabled}
            onClick={reconnect}
          >
            重新连接原接收方
          </button>
        )}
        <button type="button" disabled={disabled} onClick={clear}>
          移除所选原话
        </button>
      </div>
    </div>
  );
}
