import React, {Suspense, lazy, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {api, command, formatMoney, stateName, type Row} from './api';
import {Avatar, Dialog, ErrorText, Icon} from './components';
import {DraftDifference, FileSlip, RouteDraft} from './compose-actions';
import type {CorrectionField} from './connection-presets';
import {DraftBook, type SavedDraft, type TextFile} from './draft-book';
import {HandoffSelection} from './handoff-selection';
import {Markdown} from './markdown';
import {MemorySlip, type RecordSelection} from './record-inline';
import {
  LocatedReview,
  ReviewLocator,
  type HistoryReturn,
  type ReviewRoute,
  type ReviewVisit,
} from './review-routes';
import {BOARDROOM_TEMPLATES} from './room-templates';
import {applyEditorialTheme, loadSavedTheme, type EditorialTheme} from './theme';
import {TopicEditor, TopicList, type TopicSummary} from './topics';
import {MonthlyUsageBrief} from './usage-view';
import {ActiveWorkRevision, WorkContinuity} from './work';
import type {PosterSource} from './boardroom';
import type {ReconnectTarget} from './reconnect-handoff';
import './style.css';
import './product.css';
import './thread.css';
import './compose.css';
import './topics.css';
import './artifact-library.css';
import './first-document.css';
import './role-return.css';
import './editorial-studio.css';

const Settings = lazy(() => import('./settings').then(m => ({default: m.Settings})));
const Data = lazy(() => import('./settings').then(m => ({default: m.Data})));
const DictationDialog = lazy(() => import('./dictation').then(m => ({default: m.DictationDialog})));
const PosterExportDialog = lazy(() => import('./boardroom').then(m => ({default: m.PosterExportDialog})));
const CommandPalette = lazy(() => import('./command-palette').then(m => ({default: m.CommandPalette})));
const ConversationRecord = lazy(() => import('./records').then(m => ({default: m.ConversationRecord})));
const FirstRetryReview = lazy(() => import('./first-document').then(m => ({default: m.FirstRetryReview})));
const ReplyDocumentReview = lazy(() => import('./first-document').then(m => ({default: m.ReplyDocumentReview})));
const ContextHandoff = lazy(() => import('./context-handoff').then(m => ({default: m.ContextHandoff})));
const RoleReturnReview = lazy(() => import('./role-return').then(m => ({default: m.RoleReturnReview})));
const ReconnectHandoff = lazy(() => import('./reconnect-handoff').then(m => ({default: m.ReconnectHandoff})));
const FileCopies = lazy(() => import('./file-copies').then(m => ({default: m.FileCopies})));
const ArtifactLibrary = lazy(() => import('./artifact-library').then(m => ({default: m.ArtifactLibrary})));
const UsageDetails = lazy(() => import('./usage-dialog').then(m => ({default: m.UsageDetails})));

const dialogFallback = (
  <div className="dialog-loading" role="status">
    正在加载…
  </div>
);

const inlineFallback = (
  <p className="file-empty" role="status">
    正在加载…
  </p>
);

function App() {
  const [cid, setCid] = useState('iris');
  const [view, setView] = useState('chat');
  const [data, setData] = useState<Row | null>(null);
  const [rooms, setRooms] = useState<Row>({rooms: [], roster: []});
  const [roomId, setRoomId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState<string | null>(null);
  const [inspector, setInspector] = useState(false);
  const [edit, setEdit] = useState<Row | null>(null);
  const [artifact, setArtifact] = useState<Row | null>(null);
  const [artifactError, setArtifactError] = useState('');
  const [createRoom, setCreateRoom] = useState(false);
  const [startRoom, setStartRoom] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [history, setHistory] = useState<Row[] | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [revisionWork, setRevisionWork] = useState<Row | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [dictationOpen, setDictationOpen] = useState(false);
  const [draftChoice, setDraftChoice] = useState<{prefix: string; label: string} | null>(null);
  const [selection, setSelection] = useState<RecordSelection | null>(null);
  const [olderBefore, setOlderBefore] = useState<number | null>(null);
  const [olderExists, setOlderExists] = useState(false);
  const [theme, setTheme] = useState<EditorialTheme>(loadSavedTheme);
  const [palette, setPalette] = useState(false);
  const [topicEditor, setTopicEditor] = useState<{topic: Row | null} | null>(null);
  const [poster, setPoster] = useState<PosterSource | null>(null);

  useEffect(() => {
    applyEditorialTheme(theme);
  }, [theme]);

  const [, redraw] = useState(0);
  const [book] = useState(() => new DraftBook(() => redraw(n => n + 1)));
  const [fileView, setFileView] = useState<(TextFile & {submitted?: boolean}) | null>(null);
  const [connectFor, setConnectFor] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{cid: string; stored: SavedDraft} | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [reconnect, setReconnect] = useState<ReconnectTarget | null>(null);
  const [retryWork, setRetryWork] = useState<{conversationId: string; runId: string} | null>(null);
  const [correctionField, setCorrectionField] = useState<CorrectionField | null>(null);
  const [reviewedRetry, setReviewedRetry] = useState<string | null>(null);
  const filesTrigger = useRef<HTMLButtonElement>(null);
  const fileRequest = useRef(0);
  const closeInspector = () => {
    setInspector(false);
    filesTrigger.current?.focus();
  };
  const [documentWork, setDocumentWork] = useState<{conversationId: string; messageId: string} | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [finishFile, setFinishFile] = useState<Row | null>(null);
  const [route, setRoute] = useState<{from: string; to: string} | null>(null);
  const local = book.read(cid);
  const draft = local?.value.body ?? '';
  const attachment = local?.value.attachment ?? null;
  const hasInput = !!(draft || attachment);
  const [reviewVisit, setReviewVisit] = useState<ReviewVisit | null>(null);
  const reviewHistoryReturn = useRef<(HistoryReturn & {cid: string}) | null>(null);
  const focusNewTopic = useRef<string | null>(null);
  const focusAfterConnect = useRef(false);
  const routeTrigger = useRef<HTMLButtonElement>(null);
  const submitLock = useRef(false);
  const booted = useRef(false);
  const focusWrite = useRef(Promise.resolve());
  const current = useRef('iris');
  const viewRef = useRef('chat');
  const selectedRoom = useRef<string | null>(null);
  const roomsRunning = useRef(false);
  const lastSnapshotJson = useRef('');
  const lastRoomsJson = useRef('');
  const loaded = useRef(false);
  const generation = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const sendKey = useRef({value: '', id: ''});
  const contextKey = useRef({value: '', id: ''});
  const nav = useRef<HTMLButtonElement>(null);
  const firstFocus = useRef(true);

  const openRoomsView = () => {
    viewRef.current = 'rooms';
    setView('rooms');
    setMenu(false);
    void refresh({includeRooms: true});
  };

  const refresh = async (options?: {includeRooms?: boolean}) => {
    const seq = ++generation.current;
    const owner = current.current;
    const fetchRooms = options?.includeRooms === true || viewRef.current === 'rooms' || roomsRunning.current;
    try {
      const snapshotPromise = api('snapshot', {conversationId: owner});
      const roomsPromise = fetchRooms
        ? api('rooms.list', {id: selectedRoom.current}).catch(() => ({rooms: [], roster: []}))
        : Promise.resolve(null);
      const [s, r] = await Promise.all([snapshotPromise, roomsPromise]);
      if (seq !== generation.current || owner !== current.current) return;
      book.receive(owner, s.draft as SavedDraft);
      const nextSnapshotJson = JSON.stringify(s);
      if (nextSnapshotJson !== lastSnapshotJson.current) {
        lastSnapshotJson.current = nextSnapshotJson;
        setData(s);
      }
      if (r !== null) {
        roomsRunning.current = !!r.rooms?.some((item: Row) => item.state === 'running');
        const nextRoomsJson = JSON.stringify(r);
        if (nextRoomsJson !== lastRoomsJson.current) {
          lastRoomsJson.current = nextRoomsJson;
          setRooms(r);
        }
      }
      if (!s.startupError) loaded.current = true;
    } catch (e) {
      if ((e as Row).code !== 'MAINTENANCE_BUSY') setError((e as Error).message);
    }
  };

  useEffect(() => {
    let active = true;
    void api('compose.location')
      .then(result => {
        if (active && typeof result.conversationId === 'string') {
          current.current = result.conversationId;
          setCid(result.conversationId);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) {
          booted.current = true;
          void refresh({includeRooms: true});
        }
      });

    const onChange = () => {
      if (booted.current) void refresh({includeRooms: true});
    };
    const onTick = () => {
      if (booted.current && !document.hidden) void refresh();
    };
    const onVisible = () => {
      if (booted.current && !document.hidden) void refresh({includeRooms: viewRef.current === 'rooms'});
    };
    const off = window.iris.onChange(onChange);
    const timer = setInterval(onTick, 1500);
    document.addEventListener('visibilitychange', onVisible);
    const offClose = window.iris.onPrepareClose(async () => {
      try {
        await Promise.all([book.flushAll(), focusWrite.current]);
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    });
    return () => {
      active = false;
      off();
      offClose();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (firstFocus.current) {
      firstFocus.current = false;
      return;
    }
    document.getElementById('page-title')?.focus();
  }, [cid, view, roomId]);

  useEffect(() => {
    if (olderBefore === null) return;
    let active = true;
    void api('history', {conversationId: cid, before: olderBefore})
      .then(page => {
        if (active) {
          setHistory(page.items);
          setOlderExists(page.hasEarlier);
        }
      })
      .catch(e => {
        if (!active) return;
        if (reviewHistoryReturn.current?.cid === cid && reviewHistoryReturn.current.cursor === olderBefore) {
          reviewHistoryReturn.current = null;
          setHistory(null);
          setOlderBefore(null);
          atBottom.current = true;
          setNotice('旧资料位置已不可用，已回到最近消息。');
        } else {
          setError((e as Error).message);
        }
      });
    return () => {
      active = false;
    };
  }, [olderBefore, cid, data?.revision]);

  useLayoutEffect(() => {
    const target = reviewHistoryReturn.current;
    const box = transcript.current;
    if (!target || target.cid !== cid || view !== 'chat' || !box || data?.loadingConversation || data?.conversation?.id !== cid) {
      return;
    }
    if (!history && data.conversation.epoch === target.epoch) return;
    reviewHistoryReturn.current = null;
    const message =
      data.conversation.epoch === target.epoch
        ? Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]')).find(
            el => el.dataset.messageId === target.messageId,
          )
        : null;
    if (!message) {
      setHistory(null);
      setOlderBefore(null);
      atBottom.current = true;
      setNotice('旧资料位置已不可用，已回到最近消息。');
      return;
    }
    atBottom.current = false;
    box.focus({preventScroll: true});
    box.scrollTop += message.getBoundingClientRect().top - box.getBoundingClientRect().top - target.offset;
  }, [olderBefore, cid, view, history, data]);

  useEffect(() => {
    if (settings || !focusAfterConnect.current || !input.current || input.current.disabled) return;
    const field = input.current;
    const token = requestAnimationFrame(() => {
      if (!document.querySelector('dialog[open]') && !field.disabled) {
        field.focus();
        focusAfterConnect.current = false;
      }
    });
    return () => cancelAnimationFrame(token);
  }, [settings, busy, data, cid]);

  useEffect(() => {
    if (
      focusNewTopic.current !== cid ||
      !data ||
      data.loadingConversation ||
      data.conversation?.id !== cid ||
      !input.current ||
      input.current.disabled
    ) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (focusNewTopic.current !== cid) return;
      focusNewTopic.current = null;
      const active = document.activeElement;
      if (
        !document.querySelector('dialog[open]') &&
        (active === document.body || active?.id === 'page-title' || active?.getAttribute('aria-label') === '新建对话')
      ) {
        input.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [cid, data]);

  const go = (next: string, createdTopic = false, remember = true) => {
    if (!booted.current) return;
    reviewHistoryReturn.current = null;
    focusNewTopic.current = createdTopic ? next : null;
    fileRequest.current++;
    setRetryWork(null);
    setDocumentWork(null);
    setSourceOpen(false);
    setFinishFile(null);
    setHandoffOpen(false);
    setReconnect(null);
    setDraftChoice(null);
    setRoute(null);
    setFileView(null);
    setConnectFor(null);
    if (next === current.current) {
      viewRef.current = 'chat';
      setView('chat');
      setMenu(false);
      return;
    }
    if (
      remember &&
      (next === 'iris' ||
        next === 'prices' ||
        createdTopic ||
        data?.conversations?.some((c: Row) => c.id === next && c.kind === 'topic'))
    ) {
      focusWrite.current = focusWrite.current
        .catch(() => {})
        .then(async () => {
          await api('compose.focus', {conversationId: next});
        })
        .catch(e => setError((e as Error).message));
    }
    current.current = next;
    viewRef.current = 'chat';
    loaded.current = false;
    lastSnapshotJson.current = '';
    setCid(next);
    setView('chat');
    setSelection(null);
    setArtifact(null);
    setOlderBefore(null);
    setInspector(false);
    setHistory(null);
    setMenu(false);
    setData(d =>
      d
        ? {
            ...d,
            loadingConversation: true,
            conversation: d.conversations.find((x: Row) => x.id === next),
            messages: [],
            actions: [],
            runs: [],
            work: null,
            artifacts: [],
            revisionDrafts: [],
            draft: null,
            draftOrigin: null,
          }
        : d,
    );
    void refresh();
  };

  const perform = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh({includeRooms: viewRef.current === 'rooms'});
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const conversation = data?.conversation;
  const displayed = data?.runs?.find((r: Row) =>
    ['running', 'queued', 'waiting_approval', 'waiting_child'].includes(r.state),
  );
  const foreground = data?.runs?.find((r: Row) => ['running', 'queued', 'waiting_approval'].includes(r.state));
  const stop = () => displayed && void perform(() => command('stop', {runId: displayed.id}));
  const canStartNewContext =
    view === 'chat' &&
    !history &&
    !data?.loadingConversation &&
    conversation?.id === cid &&
    ['main', 'price', 'topic'].includes(conversation?.kind) &&
    data?.contextStatus?.conversationId === cid &&
    data?.contextStatus?.preview?.needsNewContext === true &&
    !displayed;
  const handoff = data?.contextStatus?.conversationId === cid ? data.contextStatus.handoff : null;
  const canChooseHandoff =
    view === 'chat' &&
    !history &&
    !data?.loadingConversation &&
    conversation?.id === cid &&
    ['main', 'price', 'topic'].includes(conversation?.kind) &&
    data?.connection?.connected &&
    !displayed &&
    data?.messages?.some((m: Row) => m.role === 'user' && m.body);

  const reviewReconnect = async () => {
    if (busy || submitLock.current || handoff?.state !== 'reconnectable') return;
    const owner = cid;
    const selectionId = handoff.selectionId;
    submitLock.current = true;
    try {
      await perform(async () => {
        const revision = await book.flush(owner);
        if (current.current !== owner) return;
        const fresh = await api('snapshot', {conversationId: owner});
        if (current.current !== owner) return;
        const selected = fresh.contextStatus?.handoff;
        const profile = fresh.connection?.profile;
        if (
          fresh.conversation?.id !== owner ||
          fresh.draft?.revision !== revision ||
          fresh.connection?.connected ||
          selected?.state !== 'reconnectable' ||
          selected.selectionId !== selectionId ||
          !profile
        ) {
          throw Error('草稿或所选原话已改变，请重新核对。');
        }
        setReconnect({
          conversationId: owner,
          selectionId,
          expectedEpoch: fresh.conversation.epoch,
          expectedDraftRevision: revision,
          receiver: selected.receiver.fingerprint,
          model: selected.receiver.model,
          endpoint: profile.endpoint,
          count: selected.count,
        });
      });
    } finally {
      submitLock.current = false;
    }
  };

  const clearHandoff = async () => {
    if (busy || submitLock.current || !handoff) return;
    submitLock.current = true;
    const owner = cid;
    try {
      await perform(async () => {
        await command('context.handoff.clear', {conversationId: owner, expectedSelection: handoff.selectionId});
        if (current.current === owner) focusAfterConnect.current = true;
      });
    } finally {
      submitLock.current = false;
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault();
        if (!document.querySelector('dialog[open]')) setPalette(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        setSettings('连接');
      }
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (menu) {
          e.preventDefault();
          setMenu(false);
          nav.current?.focus();
        } else if (inspector) {
          e.preventDefault();
          closeInspector();
        } else if (view === 'chat' && displayed) {
          e.preventDefault();
          stop();
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [displayed?.id, inspector, menu, view]);

  useEffect(() => {
    if (atBottom.current && !history && transcript.current) {
      transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }, [data?.revision, rooms, history]);

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || busy || submitLock.current || !loaded.current || canStartNewContext || (handoff && !handoff.usable)) {
      return;
    }
    if (!data?.connection?.connected) {
      setConnectFor(cid);
      setSettings('连接');
      return;
    }
    submitLock.current = true;
    try {
      await perform(async () => {
        const revision = await book.flush(cid);
        const epoch = conversation?.epoch;
        const identity = JSON.stringify([cid, revision, epoch, handoff?.selectionId ?? null]);
        if (sendKey.current.value !== identity) sendKey.current = {value: identity, id: crypto.randomUUID()};
        const out = await command(
          'draft.send',
          {
            conversationId: cid,
            expectedRevision: revision,
            expectedEpoch: epoch,
            ...(handoff ? {expectedSelection: handoff.selectionId} : {}),
          },
          sendKey.current.id,
        );
        book.accepted(cid, out.draftRevision);
        sendKey.current = {value: '', id: ''};
        setDraftChoice(null);
        if (current.current === cid) {
          setOlderBefore(null);
          setHistory(null);
          atBottom.current = true;
        }
      });
    } finally {
      submitLock.current = false;
    }
  };

  const beginNewContext = async () => {
    if (busy || submitLock.current || !loaded.current || !canStartNewContext) return;
    const owner = cid;
    const epoch = conversation?.epoch;
    submitLock.current = true;
    try {
      await perform(async () => {
        await book.flush(owner);
        if (current.current !== owner) return;
        const fresh = await api('snapshot', {conversationId: owner});
        if (current.current !== owner) return;
        if (fresh.conversation?.epoch !== epoch || fresh.contextStatus?.preview?.needsNewContext !== true) {
          throw Error('会话状态已更新，请核对后再操作。草稿仍保留。');
        }
        const signature = JSON.stringify([owner, epoch]);
        if (contextKey.current.value !== signature) {
          contextKey.current = {value: signature, id: crypto.randomUUID()};
        }
        await command('new_context', {conversationId: owner, expectedEpoch: epoch}, contextKey.current.id);
        if (current.current === owner) {
          setOlderBefore(null);
          setHistory(null);
          setNotice('新上下文已开始，草稿与附件保留；没有发送请求或重发工具。');
          focusAfterConnect.current = true;
        }
      });
    } finally {
      submitLock.current = false;
    }
  };

  const chooseFile = async () => {
    const owner = cid;
    await perform(async () => {
      const out = await api('attachment.choose');
      if (out.cancelled || current.current !== owner) return;
      book.edit(owner, {attachment: {filename: out.filename, text: out.text}});
      await book.flush(owner);
      requestAnimationFrame(() => input.current?.focus());
    });
  };

  const reviewConflict = async () => {
    await perform(async () => {
      const stored = (await api('snapshot', {conversationId: cid})).draft;
      if (current.current === cid) setConflict({cid, stored});
    });
  };

  const resolveConflict = async (keepTyped: boolean) => {
    if (!conflict) return;
    await perform(async () => {
      const stored = (await api('snapshot', {conversationId: conflict.cid})).draft;
      if (stored.revision !== conflict.stored.revision) {
        setConflict({...conflict, stored});
        throw Error('本机版本刚有更新，请再次核对');
      }
      await book.reconcile(conflict.cid, stored, keepTyped);
      setConflict(null);
    });
  };

  const beginRoute = async () => {
    if (busy || submitLock.current) return;
    submitLock.current = true;
    const from = cid;
    const to = cid === 'iris' ? 'prices' : 'iris';
    try {
      await perform(async () => {
        const src = await book.flush(from);
        if (book.read(to)) await book.flush(to);
        const s = await api('snapshot', {conversationId: from});
        const dst = s.draftSummaries[to];
        if (current.current !== from) return;
        if (dst.occupied) {
          setRoute({from, to});
          return;
        }
        const value = book.read(from)!.value;
        const result = await command('draft.move', {from, to, sourceRevision: src, targetRevision: dst.revision});
        book.accepted(from, result.fromRevision);
        book.accepted(to, result.toRevision, value);
        if (current.current === from) {
          go(to);
          requestAnimationFrame(() => input.current?.focus());
        }
      });
    } finally {
      submitLock.current = false;
    }
  };

  const hasDraft = (id: string) => {
    const s = book.read(id);
    return s ? !!(s.value.body || s.value.attachment) : !!data?.draftSummaries?.[id]?.occupied;
  };

  const draftBadge = (id: string) =>
    hasDraft(id) ? (
      <small aria-hidden="true" className="nav-draft">
        草稿
      </small>
    ) : null;

  const composeWithIris = async (prefix: string, label: string) => {
    const from = current.current;
    if (!book.read('iris')) {
      try {
        book.receive('iris', (await api('snapshot', {conversationId: 'iris'})).draft);
      } catch {
        setError('未能读取主会话的草稿');
        return;
      }
    }
    if (current.current !== from) return;
    const previous = book.read('iris')?.value.body ?? '';
    go('iris');
    if (!previous) book.edit('iris', {body: prefix});
    setDraftChoice(previous && !previous.startsWith(prefix) ? {prefix, label} : null);
    requestAnimationFrame(() => input.current?.focus());
  };

  const applyDraftChoice = () => {
    if (!draftChoice) return;
    const value = draft.startsWith(draftChoice.prefix) ? draft : draftChoice.prefix + draft;
    if (value.length > 20000) {
      setError('草稿已达到字数上限，请先缩短内容。');
      return;
    }
    book.edit('iris', {body: value});
    setDraftChoice(null);
    input.current?.focus();
  };

  const propose = () => void composeWithIris('帮我创建一个角色，', '用草稿创建角色');

  const openArtifact = async (id: string, owner?: string) => {
    const ticket = ++fileRequest.current;
    const context = current.current;
    setSourceOpen(false);
    setArtifactError('');
    try {
      const item = await api('artifact.read', {artifactId: id, ...(owner ? {conversationId: owner} : {})});
      if (fileRequest.current === ticket && current.current === context) setArtifact(item);
    } catch (e) {
      if (fileRequest.current === ticket && current.current === context) setError((e as Error).message);
    }
  };

  const topics: TopicSummary[] = data?.conversations?.filter((c: Row) => c.kind === 'topic') ?? [];

  const shareTopicFile = async () => {
    if (!artifact || busy || submitLock.current) return;
    const file = artifact;
    submitLock.current = true;
    setBusy(true);
    setArtifactError('');
    try {
      const expectedRevision = book.read('iris') ? await book.flush('iris') : data?.draftSummaries?.iris?.revision;
      if (!Number.isSafeInteger(expectedRevision)) throw Error('主会话草稿仍在读取，请稍后再试');
      const result = await command('topic.stageFile', {
        conversationId: cid,
        artifactId: file.id,
        sha256: file.sha256,
        expectedRevision,
      });
      book.accepted('iris', result.revision, {body: '', attachment: {filename: file.filename, text: file.body}});
      go('iris');
    } catch (e) {
      setArtifactError((e as Error).message);
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  const room = rooms.rooms?.find((r: Row) => r.id === roomId);
  const messages = history ?? data?.messages ?? [];
  const roles = data?.conversations?.filter((c: Row) => c.kind === 'role') ?? [];
  const roomReady =
    !!room &&
    room.participants.every((p: Row) => {
      const member = rooms.roster?.find((r: Row) => r.id === p.id);
      return (
        member?.available === true &&
        (!room.localOnly || p.kind === 'future_local' || data?.connection?.profile?.local === true)
      );
    });
  const visibleMessages = messages
    .filter(
      (m: Row) =>
        !(m.role === 'assistant' && !m.body && m.status !== 'streaming') &&
        !(m.attachment?.type === 'artifact' && data?.work?.artifacts?.some((a: Row) => a.id === m.attachment.artifactId)),
    )
    .filter((m: Row) => m.status !== 'local_note');

  const renderApproval = (a: Row) => (
    <Approval
      key={a.id}
      action={a}
      busy={busy}
      stop={() => void perform(() => command('stop', {runId: a.run_id}))}
      decide={approved =>
        void perform(() =>
          command('approve', {
            actionId: a.id,
            approved,
            originConversationId: cid,
            expectedSignature: a.signature,
          }),
        )
      }
    />
  );

  const locateReview = (reviewRoute: ReviewRoute) => {
    const label =
      view === 'rooms'
        ? (room?.name ?? '讨论房间')
        : cid === 'iris'
          ? 'Iris 主会话'
          : (conversation?.name ?? '原对话');
    let returnPlace: HistoryReturn | undefined;
    const box = transcript.current;
    if (
      view === 'chat' &&
      reviewRoute.surfaceId !== cid &&
      history &&
      olderBefore !== null &&
      box &&
      data?.conversation?.id === cid &&
      Number.isSafeInteger(data.conversation.epoch)
    ) {
      const {top, bottom} = box.getBoundingClientRect();
      const anchor = Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]')).find(el => {
        const r = el.getBoundingClientRect();
        return r.bottom > top && r.top < bottom;
      });
      if (anchor?.dataset.messageId) {
        returnPlace = {
          cursor: olderBefore,
          messageId: anchor.dataset.messageId,
          offset: anchor.getBoundingClientRect().top - top,
          epoch: data.conversation.epoch,
        };
      }
    }
    setReviewVisit({...reviewRoute, origin: {cid, view, label, history: returnPlace}});
    // A review detour is not a new writing location, including if Iris closes here.
    go(reviewRoute.surfaceId, false, false);
  };

  const closeLocatedReview = () => {
    if (!reviewVisit) return;
    const origin = reviewVisit.origin;
    setReviewVisit(null);
    if (origin.cid !== current.current) go(origin.cid, false, false);
    if (origin.view === 'rooms') {
      openRoomsView();
    } else if (origin.history) {
      reviewHistoryReturn.current = {...origin.history, cid: origin.cid};
      atBottom.current = false;
      setOlderBefore(origin.history.cursor);
    } else if (origin.cid !== reviewVisit.surfaceId && book.read(origin.cid)) {
      focusAfterConnect.current = true;
    }
  };

  const openRecord = (kind: RecordSelection['kind'], id: string) => setSelection({kind, id, cid});

  if (data?.startupError) {
    const ready = data.startupError === 'RECOVERY_READY_RESTART';
    const uncertain = data.startupError === 'RECOVERY_READY_UNCERTAIN';
    return (
      <main className="startup" aria-labelledby="startup-title">
        <Avatar size={48} />
        <h1 id="startup-title">
          {ready ? '恢复已切换' : uncertain ? '恢复切换待复核' : '本机资料需要核验'}
        </h1>
        <p>
          {ready
            ? '旧资料已保留。退出并重新打开 Iris，即可核对恢复的资料。'
            : uncertain
              ? '切换记录的持久保存尚未确认。请保留原资料，退出并重新打开核对当前资料。'
              : data.canRestore
                ? '当前资料已保留。可以核验已有的加密备份，或退出后检查资料目录。'
                : '请保留现有资料和备份，退出后核对磁盘和资料目录。'}
        </p>
        {!ready && (
          <p className="muted">
            诊断代码 <code>{data.startupError}</code>
          </p>
        )}
        <div className="actions">
          {data.canRestore && (
            <button type="button" className="primary" onClick={() => setRecovery(true)}>
              从加密备份恢复
            </button>
          )}
          <button
            type="button"
            className={data.canRestore ? '' : 'primary'}
            onClick={() => void api('app.quit').catch(e => setError((e as Error).message))}
          >
            退出 Iris
          </button>
        </div>
        <ErrorText>{error}</ErrorText>
        {data.canRestore && recovery && (
          <Suspense fallback={dialogFallback}>
            <Dialog title="恢复数据" close={() => setRecovery(false)}>
              <Data
                restoreOnly
                changed={() => {
                  setRecovery(false);
                  void refresh();
                }}
              />
            </Dialog>
          </Suspense>
        )}
      </main>
    );
  }

  return (
    <div className={'app ' + (menu ? 'nav-open' : '')}>
      <a
        className="skip"
        href="#main"
        onClick={e => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        跳到对话
      </a>
      <aside className="sidebar" id="iris-navigation">
        <div className="brand">
          <Avatar size={27} />
          <strong>Iris</strong>
        </div>
        <button
          type="button"
          className={'nav-main ' + (view === 'chat' && cid === 'iris' ? 'selected' : '')}
          aria-description={hasDraft('iris') ? '有未发送的本机草稿' : undefined}
          onClick={() => go('iris')}
        >
          <Icon name="chat" />
          <span>Iris 主会话</span>
          {draftBadge('iris')}
          {data?.activeRuns?.some((r: Row) => r.conversation_id === 'iris') && <i className="status-dot" />}
        </button>
        <button type="button" className={view === 'rooms' ? 'selected' : ''} onClick={openRoomsView}>
          <Icon name="room" />
          <span>讨论房间</span>
          {rooms.rooms?.some((r: Row) => r.state === 'running') && <i className="status-dot" />}
        </button>
        <button
          type="button"
          className={view === 'chat' && cid === 'prices' ? 'selected' : ''}
          aria-description={hasDraft('prices') ? '有未发送的本机草稿' : undefined}
          onClick={() => go('prices')}
        >
          <Icon name="clock" />
          <span>价格记录</span>
          {draftBadge('prices')}
        </button>
        <div className="conversation-lists">
          <TopicList
            topics={topics}
            selected={view === 'chat' ? cid : null}
            go={go}
            hasDraft={hasDraft}
            add={() => setTopicEditor({topic: null})}
          />
          <div className="nav-label">
            <span>协作角色</span>
            <button type="button" className="icon" aria-label="从 Iris 创建角色" onClick={propose}>
              <Icon name="plus" size={16} />
            </button>
          </div>
          <nav aria-label="角色会话">
            {roles.map((r: Row) => (
              <button
                type="button"
                key={r.id}
                className={'role-link ' + (view === 'chat' && cid === r.id ? 'selected' : '')}
                onClick={() => go(r.id)}
              >
                <Avatar name={r.name} seed={r.avatar} size={25} />
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {['running', 'queued', 'waiting_approval', 'waiting_child'].includes(r.activity)
                      ? stateName[r.activity]
                      : '协作会话'}
                  </small>
                </span>
              </button>
            ))}
          </nav>
        </div>
        <div className="sidebar-bottom">
          <button type="button" className="quick-nav" aria-label="快速前往" onClick={() => setPalette(true)}>
            <Icon name="search" />
            <span>快速前往</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className="main-usage"
            aria-label="本月用量与当前上下文"
            onClick={() => setUsageOpen(true)}
          >
            <Icon name="clock" />
            <span>
              <MonthlyUsageBrief usage={data?.usage} />
            </span>
          </button>
          <button type="button" aria-label="设置" onClick={() => setSettings('连接')}>
            <Icon name="settings" />
            <span>设置</span>
            <kbd>⌘,</kbd>
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <button
            type="button"
            ref={nav}
            className="icon mobile-nav"
            aria-controls="iris-navigation"
            aria-expanded={menu}
            aria-label="展开会话列表"
            onClick={() => {
              setMenu(!menu);
              setTimeout(() => (document.querySelector('.nav-main') as HTMLElement)?.focus(), 0);
            }}
          >
            <Icon name="menu" />
          </button>
          {view === 'chat' && conversation?.kind === 'role' && (
            <button
              type="button"
              className="session-back"
              aria-label="返回 Iris 主会话"
              onClick={() => go('iris')}
            >
              <Icon name="arrow" size={16} />
              <span>Iris</span>
            </button>
          )}
          <div className={'page-identity' + (view === 'chat' && conversation?.kind === 'topic' ? ' topic-heading' : '')}>
            {view === 'chat' && conversation?.kind === 'role' && (
              <Avatar name={conversation.name} seed={conversation.avatar} size={30} />
            )}
            {data?.demo && <small className="demo-marker">合成资料</small>}
            <h1 id="page-title" tabIndex={-1}>
              {view === 'rooms' ? (room?.name ?? '讨论房间') : (conversation?.name ?? 'Iris')}
            </h1>
            {view === 'chat' && conversation?.kind === 'topic' && (
              <button
                type="button"
                className="icon"
                aria-label="更改对话名称"
                onClick={() => setTopicEditor({topic: conversation})}
              >
                <Icon name="edit" size={15} />
              </button>
            )}
            <span>
              {view === 'rooms'
                ? room
                  ? '共享讨论'
                  : '独立的共享讨论'
                : conversation?.kind === 'role'
                  ? '协作会话'
                  : cid === 'prices'
                    ? '历史成交记录'
                    : conversation?.kind === 'topic'
                      ? '与 Iris 的对话'
                      : '个人助理'}
            </span>
          </div>
          <div className="top-actions">
            <ReviewLocator
              routes={data?.reviewRoutes ?? []}
              conversations={data?.conversations ?? []}
              visit={locateReview}
            />
            {view === 'chat' && conversation?.kind === 'role' && (
              <button type="button" className="icon" aria-label="编辑角色" onClick={() => setEdit(conversation)}>
                <Icon name="edit" />
              </button>
            )}
            <button type="button" className="connection-state" onClick={() => setSettings('连接')}>
              <i className={'connection-dot ' + (data?.connection?.connected ? 'online' : '')} />
              {data?.connection?.connected ? '已连接' : '连接模型'}
            </button>
            {view === 'chat' && (
              <button
                type="button"
                ref={filesTrigger}
                className={'file-toggle ' + (inspector ? 'pressed' : '')}
                aria-label="任务与成果"
                aria-expanded={inspector}
                onClick={() => (inspector ? closeInspector() : setInspector(true))}
              >
                <Icon name="file" size={16} />
                <span>成果</span>
              </button>
            )}
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className={'main' + (view === 'chat' && data && !data.loadingConversation && !messages.length ? ' entry-mode' : '')}
        >
          {error && (
            <div role="alert" className="banner error">
              <span>{error}</span>
              <button type="button" className="icon" aria-label="关闭错误" onClick={() => setError('')}>
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          {notice && (
            <div role="status" className="banner">
              <span>{notice}</span>
              <button type="button" className="icon" aria-label="关闭状态" onClick={() => setNotice('')}>
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          {view === 'chat' ? (
            <>
              <div
                className="transcript"
                tabIndex={-1}
                ref={transcript}
                onScroll={() => {
                  const e = transcript.current;
                  if (e) atBottom.current = e.scrollHeight - e.scrollTop - e.clientHeight < 70;
                }}
              >
                <div className="reading">
                  {(history ? olderExists : data?.hasEarlier) && (
                    <button
                      type="button"
                      className="history"
                      disabled={busy}
                      onClick={() => {
                        atBottom.current = false;
                        setOlderBefore(messages[0].sequence);
                      }}
                    >
                      查看更早记录
                    </button>
                  )}
                  {history && (
                    <button
                      type="button"
                      id="return-to-recent"
                      className="history"
                      onClick={() => {
                        setOlderBefore(null);
                        setHistory(null);
                        atBottom.current = true;
                      }}
                    >
                      回到最近
                    </button>
                  )}
                  {(!data || data.loadingConversation) && (
                    <p className="conversation-loading" role="status">
                      正在读取本机会话…
                    </p>
                  )}
                  {data && !data.loadingConversation && !messages.length && (
                    <div className={'empty' + (conversation?.kind === 'topic' ? ' personal-topic-entry' : '')}>
                      <Avatar size={56} seed={conversation?.avatar ?? 0} />
                      {cid === 'iris' && (
                        <time className="entry-date">
                          {new Date().toLocaleDateString('zh-CN', {month: 'long', day: 'numeric', weekday: 'long'})}
                        </time>
                      )}
                      {conversation?.kind === 'topic' && (
                        <span className="entry-date">{hasInput ? '未发送的草稿' : '与 Iris 的新对话'}</span>
                      )}
                      <h2 className={conversation?.kind === 'topic' ? 'topic-empty' : undefined}>
                        {cid === 'iris' ? '今天，想先做什么？' : cid === 'prices' ? '记下这次购买。' : conversation?.name}
                      </h2>
                      {conversation?.kind === 'role' && <p>{conversation.purpose}</p>}
                    </div>
                  )}
                  {visibleMessages.map((m: Row, index: number) => (
                    <React.Fragment key={m.id}>
                      {(index === 0 ||
                        new Date(m.created_at).toDateString() !==
                          new Date(visibleMessages[index - 1].created_at).toDateString()) && (
                        <div className="day-divider">
                          <time>
                            {new Date(m.created_at).toLocaleDateString('zh-CN', {
                              month: 'long',
                              day: 'numeric',
                              weekday: 'long',
                            })}
                          </time>
                        </div>
                      )}
                      <Message
                        message={m}
                        reviewDocument={messageId => setDocumentWork({conversationId: cid, messageId})}
                        showFile={file => setFileView({...file, submitted: true})}
                        conversation={conversation}
                        go={go}
                        openArtifact={openArtifact}
                        openRecord={openRecord}
                      />
                      {m.outcome?.firstFailure && (
                        <div className="first-failure-action">
                          <button
                            type="button"
                            className="record-link"
                            onClick={() => {
                              setReviewedRetry(null);
                              setRetryWork({conversationId: cid, runId: m.outcome.id});
                            }}
                          >
                            <Icon name="file" size={15} />
                            取回这次输入
                            <Icon name="chevron" size={13} />
                          </button>
                        </div>
                      )}
                      {m.outcome && (history || data?.work?.runId !== m.outcome.id || data?.runs?.[0]?.id !== m.outcome.id) && (
                        <TaskOutcome run={m.outcome} open={() => openRecord('task', m.outcome.id)} />
                      )}
                    </React.Fragment>
                  ))}
                  {!history && conversation?.kind !== 'role' && data?.actions?.map(renderApproval)}
                  {!history &&
                    data?.runs
                      ?.slice(0, 1)
                      .filter(
                        (r: Row) =>
                          r.id !== data?.work?.runId &&
                          !visibleMessages.some((m: Row) => m.outcome?.id === r.id) &&
                          ['failed', 'interrupted', 'cancelled'].includes(r.state),
                      )
                      .map((r: Row) => (
                        <div key={r.id} className="outcome">
                          <Icon name={r.state === 'cancelled' ? 'stop' : 'clock'} size={16} />
                          <span>
                            {stateName[r.state]}
                            <small>{r.decisionNotes?.[0]?.text ?? r.reason}</small>
                          </span>
                          <button type="button" className="record-link" onClick={() => openRecord('task', r.id)}>
                            执行记录
                            <Icon name="chevron" size={13} />
                          </button>
                        </div>
                      ))}
                  {!history && data?.work && (
                    <WorkContinuity
                      work={data.work}
                      outcome={
                        data.runs?.[0]?.id === data.work.runId &&
                        ['failed', 'interrupted', 'cancelled'].includes(data.work.state)
                          ? data.runs[0]
                          : undefined
                      }
                      onOpenExecution={id => openRecord('task', id)}
                      onOpenArtifact={id => void openArtifact(id)}
                      onChanged={refresh}
                      onConfigure={() => setSettings('连接')}
                    />
                  )}
                </div>
              </div>
              <div className="composer-region">
                {canStartNewContext && (
                  <div className="context-recovery">
                    <p>这段对话已无法续接。旧聊天和已保存的附件仍可查看。</p>
                    <button type="button" disabled={busy || !loaded.current} onClick={() => void beginNewContext()}>
                      保留草稿，开始新上下文
                    </button>
                  </div>
                )}
                {history && conversation?.id === cid && conversation?.kind !== 'role' && (
                  <HistoryReview key={cid} actions={data?.actions ?? []} render={renderApproval} busy={busy} />
                )}
                {displayed && (
                  <div className="workbar" role="status">
                    <span className="pulse" />
                    <span>
                      {data?.runLabels?.[displayed.id] ?? stateName[displayed.state]}
                      <small className="work-title">{displayed.task_title}</small>
                    </span>
                    {conversation?.kind !== 'role' && (!data?.work || data.work.runId !== displayed.id) && (
                      <button
                        type="button"
                        onClick={() =>
                          setRevisionWork({
                            runId: displayed.id,
                            goal: displayed.task_title,
                            revision: 1,
                            state: displayed.state,
                            artifacts: [],
                            participants: [],
                            needsRevision: false,
                          })
                        }
                      >
                        调整这次任务
                      </button>
                    )}
                    <button type="button" onClick={stop} aria-label="停止当前工作">
                      停止
                      <kbd>Esc</kbd>
                    </button>
                  </div>
                )}
                {conversation?.kind === 'role' ? (
                  <div className="observer">
                    <Avatar seed={conversation.avatar} size={25} />
                    <span>旁观 {conversation.name} 的工作</span>
                    <button
                      type="button"
                      onClick={() => void composeWithIris('请让 ' + conversation.name + ' ', '用草稿交给' + conversation.name)}
                    >
                      从 Iris 交办
                      <Icon name="arrow" size={16} />
                    </button>
                  </div>
                ) : (
                  <form className="composer" onSubmit={send}>
                    {handoff && (
                      <HandoffSelection
                        handoff={handoff}
                        disabled={busy}
                        clear={() => void clearHandoff()}
                        reconnect={() => void reviewReconnect()}
                      />
                    )}
                    {draftChoice && cid === 'iris' && (
                      <div className="draft-choice" role="group" aria-label="选择草稿用途">
                        <span>主会话里已有草稿</span>
                        <button type="button" onClick={applyDraftChoice}>
                          {draftChoice.label}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraftChoice(null);
                            input.current?.focus();
                          }}
                        >
                          保留原文
                        </button>
                      </div>
                    )}
                    {attachment && (
                      <FileSlip
                        file={attachment}
                        origin={data?.draftOrigin?.name}
                        preview={() => setFileView(attachment)}
                        disabled={busy}
                        remove={() => book.edit(cid, {attachment: null})}
                      />
                    )}
                    <label className="sr" htmlFor="message">
                      {conversation?.kind === 'topic'
                        ? '在「' + conversation.name + '」中给 Iris 的消息'
                        : '给 ' + (conversation?.name ?? 'Iris') + ' 的消息'}
                    </label>
                    <textarea
                      id="message"
                      ref={input}
                      disabled={busy || !loaded.current || !conversation}
                      value={draft}
                      placeholder={
                        attachment
                          ? '这份文件需要怎样处理？'
                          : cid === 'prices'
                            ? '记下商品、价格，或查一笔旧记录…'
                            : '想问什么，或交给 Iris 做什么？'
                      }
                      maxLength={20000}
                      onChange={e => book.edit(cid, {body: e.target.value})}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void send();
                        }
                      }}
                    />
                    <div className="composer-tools">
                      <button
                        type="button"
                        className="icon"
                        aria-label="添加文本附件"
                        disabled={busy}
                        onClick={() => void chooseFile()}
                      >
                        <Icon name="attach" />
                      </button>
                      <button
                        type="button"
                        className="tool-button dictation-trigger"
                        aria-label="语音听写"
                        onClick={() => setDictationOpen(true)}
                      >
                        <Icon name="mic" size={17} />
                        听写
                      </button>
                      <span />
                      {foreground ? (
                        <button
                          className="send stopping"
                          type="button"
                          aria-label="停止当前回复"
                          onClick={stop}
                        >
                          <Icon name="stop" size={17} />
                        </button>
                      ) : (
                        <button
                          type="submit"
                          className={'send' + (!data?.connection?.connected && draft.trim() ? ' connect-to-send' : '')}
                          aria-label={!data?.connection?.connected && draft.trim() ? '连接以发送' : '发送消息'}
                          disabled={busy || !draft.trim() || canStartNewContext || (!!handoff && !handoff.usable)}
                        >
                          {!data?.connection?.connected && draft.trim() ? '连接以发送' : <Icon name="send" size={18} />}
                        </button>
                      )}
                    </div>
                  </form>
                )}
                <div className="composer-meta context-inline">
                  {(hasInput || book.state(cid) !== 'saved') && conversation?.kind !== 'role' ? (
                    <span className="draft-status">
                      {book.state(cid) === 'error'
                        ? '草稿未存好'
                        : book.state(cid) === 'saving'
                          ? '正在存入本机…'
                          : '草稿已存本机'}
                      {book.state(cid) === 'error' ? (
                        <button
                          type="button"
                          onClick={() => (local?.conflict ? void reviewConflict() : void perform(() => book.flush(cid)))}
                        >
                          {local?.conflict ? '核对版本' : '重试'}
                        </button>
                      ) : (
                        (cid === 'iris' || cid === 'prices') &&
                        !data?.draftOrigin && (
                          <button type="button" ref={routeTrigger} disabled={busy} onClick={() => void beginRoute()}>
                            移至{cid === 'iris' ? '价格记录' : ' Iris 主会话'}
                            <Icon name="chevron" size={12} />
                          </button>
                        )
                      )}
                    </span>
                  ) : (
                    <span>{data?.connection?.connected ? data.connection.profile.model : ''}</span>
                  )}
                  {canChooseHandoff && (
                    <button type="button" disabled={busy} onClick={() => setHandoffOpen(true)}>
                      带原话开始新上下文
                    </button>
                  )}
                  {data?.connection?.configured && (
                    <button type="button" aria-label="当前会话上下文估算" onClick={() => setUsageOpen(true)}>
                      {data?.contextStatus?.preview?.available
                        ? '上下文估算 ≤ ' +
                          data.contextStatus.preview.inputUpperBound.toLocaleString() +
                          ' / ' +
                          data.contextStatus.preview.contextLimit.toLocaleString()
                        : '上下文待核对'}
                      {data?.contextStatus?.preview?.historyLimited ? ' · 较早轮次已省略' : ''}
                    </button>
                  )}
                  {data?.usage?.unknown > 0 && (
                    <button type="button" onClick={() => setUsageOpen(true)}>
                      费用待核实 {data?.usage?.unknown} 项
                    </button>
                  )}
                </div>
                {!hasInput && cid === 'iris' && data && !data.loadingConversation && !messages.length && (
                  <div className="entry-actions" aria-label="开始一项工作">
                    <button type="button" disabled={busy} onClick={() => void chooseFile()}>
                      <Icon name="file" size={17} />
                      整理文本文件
                      <Icon name="arrow" size={13} />
                    </button>
                    <button type="button" onClick={() => go('prices')}>
                      <Icon name="clock" size={17} />
                      记一笔价格
                      <Icon name="arrow" size={13} />
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="rooms-view">
              {room ? (
                <>
                  <div className="room-heading">
                    <button
                      type="button"
                      onClick={() => {
                        setRoomId(null);
                        selectedRoom.current = null;
                        void refresh({includeRooms: true});
                      }}
                    >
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
                        <button type="button" onClick={() => void perform(() => api('rooms.pause', {id: room.id}))}>
                          暂停
                        </button>
                        <button type="button" onClick={() => void perform(() => api('rooms.stop', {id: room.id}))}>
                          停止
                        </button>
                      </>
                    ) : (
                      !['completed', 'stopped'].includes(room.state) && (
                        <button
                          type="button"
                          className="primary"
                          disabled={!roomReady}
                          onClick={() => setStartRoom(room)}
                        >
                          {room.state === 'ready' ? '开始讨论' : '确认后继续'}
                        </button>
                      )
                    )}
                    {room.transcript.some((entry: Row) => entry.complete === true) && (
                      <button type="button" onClick={() => setPoster({kind: 'room', id: room.id})}>
                        图片节选
                      </button>
                    )}
                    {room.transcript.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          void perform(async () => {
                            await api('rooms.publish', {id: room.id});
                            setNotice('已将这段记录带回 Iris，尚未请求模型综合。');
                          })
                        }
                      >
                        带回 Iris
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="section-heading">
                    <div>
                      <h2>讨论房间</h2>
                      <p>有明确参与者、共享范围和结束条件。</p>
                    </div>
                    <button type="button" className="primary" onClick={() => setCreateRoom(true)}>
                      <Icon name="plus" size={16} />
                      新建房间
                    </button>
                  </div>
                  <div className="room-list">
                    {rooms.rooms.map((r: Row) => (
                      <button
                        type="button"
                        className="room-row"
                        key={r.id}
                        onClick={() => {
                          setRoomId(r.id);
                          selectedRoom.current = r.id;
                          void refresh({includeRooms: true});
                        }}
                      >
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
                      <small>在设置的连接页逐名字绑定本机模型，再选择讨论参与者。</small>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>
      {inspector && view === 'chat' && (
        <aside className="inspector">
          <header>
            <h2>任务与成果</h2>
            <button type="button" className="icon" aria-label="关闭任务与成果" onClick={closeInspector}>
              <Icon name="close" />
            </button>
          </header>
          <Suspense fallback={inlineFallback}>
            <ArtifactLibrary
              key={cid}
              conversationId={cid}
              newest={data?.artifacts?.[0]?.id ?? ''}
              open={id => void openArtifact(id, cid)}
            />
          </Suspense>
          {data?.revisionDrafts?.length > 0 && (
            <>
              <h3>待继续的修订</h3>
              {data?.revisionDrafts?.map((d: Row) => (
                <button
                  type="button"
                  className="result-row"
                  key={d.runId}
                  onClick={() => {
                    setInspector(false);
                    setRevisionWork({
                      runId: d.runId,
                      goal: d.goal,
                      revision: d.revision,
                      state: d.runState,
                      artifacts: [],
                      participants: [],
                      needsRevision: false,
                    });
                  }}
                >
                  <Icon name="edit" />
                  <span>
                    {d.changes}
                    <small>仅存本机 · 尚未开始</small>
                  </span>
                  <Icon name="chevron" size={14} />
                </button>
              ))}
            </>
          )}
          <h3>最近任务</h3>
          {!data?.runs?.length ? (
            <p className="file-empty">暂无最近任务。</p>
          ) : (
            data.runs.map((r: Row) => (
              <div className="task-row" key={r.id}>
                <span className={'task-marker ' + r.state} />
                <div>
                  <strong>{r.task_title ?? '当前任务'}</strong>
                  <span className="task-state">{stateName[r.state] ?? r.state}</span>
                  <small>
                    {new Date(r.created_at).toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'})} ·{' '}
                    {typeof r.step === 'number' && Number.isFinite(r.step) ? `${r.step} 次模型请求` : '模型请求待核实'}
                  </small>
                  {r.reason && <p>{r.reason}</p>}
                  <button type="button" className="record-link" onClick={() => openRecord('task', r.id)}>
                    执行记录
                    <Icon name="chevron" size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </aside>
      )}
      {fileView && (
        <Dialog title={fileView.filename} close={() => setFileView(null)} wide>
          <small className="file-scope">
            {fileView.submitted ? '随消息保存 · 提交时的文本副本' : '本机草稿 · 选取时的文本副本'}
          </small>
          <pre className="file-body">{fileView.text}</pre>
        </Dialog>
      )}
      {conflict && (
        <Dialog title="核对两个草稿版本" close={() => setConflict(null)} wide>
          <DraftDifference label="当前输入" body={draft} attachment={attachment} />
          <DraftDifference label="本机已保存" {...conflict.stored} />
          <footer className="draft-resolution">
            <button type="button" disabled={busy} onClick={() => void resolveConflict(false)}>
              采用本机版本
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void resolveConflict(true)}>
              保存当前输入
            </button>
          </footer>
        </Dialog>
      )}
      {topicEditor && (
        <TopicEditor
          topic={topicEditor.topic}
          close={() => setTopicEditor(null)}
          done={id => {
            const created = !topicEditor.topic;
            setTopicEditor(null);
            go(id, created);
            void refresh();
          }}
        />
      )}
      {route && (
        <RouteDraft
          from={route.from}
          filename={attachment?.filename}
          close={() => {
            setRoute(null);
            requestAnimationFrame(() => routeTrigger.current?.focus());
          }}
          visit={() => go(route.to)}
        />
      )}
      {reconnect && reconnect.conversationId === cid && (
        <Suspense fallback={dialogFallback}>
          <ReconnectHandoff
            key={reconnect.selectionId}
            target={reconnect}
            close={() => setReconnect(null)}
            connected={() => {
              setReconnect(null);
              focusAfterConnect.current = true;
              void refresh();
            }}
          />
        </Suspense>
      )}
      {handoffOpen && canChooseHandoff && (
        <Suspense fallback={dialogFallback}>
          <ContextHandoff
            key={cid}
            cid={cid}
            name={conversation.name}
            close={() => setHandoffOpen(false)}
            prepare={async () => {
              const owner = cid;
              if (busy || submitLock.current || current.current !== owner) return false;
              await book.flush(owner);
              return current.current === owner;
            }}
            staged={async () => {
              setHandoffOpen(false);
              setOlderBefore(null);
              setHistory(null);
              focusAfterConnect.current = true;
              await refresh();
            }}
          />
        </Suspense>
      )}
      {selection && (
        <Suspense fallback={dialogFallback}>
          <ConversationRecord
            key={selection.id}
            selection={selection}
            revision={data?.revision}
            close={() => setSelection(null)}
            changed={refresh}
          />
        </Suspense>
      )}
      {revisionWork && (
        <ActiveWorkRevision
          work={revisionWork as any}
          close={() => setRevisionWork(null)}
          onChanged={refresh}
          onConfigure={() => setSettings('连接')}
        />
      )}
      {dictationOpen && (
        <Suspense fallback={dialogFallback}>
          <DictationDialog
            key={cid}
            cid={cid}
            close={() => setDictationOpen(false)}
            configure={() => setSettings('连接')}
            apply={text => {
              const value = book.read(cid)?.value.body ?? '';
              book.edit(cid, {body: value + (value ? '\n' : '') + text});
            }}
          />
        </Suspense>
      )}
      {usageOpen && (
        <Suspense fallback={dialogFallback}>
          <UsageDetails context={data?.contextStatus} usage={data?.usage} close={() => setUsageOpen(false)} />
        </Suspense>
      )}
      {settings && (
        <Suspense fallback={dialogFallback}>
          <Settings
            tab={settings}
            correction={retryWork ? correctionField : null}
            returnToReview={!!retryWork}
            close={() => {
              setSettings(null);
              setConnectFor(null);
            }}
            changed={() => void refresh()}
            conversationId={cid}
            onConnected={
              connectFor === cid
                ? () => {
                    if (retryWork?.conversationId === cid) setReviewedRetry(retryWork.runId);
                    focusAfterConnect.current = true;
                    setSettings(null);
                    setConnectFor(null);
                  }
                : undefined
            }
          />
        </Suspense>
      )}
      {edit && (
        <EditRole
          role={edit}
          close={() => setEdit(null)}
          save={async values => {
            await command('role.edit', values);
            setEdit(null);
            await refresh();
          }}
        />
      )}
      {retryWork && retryWork.conversationId === cid && (
        <Suspense fallback={dialogFallback}>
          <FirstRetryReview
            key={retryWork.runId}
            work={retryWork}
            connectionReviewed={reviewedRetry === retryWork.runId}
            suspended={!!settings}
            close={() => setRetryWork(null)}
            onConnect={field => {
              setCorrectionField(field);
              setConnectFor(cid);
              setSettings('连接');
            }}
            retried={async () => {
              setRetryWork(null);
              atBottom.current = true;
              await refresh();
            }}
          />
        </Suspense>
      )}
      {documentWork && documentWork.conversationId === cid && (
        <Suspense fallback={dialogFallback}>
          <ReplyDocumentReview
            key={documentWork.messageId}
            work={documentWork}
            close={() => setDocumentWork(null)}
            saved={async id => {
              setDocumentWork(null);
              await refresh();
              await openArtifact(id);
            }}
          />
        </Suspense>
      )}
      {finishFile && cid === 'iris' && (
        <Suspense fallback={dialogFallback}>
          <RoleReturnReview
            key={finishFile.id}
            artifactId={finishFile.id}
            conversationId={cid}
            receiverKey={JSON.stringify([
              data?.connection?.connected,
              data?.connection?.profile?.fingerprint,
              conversation?.epoch,
              data?.draft?.revision,
            ])}
            suspended={!!settings}
            close={() => {
              const id = finishFile.id;
              setFinishFile(null);
              void openArtifact(id);
            }}
            configure={() => setSettings('连接')}
            sent={async () => {
              setFinishFile(null);
              atBottom.current = true;
              await refresh();
              focusAfterConnect.current = true;
            }}
          />
        </Suspense>
      )}
      {artifact && (
        <Dialog title={artifact.filename} close={() => setArtifact(null)} busy={busy} wide>
          <div className="artifact-toolbar">
            <span>
              Iris 原件 · {new TextEncoder().encode(artifact.body).length.toLocaleString()} B ·{' '}
              {artifact.current ? '当前成果' : '历史成果 · ' + artifact.reason}
            </span>
            {conversation?.kind === 'topic' && artifact.conversation_id === cid && artifact.current && artifact.tracked && (
              <button type="button" className="topic-share" disabled={busy} onClick={() => void shareTopicFile()}>
                放入主会话草稿
              </button>
            )}
            {artifact.current && artifact.tracked && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setPoster({kind: 'artifact', id: artifact.id, conversationId: artifact.conversation_id})
                }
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
              <button type="button" onClick={() => void openArtifact(artifact.returnOrigin.artifactId)}>
                查看来源交件
              </button>
            </div>
          )}
          {cid === 'iris' && artifact.returnedFile && (
            <div className="return-origin">
              <button
                type="button"
                onClick={() => {
                  setFinishFile(artifact);
                  setArtifact(null);
                }}
              >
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
              <button
                type="button"
                onClick={() => {
                  setRevisionWork(artifact.task);
                  setArtifact(null);
                  setInspector(false);
                }}
              >
                继续这项任务
                <Icon name="arrow" size={15} />
              </button>
            </footer>
          )}
        </Dialog>
      )}
      {createRoom && (
        <RoomCreate
          roster={rooms.roster}
          close={() => setCreateRoom(false)}
          created={async r => {
            setCreateRoom(false);
            setRoomId(r.id);
            selectedRoom.current = r.id;
            await refresh({includeRooms: true});
          }}
        />
      )}
      {palette && (
        <Suspense fallback={dialogFallback}>
          <CommandPalette
            topics={topics}
            goTopic={go}
            addTopic={() => setTopicEditor({topic: null})}
            theme={theme}
            showFiles={view === 'chat'}
            close={() => setPalette(false)}
            chooseTheme={setTheme}
            navigate={destination => {
              if (destination === 'iris' || destination === 'prices') go(destination);
              else if (destination === 'rooms') openRoomsView();
              else if (destination === 'files') {
                setInspector(true);
                setMenu(false);
              } else if (destination === 'usage') setUsageOpen(true);
              else setSettings('连接');
            }}
          />
        </Suspense>
      )}
      {reviewVisit && cid === reviewVisit.surfaceId && view === 'chat' && (
        <LocatedReview
          visit={reviewVisit}
          name={cid === 'iris' ? 'Iris 主会话' : (conversation?.name ?? '对话')}
          loaded={!!data && !data.loadingConversation && conversation?.id === cid}
          actions={data?.actions ?? []}
          render={renderApproval}
          busy={busy}
          close={closeLocatedReview}
        />
      )}
      {poster && (
        <Suspense fallback={dialogFallback}>
          <PosterExportDialog source={poster} initialTheme={theme} close={() => setPoster(null)} />
        </Suspense>
      )}
      {startRoom && (
        <RoomStart
          room={startRoom}
          close={() => setStartRoom(null)}
          start={async () => {
            await api('rooms.start', {id: startRoom.id, resume: startRoom.state !== 'ready', acknowledged: true});
            setStartRoom(null);
            await refresh({includeRooms: true});
          }}
        />
      )}
    </div>
  );
}

function HistoryReview({
  actions,
  render,
  busy,
}: {
  actions: Row[];
  render: (action: Row) => React.ReactNode;
  busy: boolean;
}) {
  const [selection, setSelection] = useState<Array<{id: string; signature: string}> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = (selection ?? []).flatMap(ref => {
    const action = actions.find(row => row.id === ref.id && row.signature === ref.signature);
    return action ? [action] : [];
  });
  const close = () => {
    setSelection(null);
    requestAnimationFrame(() => (trigger.current ?? document.getElementById('return-to-recent'))?.focus({preventScroll: true}));
  };

  return (
    <>
      {actions.length > 0 && (
        <button
          ref={trigger}
          type="button"
          className="history-review-open"
          aria-label="核对当前操作"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => setSelection(actions.map(({id, signature}) => ({id, signature})))}
        >
          <Icon name="clock" size={16} />
          <span>{actions.length} 项操作等待核对</span>
          <strong>核对</strong>
          <Icon name="chevron" size={14} />
        </button>
      )}
      {selection && (
        <Dialog title="当前待核对操作" className="history-review-dialog" close={close} busy={busy}>
          {current.length ? current.map(render) : <p role="status">这次选择的提议已处理或失效。</p>}
        </Dialog>
      )}
    </>
  );
}

function TaskOutcome({run, open}: {run: Row; open: () => void}) {
  const reason = String(run.reason ?? '').replace(/^[A-Z_0-9]+[：:]\s*/u, '');
  const guide = run.firstFailure?.guide;
  const summary = guide ? guide.title + (guide.status ? ' · HTTP ' + guide.status : '') : reason || stateName[run.state];

  return (
    <aside className="outcome message-outcome" aria-label="任务结束记录">
      <Icon name={run.state === 'cancelled' ? 'stop' : 'clock'} size={15} />
      <span>
        {summary}
        {guide && <small>{guide.detail}</small>}
        {run.decisionNotes?.[0] && <small>{run.decisionNotes[0].text}</small>}
      </span>
      <button type="button" className="record-link" onClick={open}>
        执行记录
        <Icon name="chevron" size={13} />
      </button>
    </aside>
  );
}

function Message({
  message: m,
  conversation: c,
  go,
  openArtifact,
  openRecord,
  showFile,
  reviewDocument,
}: {
  message: Row;
  reviewDocument: (id: string) => void;
  showFile: (file: TextFile) => void;
  conversation?: Row;
  go: (id: string) => void;
  openArtifact: (id: string) => void;
  openRecord: (kind: RecordSelection['kind'], id: string) => void;
}) {
  const a = m.attachment;
  return (
    <article
      className={'message ' + m.role}
      data-message-id={m.id}
      aria-label={
        m.role === 'user'
          ? a?.type === 'delegated_task'
            ? 'Iris 的交办'
            : '你的消息'
          : m.role === 'system'
            ? '操作记录'
            : (m.actor_name ?? c?.name ?? 'Iris') + ' 的回复'
      }
    >
      {m.role === 'assistant' && <Avatar seed={c?.kind === 'price' && m.actor_name === 'Iris' ? 0 : c?.avatar ?? 0} size={30} />}
      <div className="message-content">
        {m.role !== 'system' && (
          <div className="message-meta">
            {a?.type === 'delegated_task' && <Avatar seed={0} size={20} />}
            <strong>
              {m.role === 'user' ? (a?.type === 'delegated_task' ? 'Iris 交办' : '你') : (m.actor_name ?? c?.name ?? 'Iris')}
            </strong>
            <time>{new Date(m.created_at).toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'})}</time>
            {m.status === 'partial' && <small>未完整结束</small>}
            {m.role === 'assistant' && m.status !== 'streaming' && (
              <button type="button" className="message-source" onClick={() => openRecord('reply', m.id)}>
                <Icon name="layers" size={13} />
                回复依据
              </button>
            )}
          </div>
        )}
        {a?.type === 'delegated_task' ? (
          <div className="delegated-brief">
            <p>{a.task ?? m.body.split(/\n\n\[/)[0]}</p>
            <details>
              <summary>共享资料{a.sharedMemories?.length ? ' · ' + a.sharedMemories.length + ' 条记忆' : ''}</summary>
              {a.sharedMemories?.length > 0 && (
                <ul>
                  {a.sharedMemories.map((body: string, i: number) => (
                    <li key={i}>{body}</li>
                  ))}
                </ul>
              )}
              <pre>{a.sharedInput ?? m.body}</pre>
            </details>
          </div>
        ) : a?.type === 'work_revision' ? (
          <div className="revision-message">
            <small>按修正继续 · 第 {a.revision} 版</small>
            <p>{a.changes ?? '已确认的新任务条件'}</p>
            <details>
              <summary>本次采用的资料</summary>
              <ul>
                {a.memories?.map((fact: Row, i: number) => (
                  <li key={i}>{fact.body}</li>
                ))}
              </ul>
            </details>
          </div>
        ) : (
          m.body &&
          a?.type !== 'memory' && (
            <div className="message-text">{m.role === 'assistant' ? <Markdown body={m.body} /> : m.body}</div>
          )
        )}
        {m.savedReplyDocument && (
          <button type="button" className="message-document-action" onClick={() => openArtifact(m.savedReplyDocument)}>
            <Icon name="file" size={15} />
            已存文稿
          </button>
        )}
        {m.canReviewDocument && (
          <button type="button" className="message-document-action" onClick={() => reviewDocument(m.id)}>
            <Icon name="file" size={15} />
            存为文稿
          </button>
        )}
        {!m.body && m.status === 'streaming' && (
          <span className="typing" aria-label="正在回复">
            •••
          </span>
        )}
        {a?.filename &&
          a.type !== 'artifact' &&
          (typeof a.text === 'string' ? (
            <button
              className="submitted-file"
              type="button"
              onClick={() => showFile({filename: a.filename, text: a.text})}
            >
              <Icon name="file" size={15} />
              {a.filename}
              <Icon name="chevron" size={12} />
            </button>
          ) : (
            <small className="attached-label">{a.filename}</small>
          ))}
        {a?.type === 'artifact' && (
          <button type="button" className="artifact-link" onClick={() => openArtifact(a.artifactId)}>
            <span className="file-symbol">
              <Icon name="file" />
            </span>
            <span>
              <strong>{a.filename}</strong>
              <small>
                {typeof a.bytes === 'number' && Number.isFinite(a.bytes) ? `${a.bytes.toLocaleString()} B · ` : ''}
                已存入 Iris
              </small>
            </span>
            <Icon name="chevron" size={16} />
          </button>
        )}
        {a?.type === 'role_created' && (
          <button type="button" className="inline-result" onClick={() => go(a.roleId)}>
            <Avatar seed={2} size={25} />
            <span>
              {a.name}
              <small>API 角色 · 已创建</small>
            </span>
            <Icon name="arrow" size={16} />
          </button>
        )}
        {a?.type === 'delegation' && (
          <button type="button" className="inline-result" onClick={() => go(a.roleId)}>
            <Icon name="arrow" size={16} />
            <span>
              已交给 {a.roleName}
              <small>{a.task}</small>
            </span>
          </button>
        )}
        {a?.type === 'role_result' && (
          <div className="role-return">
            <header>
              <span>角色返回</span>
              <strong>{a.roleName}</strong>
              <button type="button" onClick={() => go(a.roleId)}>
                查看会话
                <Icon name="chevron" size={13} />
              </button>
            </header>
            <details>
              <summary>{a.complete ? '原始结果' : '部分结果'}</summary>
              <pre>{a.body || '没有完整文字结果。'}</pre>
            </details>
            {a.artifacts?.map((f: Row) => (
              <button type="button" key={f.id} onClick={() => openArtifact(f.id)}>
                {f.filename}
              </button>
            ))}
          </div>
        )}
        {a?.type === 'memory' && <MemorySlip message={m} onOpen={() => openRecord('memory', m.id)} />}
        {a?.type === 'price_receipt' && <Price record={a.record} state={m.priceState} />}
        {a?.type === 'mcp_result' && (
          <details className="receipt">
            <summary>
              远程返回 · {a.tool}
              {a.isError ? ' · 错误' : ''}
            </summary>
            <small>{a.endpoint} · 未信任文本</small>
            <pre>{a.text}</pre>
          </details>
        )}
      </div>
    </article>
  );
}

function Price({record: p, state}: {record?: Row; state?: string}) {
  const [source, setSource] = useState<Row | null>(null);
  const [error, setError] = useState('');

  if (state === 'withdrawn') return <p className="price-receipt">这条价格记录已撤回。</p>;
  if (!p || state === 'unknown') return <p className="price-receipt">这条价格记录待核实。</p>;
  let fields: Row = {};
  try {
    fields = JSON.parse(p.field_sources ?? '{}');
  } catch {
    // Ignore malformed field_sources.
  }

  return (
    <div className="price-receipt">
      {state === 'updated' && <small>历史收据 · 已有更正</small>}
      <header>
        <strong>{p.item}</strong>
        <span>{formatMoney(p.amount_minor, p.currency)}</span>
      </header>
      <p>
        {[
          p.spec,
          p.quantity !== null && fields.quantity
            ? [p.quantity, p.unit].filter(x => x != null && x !== '').join(' ')
            : '数量未提供',
          p.date ?? '日期未提供',
          p.channel,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <details
        onToggle={e => {
          if (e.currentTarget.open && !source) {
            void api('source.read', {sourceId: p.source_id})
              .then(setSource)
              .catch(err => setError((err as Error).message));
          }
        }}
      >
        <summary>
          {p.revision > 1 ? '查看此次修订的原话' : '查看购买原话'} · 第 {p.revision} 版
        </summary>
        <blockquote>{source?.body || error || '正在读取…'}</blockquote>
      </details>
    </div>
  );
}

function Approval({
  action: a,
  busy,
  decide,
  stop,
}: {
  action: Row;
  busy: boolean;
  decide: (approved: boolean) => void;
  stop: () => void;
}) {
  const p = a.args;
  const titles: Record<string, string> = {
    create_role: '创建这个角色',
    delegate: '交给这个角色',
    create_artifact: '保存这份附件',
    remember: '记住这条信息',
    correct_memory: '更正这条记忆',
    forget: '撤回这条记忆',
    record_price: '记下这笔价格',
    correct_price: '更正这条记录',
    delete_price: '撤回这条价格',
    mcp_call: '调用这项远程工具',
  };

  if (!a.reviewable || !Object.hasOwn(titles, a.type)) {
    return (
      <section className="approval unverified" aria-label="提议无法核验">
        <h3>提议无法核验</h3>
        <p>当前记录与原提议不一致，本次操作尚未执行。</p>
        <button type="button" onClick={stop} disabled={busy}>
          结束这次请求
        </button>
      </section>
    );
  }

  return (
    <section className="approval" aria-label={titles[a.type] ?? '核对操作'}>
      <div className="approval-label">
        <span />
        等待你确认
      </div>
      <h3>{titles[a.type] ?? '核对操作'}</h3>
      {a.type === 'create_role' ? (
        <>
          <strong>{p.name}</strong>
          <p>{p.purpose}</p>
          <small>使用当前 API 的角色，不会安装或创建独立模型。</small>
        </>
      ) : a.type === 'delegate' ? (
        <>
          <div className="recipient">
            <Avatar name={p.recipient?.name ?? '角色'} seed={p.recipient?.avatar ?? 1} />
            <strong>交给 {p.recipient?.name ?? '此角色'}</strong>
          </div>
          <p>{p.task}</p>
          {p.recipient?.purpose && (
            <details>
              <summary>角色职责</summary>
              <p>{p.recipient.purpose}</p>
            </details>
          )}
          {p.synthesizeResult && (
            <p className="synthesis-consent">
              同意角色完成后由 Iris 在本任务预算内汇成最终成果，最多追加两次模型请求；新附件仍需核对。
            </p>
          )}
          <small>
            {p.handoff
              ? '同时共享以下本次输入快照及角色设定；不共享其他会话历史。'
              : '分享本段任务、角色设定及下列明确选择的记忆（若有），结果返回 Iris。'}
          </small>
          {p.selectedMemories?.map((m: Row) => (
            <details key={m.id} open className="handoff-preview">
              <summary>选择的记忆 · 版本 {m.revision}</summary>
              <blockquote>{m.body}</blockquote>
              <SharedMemorySource memory={m} />
            </details>
          ))}
          {p.handoff && (
            <details open className="handoff-preview">
              <summary>本次共享资料{p.handoff.attachment ? ' · ' + p.handoff.attachment.filename : ''}</summary>
              <blockquote>{p.handoff.body}</blockquote>
              {p.handoff.attachment && <pre>{p.handoff.attachment.text}</pre>}
            </details>
          )}
        </>
      ) : a.type === 'create_artifact' ? (
        <>
          <strong>{p.filename}</strong>
          <pre className="proposal">{p.body}</pre>
        </>
      ) : a.type === 'correct_memory' ? (
        <>
          <del>{p.current?.body}</del>
          <blockquote>{p.body}</blockquote>
          <small>更正后旧版本依赖会失效，原聊天保留。</small>
        </>
      ) : a.type === 'remember' ? (
        <blockquote>{p.body}</blockquote>
      ) : a.type === 'record_price' ? (
        <>
          <strong>
            {p.item} · {formatMoney(Math.round(p.amount * 100), p.currency)}
          </strong>
          <p>
            {[
              p.quantity !== undefined && p.quantity !== null
                ? [p.quantity, p.unit].filter(x => x != null && x !== '').join(' ')
                : '数量未提供',
              p.spec,
              p.date,
              p.channel,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </>
      ) : a.type === 'correct_price' ? (
        <>
          <Price record={p.current} />
          <p>
            更正为{' '}
            {p.amount !== undefined
              ? formatMoney(Math.round(p.amount * 100), p.currency ?? p.current.currency)
              : '本次明确提供的内容'}
          </p>
        </>
      ) : a.type === 'mcp_call' ? (
        <>
          <strong>{p.toolName}</strong>
          <p className="destination">{p.endpoint}</p>
          <pre>{JSON.stringify(p.input, null, 2)}</pre>
          <small>只发送这些参数，不共享聊天、文件或模型密钥。远端可能收费，停止不保证回滚。</small>
        </>
      ) : (
        <>
          <p>{p.current?.body ?? p.current?.item}</p>
          <small>原聊天仍可查看，后续任务将停用这条记录。</small>
        </>
      )}
      <details>
        <summary>来源与范围</summary>
        <blockquote>{a.source_body}</blockquote>
      </details>
      <footer>
        <button type="button" disabled={busy} onClick={() => decide(false)}>
          拒绝
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => decide(true)}>
          允许这一次
          <Icon name="check" size={15} />
        </button>
      </footer>
    </section>
  );
}

function EditRole({role, close, save}: {role: Row; close: () => void; save: (values: Row) => Promise<void>}) {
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

function RoomCreate({roster, close, created}: {roster: Row[]; close: () => void; created: (r: Row) => Promise<void>}) {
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
                const selected = BOARDROOM_TEMPLATES.find(t => t.id === e.target.value);
                if (selected) {
                  setName(selected.defaultName);
                  setTopic(selected.prompt);
                  setRounds(selected.recommendedRounds);
                }
              }}
            >
              <option value="">空白主题</option>
              {BOARDROOM_TEMPLATES.map(t => (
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

function RoomStart({room, close, start}: {room: Row; close: () => void; start: () => Promise<void>}) {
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

function roomState(state: string) {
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

function SharedMemorySource({memory: m}: {memory: Row}) {
  const [source, setSource] = useState<Row | null>(null);
  const [error, setError] = useState('');

  return (
    <>
      <small>
        保存于 {new Date(m.createdAt).toLocaleString('zh-CN', {dateStyle: 'medium', timeStyle: 'short'})}
      </small>
      <button
        type="button"
        className="source-button"
        onClick={() =>
          void api('source.read', {sourceId: m.sourceId})
            .then(setSource)
            .catch(err => setError((err as Error).message))
        }
      >
        核对来源原话
      </button>
      {source && <blockquote>{source.body}</blockquote>}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

class Boundary extends React.Component<{children: React.ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  render() {
    return this.state.failed ? (
      <main className="startup">
        <h1>界面暂时无法显示</h1>
        <p>数据没有清空。请保留当前输入，关闭后重新打开。</p>
      </main>
    ) : (
      this.props.children
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <Boundary>
    <App />
  </Boundary>,
);
