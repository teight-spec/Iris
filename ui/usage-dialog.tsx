import React, {useState} from 'react';
import {api, type Row} from './api';
import {Dialog} from './components';
import {CacheUsage} from './record-inline';
import {MonthlyUsageRows, usageCount} from './usage-view';

export function UsageDetails({
  context,
  usage,
  close,
}: {
  context?: Row;
  usage?: Row;
  close: () => void;
}) {
  const preview = context?.preview;
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const saveMonth = async () => {
    setBusy(true);
    setNotice('');
    try {
      const r = await api('ledger.saveMonth', {});
      setNotice(
        r.cancelled
          ? '已取消保存'
          : `已保存 ${r.filename} · ${r.requests} 次请求，${r.unknown} 项待核实`,
      );
    } catch (e) {
      setNotice('保存失败：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="上下文与用量" close={close}>
      <h3>{context?.conversationName ?? '当前会话'} 的上下文</h3>
      <div className="setting-row">
        <span>本机输入预估上界</span>
        <strong>
          {preview?.available
            ? '≤ ' + preview.inputUpperBound.toLocaleString() + ' / ' + preview.contextLimit.toLocaleString()
            : '暂未估算'}
        </strong>
      </div>
      {preview?.available ? (
        <p className="footnote">
          包含固定提示、工具定义和本段有效历史；这是保守字节上界，不是服务商 tokenizer 的实际占用。另为输出保留{' '}
          {preview.outputReserve} token。
        </p>
      ) : (
        <p className="footnote">{preview?.reason ?? '尚无连接配置'}</p>
      )}
      <div className="setting-row">
        <span>最近服务已报输入 / 输出</span>
        <strong>
          {context?.lastReported
            ? usageCount(context.lastReported.inputTokens) +
              ' / ' +
              usageCount(context.lastReported.outputTokens) +
              ' token'
            : '尚无已报用量'}
        </strong>
      </div>
      <CacheUsage
        cache={context?.lastReported?.cache}
        show={
          context?.lastReported?.cache != null ||
          context?.protocol === 'deepseek-flash' ||
          context?.lastReported?.protocol === 'deepseek-flash'
        }
      />
      {preview?.historyLimited && (
        <p className="footnote">较早轮次已省略，模型不会看到整段历史；可从聊天入口选择原话开始新段。</p>
      )}
      <h3 className="usage-heading">本月本机账本</h3>
      <MonthlyUsageRows usage={usage} />
      <div className="usage-export">
        <button type="button" disabled={busy} onClick={() => void saveMonth()}>
          导出本月账本
        </button>
        {notice && <small role="status">{notice}</small>}
      </div>
    </Dialog>
  );
}
