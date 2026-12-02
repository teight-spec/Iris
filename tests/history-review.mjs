import {randomUUID} from 'node:crypto';
import {expect} from '@playwright/test';

// Call only with the acceptance run's freshly created database.
export function seedReviewHistory(db, conversationId, count=86) {
  const insert = db.prepare(`INSERT INTO messages(id,conversation_id,role,body,status,segment,created_at)
    VALUES(?,?,'system',?,'complete',0,?)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const at = new Date().toISOString();
    for (let i = 0; i < count; i++) insert.run(randomUUID(), conversationId, '合成历史条目 '+i, at);
    db.exec("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='revision'; COMMIT");
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function reviewFromHistory(page, title, allow) {
  const button = name => page.getByRole('button',{name,exact:true});
  await expect(page.getByRole('region',{name:title})).toBeVisible();
  await button('查看更早记录').click();
  const earlier = page.getByText('合成历史条目 0',{exact:true});
  const recent = button('回到最近');
  const trigger = button('核对当前操作');
  const dialog = page.getByRole('dialog',{name:'当前待核对操作'});
  await expect(earlier).toBeVisible();
  await expect(trigger).toBeInViewport();
  await trigger.click();
  await expect(dialog.getByRole('region',{name:title})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('region',{name:title}).getByRole('button',{name:allow?'允许这一次':'拒绝',exact:true}).click();
  await expect(dialog.getByRole('status')).toHaveText('这次选择的提议已处理或失效。');
  await button('关闭当前待核对操作').click();
  await expect(recent).toBeFocused();
  await expect(earlier).toBeVisible();
  await recent.click();
}
