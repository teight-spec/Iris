export type Row = Record<string, any>;

declare global {
  interface Window {
    iris: {
      invoke: (kind: string, payload?: unknown) => Promise<Row>;
      onPrepareClose: (callback: () => Promise<boolean>) => () => void;
      onChange: (callback: () => void) => () => void;
    };
  }
}

export async function api<T = Row>(kind: string, payload: unknown = {}): Promise<T> {
  const result = await window.iris.invoke(kind, payload);
  if (!result.ok) {
    throw Object.assign(new Error(result.error.message), {code: result.error.code});
  }
  return result.result;
}

export const command = (kind: string, payload: unknown, id: string = crypto.randomUUID()) =>
  api('command', {id, kind, payload});

export const formatMoney = (minor: number, currency: string) =>
  new Intl.NumberFormat('zh-CN', {style: 'currency', currency}).format(minor / 100);

export const stateName: Record<string, string> = {
  queued: '等待执行位置',
  running: '正在处理',
  waiting_approval: '等待你核对',
  waiting_child: '角色正在处理',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已停止本机后续',
  interrupted: '已中断，未自动重发',
};
