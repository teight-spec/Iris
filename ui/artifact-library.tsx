import React, {useEffect, useRef, useState} from 'react';
import {api} from './api';
import {ErrorText, Icon} from './components';
import './artifact-library.css';

type Cursor = {conversationId: string; query: string; id: string};
type SavedFile = {id: string; filename: string; created_at: string};
type Page = {files: SavedFile[]; next: Cursor | null};

export function ArtifactLibrary({conversationId, newest, open}: {
  conversationId: string; newest: string; open: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [trail, setTrail] = useState<Cursor[]>([]);
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{key: string; page?: Page; error?: string} | null>(null);
  const query = search.trim();
  const cursor = trail.at(-1) ?? null;
  const key = JSON.stringify([conversationId, query, cursor?.id, cursor ? '' : newest, retry]);
  const result = response?.key === key ? response : null;

  useEffect(() => {input.current?.focus();}, []);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void api<Page>('artifact.list', {conversationId, query, cursor}).then(page => {
        if (current) setResponse({key, page});
      }).catch(error => {
        if (current) setResponse({key, error: error.message});
      });
    }, query ? 100 : 0);
    return () => {current = false; clearTimeout(timer);};
  }, [conversationId, query, cursor, key]);

  const changeSearch = (value: string) => {
    setSearch(value);
    setTrail([]);
  };
  const page = result?.page;
  return <section className="file-library" aria-labelledby="files-heading">
    <h3 id="files-heading">本会话成果</h3>
    <label className="file-search">
      <span className="sr">按文件名查找</span>
      <input type="search" ref={input} maxLength={100} value={search} placeholder="按文件名查找"
        onChange={e => changeSearch(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape' && search) {
            e.preventDefault(); e.stopPropagation(); changeSearch('');
          }
        }}/>
    </label>
    <div className="file-results" aria-busy={!result}>
      {page?.files.map(file => <button type="button" className="result-row" key={file.id} onClick={() => open(file.id)}>
        <Icon name="file" size={17}/><span>{file.filename}<small>{new Date(file.created_at).toLocaleDateString('zh-CN', {year:'numeric', month:'long', day:'numeric'})}</small></span>
        <Icon name="chevron" size={14}/>
      </button>)}
    </div>
    <span className={page?.files.length ? 'sr' : 'file-empty'} role="status">
      {!result ? '正在本机查找…' : page?.files.length ? `第 ${trail.length + 1} 页，${page.files.length} 份成果` :
        result.error ? '' : query ? '没有匹配的文件名' : '暂无已保存成果'}
    </span>
    {result?.error && <><ErrorText>{result.error}</ErrorText><button type="button" onClick={() => {
      setTrail([]); setRetry(v => v + 1);
    }}>重新读取</button></>}
    {(trail.length > 0 || page?.next) && <nav className="file-paging" aria-label="成果列表分页">
      <button type="button" disabled={!trail.length || !page} onClick={() =>
        setTrail(current => current.length === trail.length ? current.slice(0,-1) : current)}>上一页</button>
      <span>第 {trail.length + 1} 页</span>
      <button type="button" disabled={!page?.next} onClick={() => {
        const next = page?.next;
        if (next) setTrail(current => current.length === trail.length ? [...current, next] : current);
      }}>下一页</button>
    </nav>}
  </section>;
}
