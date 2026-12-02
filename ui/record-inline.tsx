import React from 'react';
import {type Row} from './api';
import {Icon} from './components';

export type RecordSelection = {kind: 'reply' | 'memory' | 'task'; id: string; cid: string};

const states: Record<string, string> = {
  current: '当前记录',
  updated: '已有更正',
  withdrawn: '已撤回，仍可查',
  unknown: '版本待核实',
};

export function MemorySlip({message, onOpen}: {message: Row; onOpen: () => void}) {
  const state = message.memoryState ?? 'unknown';
  return (
    <button
      type="button"
      className={'memory-slip ' + state}
      onClick={onOpen}
      aria-label={'查看记忆记录 · ' + (state === 'withdrawn' ? '已撤回，仍可查' : message.attachment.body)}
    >
      <span className="slip-mark">
        <Icon name="memory" size={17} />
      </span>
      <span className="slip-content">
        <small>
          {states[state]}
          {message.recordedRevision ? ' · 第 ' + message.recordedRevision + ' 版' : ''}
        </small>
        <strong>{state === 'withdrawn' ? '这条记忆已撤回，原聊天仍可查' : message.attachment.body}</strong>
      </span>
      <Icon name="chevron" size={14} />
    </button>
  );
}

export function CacheUsage({
  cache,
  show,
}: {
  cache?: {hit?: number; miss?: number} | null;
  show: boolean;
}) {
  if (!show) return null;
  const count = (value?: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value.toLocaleString() + ' token'
      : '未报';
  const reported =
    cache &&
    ((Number.isSafeInteger(cache.hit) && Number(cache.hit) >= 0) ||
      (Number.isSafeInteger(cache.miss) && Number(cache.miss) >= 0));
  return (
    <p className="record-caption cache-usage">
      {reported ? '输入缓存 · 命中 ' + count(cache?.hit) + ' / 未命中 ' + count(cache?.miss) : '缓存明细未报'}
    </p>
  );
}
