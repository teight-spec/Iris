import React, {useEffect, useRef, useState} from 'react';
import {api, type Row} from './api';
import {Dialog, ErrorText} from './components';
import {EDITORIAL_THEMES, type EditorialTheme} from './theme';
import {encodePoster, markdownToPosterSections, renderPosterToCanvas, type PosterPayload} from './poster-export';

export {BOARDROOM_TEMPLATES} from './room-templates';

export type PosterSource =
  | {kind: 'artifact'; id: string; conversationId: string}
  | {kind: 'room'; id: string};

export function PosterExportDialog({
  source,
  initialTheme,
  close,
}: {
  source: PosterSource;
  initialTheme: EditorialTheme;
  close: () => void;
}) {
  const [theme, setTheme] = useState(initialTheme);
  const [review, setReview] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const locked = useRef(false);

  useEffect(() => {
    let active = true;
    setReview(null);
    setReady(false);
    setError('');
    void api('poster.preview', source)
      .then(r => {
        if (active) setReview(r);
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [source]);

  useEffect(() => {
    if (!review || !canvas.current) return;
    setReady(false);
    setNotice('');
    const room = review.kind === 'room';
    const payload: PosterPayload = {
      kind: room ? 'boardroom' : 'artifact',
      kicker: room ? '讨论节选' : '文稿节选',
      title: review.title,
      sections: room
        ? review.turns.map((turn: Row) => ({heading: turn.author, body: turn.body}))
        : markdownToPosterSections(review.excerpt),
      footerNote: room ? '已完成发言节选 · Iris' : '文稿节选 · Iris',
    };
    try {
      renderPosterToCanvas(canvas.current, payload, theme);
      setError('');
      setReady(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [review, theme]);

  const save = async () => {
    if (!ready || !review || !canvas.current || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api('poster.save', {
        source,
        fingerprint: review.fingerprint,
        base64: encodePoster(canvas.current),
      });
      setNotice(result.cancelled ? '已取消保存' : '已保存 ' + result.filename);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog title="图片节选" close={close} busy={busy} className="poster-dialog">
      <div className="poster-toolbar">
        <label>
          配色
          <select value={theme} disabled={busy} onChange={e => setTheme(e.target.value as EditorialTheme)}>
            {EDITORIAL_THEMES.map(t => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="primary" disabled={!ready || busy} onClick={() => void save()}>
          保存 PNG
        </button>
      </div>
      <div className="poster-preview-stage">
        {!ready && !error && (
          <p className="poster-loading" role="status">
            正在生成图片节选预览…
          </p>
        )}
        <canvas
          ref={canvas}
          className="poster-canvas"
          hidden={!ready}
          role="img"
          aria-label={(review?.title ?? 'Iris') + ' · 图片节选预览'}
        />
      </div>
      {review && (
        <details>
          <summary>查看节选来源</summary>
          <p>{review.title}</p>
          <pre className="file-body">
            {review.excerpt ?? review.turns.map((turn: Row) => turn.author + ' · ' + turn.body).join('\n\n')}
          </pre>
        </details>
      )}
      <ErrorText>{error}</ErrorText>
      {notice && <p role="status">{notice}</p>}
    </Dialog>
  );
}
