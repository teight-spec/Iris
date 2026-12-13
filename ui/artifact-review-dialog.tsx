import React, {Suspense, lazy} from 'react';
import type {Row} from './api';
import {Dialog, ErrorText, Icon} from './components';
import {Markdown} from './markdown';
import type {PosterSource} from './boardroom';

const FileCopies = lazy(() => import('./file-copies').then(m => ({default: m.FileCopies})));

const inlineFallback = (
  <p className="file-empty" role="status">
    正在加载…
  </p>
);

export function ArtifactReviewDialog({
  artifact,
  cid,
  conversationKind,
  busy,
  setBusy,
  artifactError,
  sourceOpen,
  setSourceOpen,
  onClose,
  onShareTopicFile,
  onOpenPoster,
  onOpenArtifact,
  onFinishWithReturn,
  onContinueTask,
}: {
  artifact: Row;
  cid: string;
  conversationKind?: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  artifactError: string;
  sourceOpen: boolean;
  setSourceOpen: (open: boolean) => void;
  onClose: () => void;
  onShareTopicFile: () => void;
  onOpenPoster: (source: PosterSource) => void;
  onOpenArtifact: (id: string) => void;
  onFinishWithReturn: (artifact: Row) => void;
  onContinueTask: (task: Row) => void;
}) {
  return (
    <Dialog title={artifact.filename} close={onClose} busy={busy} wide>
      <div className="artifact-toolbar">
        <span>
          Iris 原件 · {new TextEncoder().encode(artifact.body).length.toLocaleString()} B ·{' '}
          {artifact.current ? '当前成果' : '历史成果 · ' + artifact.reason}
        </span>
        {conversationKind === 'topic' && artifact.conversation_id === cid && artifact.current && artifact.tracked && (
          <button type="button" className="topic-share" disabled={busy} onClick={onShareTopicFile}>
            放入主会话草稿
          </button>
        )}
        {artifact.current && artifact.tracked && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpenPoster({kind: 'artifact', id: artifact.id, conversationId: artifact.conversation_id})}
          >
            图片节选
          </button>
        )}
      </div>
      <ErrorText>{artifactError}</ErrorText>
      <Suspense fallback={inlineFallback}>
        <FileCopies key={artifact.id + artifact.exportReview} artifact={artifact} busy={busy} setBusy={setBusy} />
      </Suspense>
      {artifact.replyOriginUnavailable && (
        <p className="return-origin" role="status">
          这份文稿的来源记录无法核对。
        </p>
      )}
      {artifact.replyOrigin && (
        <section className="reply-file-source">
          <div className="return-origin">
            <span>来自 Iris 的回复 · {artifact.replyOrigin.model.model}</span>
            {artifact.replyOrigin.source && (
              <button type="button" aria-expanded={sourceOpen} onClick={() => setSourceOpen(!sourceOpen)}>
                {sourceOpen ? '收起这次输入' : '查看这次输入'}
              </button>
            )}
          </div>
          {!artifact.replyOrigin.source && <small>此次输入已撤回。</small>}
          {sourceOpen && artifact.replyOrigin.source && (
            <div className="document-input-source">
              <h3>本次输入</h3>
              <p>{artifact.replyOrigin.source.text}</p>
              {artifact.replyOrigin.source.attachment && (
                <details>
                  <summary>{artifact.replyOrigin.source.attachment.filename}</summary>
                  <pre>{artifact.replyOrigin.source.attachment.text}</pre>
                </details>
              )}
            </div>
          )}
        </section>
      )}
      {artifact.returnOriginUnavailable && (
        <p className="return-origin" role="status">
          来源交件当前无法核验。
        </p>
      )}
      {artifact.returnOrigin && (
        <div className="return-origin">
          来源交件 · {artifact.returnOrigin.roleName} · {artifact.returnOrigin.filename}
          <button type="button" onClick={() => onOpenArtifact(artifact.returnOrigin.artifactId)}>
            查看来源交件
          </button>
        </div>
      )}
      {cid === 'iris' && artifact.returnedFile && (
        <div className="return-origin">
          <button type="button" onClick={() => onFinishWithReturn(artifact)}>
            用交件定稿
          </button>
        </div>
      )}
      <article className="artifact-body">
        <Markdown body={artifact.body} />
      </article>
      {artifact.task?.conversationId === cid && (
        <footer className="artifact-continuation">
          <span>所属任务 · 第 {artifact.task.revision} 版</span>
          <button type="button" onClick={() => onContinueTask(artifact.task)}>
            继续这项任务
            <Icon name="arrow" size={15} />
          </button>
        </footer>
      )}
    </Dialog>
  );
}
