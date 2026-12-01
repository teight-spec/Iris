import React from 'react';
import {Row} from './api';
import './usage-view.css';

export const measuredNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const usageCount = (value: unknown) => measuredNumber(value) ? value.toLocaleString() : '待核实';
export const usageMoney = (value: unknown) => measuredNumber(value) ? '¥' + (value / 1000000).toFixed(4) : '待核实';
export function reportedSubtotal(usage?: Row | null) {
  const input=usage?.knownInputTokens??usage?.measuredInputTokens;
  const output=usage?.knownOutputTokens??usage?.measuredOutputTokens;
  const hasReceipt=measuredNumber(usage?.measuredRequestCount)&&usage.measuredRequestCount>0
    || measuredNumber(input)&&measuredNumber(output)&&input+output>0;
  return hasReceipt&&measuredNumber(input)&&measuredNumber(output)
    ? usageCount(input)+' / '+usageCount(output)+' token' : '尚无可核验已报用量';
}
export function reportedEstimate(usage?: Row | null) {
  return reportedSubtotal(usage)==='尚无可核验已报用量'?'尚无已报小计可估价'
    : amount(usage?.measuredCostEstimate,usage?.knownMeasuredCostEstimate);
}
export function priceSourceLabel(source?:string) {
  return ({direct:'官方域名标识',custom:'自定义公网端点',local:'回环端点',unattributed:'端点未标明'} as Record<string,string>)[source??'']??'端点未标明';
}
export function RequestMeterDetails({meter}: {meter?:Row}) {
  if(!meter)return <small>金额记录待核实</small>;
  return <div className="request-meter-details">
    <small>{meter.notSent?'确认未发送 · 未计入占额':measuredNumber(meter.estimate)?'按已报用量估价 '+usageMoney(meter.estimate):'估价待核实 · 保守占额 '+usageMoney(meter.held)}</small>
    <small>{priceSourceLabel(meter.priceSource)} · {meter.priceBasis==='saved_user_cny_rates'?'使用请求保存的设置单价':'旧金额来源未完整标明'}</small>
    {meter.invalid&&<small>计量记录需核验</small>}
  </div>;
}
function amount(total: unknown, known: unknown) {
  return measuredNumber(total) ? usageMoney(total)
    : measuredNumber(known) ? '已知部分 ' + usageMoney(known) + ' · 总额待核实' : '待核实';
}
export function MonthlyUsageBrief({usage}: {usage?: Row | null}) {
  return <><strong>本月已报小计 {reportedSubtotal(usage)}</strong>
    <small>按已报小计估价 {reportedEstimate(usage)}</small>
    <small>预算占额 {amount(usage?.committed, usage?.knownCommitted)}</small>
    {!!usage?.modelPending && <small>模型请求待核实 {usageCount(usage.modelPending)} 项</small>}
    {!!usage?.unknownCostCount && <small>缺少估价 {usageCount(usage.unknownCostCount)} 项</small>}
    {usage?.budgetBlocked && <small>计量待核验 · 暂停新请求</small>}
  </>;
}
function UsageRow({label, children}: {label: string; children: React.ReactNode}) {
  return <div className="setting-row usage-measure"><span>{label}</span><strong>{children}</strong></div>;
}
export function MonthlyUsageRows({usage: u}: {usage?: Row | null}) {
  return <>
    <UsageRow label="已报输入 / 输出小计">{reportedSubtotal(u)}</UsageRow>
    <UsageRow label="按已报小计估价">{reportedEstimate(u)}</UsageRow>
    <UsageRow label="预算占额合计">{amount(u?.committed, u?.knownCommitted)}</UsageRow>
    <UsageRow label="待核实部分的保守占额">{amount(u?.held, u?.knownHeld)}</UsageRow>
    <UsageRow label="模型请求待核实 / 确认未发送">{usageCount(u?.modelPending)} / {usageCount(u?.modelNotSent)}</UsageRow>
    <UsageRow label="缺少估价 / 计量异常">{usageCount(u?.unknownCostCount)} / {usageCount(u?.invalidCount)}</UsageRow>
    <UsageRow label="用量未完整确认">{usageCount(u?.measurementUnknown)} 项</UsageRow>
    <UsageRow label="听写上限占额（单列）">{usageMoney(u?.dictationHeldEstimate)} · {usageCount(u?.dictationCalls)} 次 / 待核实 {usageCount(u?.dictationUnknown)}</UsageRow>
    <UsageRow label="恢复前保守占额（单列）">{usageMoney(u?.recoveryHold)}</UsageRow>
    {u?.priceSources && <p className="footnote">端点标识：官方域名 {usageCount(u.priceSources.direct)} · 自定义公网 {usageCount(u.priceSources.custom)} · 回环 {usageCount(u.priceSources.local)} · 未标明 {usageCount(u.priceSources.unattributed)}</p>}
    {u?.budgetBlocked && <p className="footnote" role="status">计量尚未核验，已暂停新请求。</p>}
    <p className="footnote">端点标识不证明账单账户或代理关系。估价使用各连接填写并随请求保存的单价，不是服务商账单、余额或订阅额度。预算占额包含保守预留，不代表已花费；未知不按零处理。回环地址不保证服务离线或免费。</p>
  </>;
}
