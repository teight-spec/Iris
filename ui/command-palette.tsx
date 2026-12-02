import React, {useEffect, useRef, useState} from 'react';
import type {TopicSummary} from './topics';
import {Dialog, Icon} from './components';
import {EDITORIAL_THEMES, type EditorialTheme} from './theme';

type Destination = 'iris' | 'prices' | 'rooms' | 'files' | 'usage' | 'settings';

const destinations: readonly [Destination, string, string, string][] = [
  ['iris', 'Iris 主会话', 'iris chat 对话', 'chat'],
  ['prices', '价格记录', 'price 账本 查价', 'clock'],
  ['rooms', '讨论房间', 'room 协作', 'room'],
  ['files', '当前会话的成果', 'files 任务 文件', 'file'],
  ['usage', '用量与上下文', 'usage 预算', 'clock'],
  ['settings', '连接与设置', 'settings 模型 MCP', 'settings'],
];

export function CommandPalette({
  theme,
  showFiles,
  close,
  navigate,
  chooseTheme,
  topics,
  goTopic,
  addTopic,
}: {
  topics: readonly TopicSummary[];
  goTopic: (id: string) => void;
  addTopic: () => void;
  theme: EditorialTheme;
  showFiles: boolean;
  close: () => void;
  navigate: (destination: Destination) => void;
  chooseTheme: (theme: EditorialTheme) => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const commands = [
    ...destinations
      .filter(([key]) => key !== 'files' || showFiles)
      .map(([key, title, keywords, icon]) => ({key, title, keywords, icon, run: () => navigate(key)})),
    {key: 'new-topic', title: '新建对话', keywords: '主题 新聊天 new chat', icon: 'plus', run: addTopic},
    ...topics.map(t => ({key: t.id, title: t.name, keywords: '我的对话', icon: 'chat', run: () => goTopic(t.id)})),
    ...EDITORIAL_THEMES.map(value => ({
      key: value.id,
      title: '外观 · ' + value.name,
      keywords: 'theme 主题 ' + value.id,
      icon: 'layers',
      run: () => chooseTheme(value.id),
    })),
  ];

  const needle = query.trim().toLocaleLowerCase();
  const filtered = commands.filter(c => (c.title + ' ' + c.keywords).toLocaleLowerCase().includes(needle));
  const active = filtered.length > 0 ? Math.min(index, filtered.length - 1) : -1;

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
  }, [active, query]);

  const perform = (item: (typeof commands)[number]) => {
    close();
    item.run();
  };

  return (
    <Dialog title="快速前往" close={close} className="palette-dialog">
      <div className="palette-search">
        <Icon name="search" size={17} />
        <input
          ref={input}
          role="combobox"
          aria-label="查找位置或操作"
          aria-autocomplete="list"
          aria-expanded={filtered.length > 0}
          aria-controls="iris-commands"
          aria-activedescendant={active >= 0 ? 'command-' + filtered[active].key : undefined}
          value={query}
          placeholder="查找位置或操作"
          onChange={e => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || active < 0) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              perform(filtered[active]);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length);
            }
          }}
        />
      </div>
      <div id="iris-commands" ref={list} role="listbox" aria-label="位置和操作" className="palette-results">
        {filtered.map((c, i) => (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={active === i}
            id={'command-' + c.key}
            className={'palette-item ' + (active === i ? 'active' : '')}
            key={c.key}
            onMouseEnter={() => setIndex(i)}
            onClick={() => perform(c)}
          >
            <Icon name={c.icon} size={16} />
            <span>{c.title}</span>
            {c.key === theme && <small>当前</small>}
          </button>
        ))}
      </div>
      {!filtered.length && <p role="status">没有匹配的位置或操作。</p>}
    </Dialog>
  );
}
