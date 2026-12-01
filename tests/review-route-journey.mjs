import assert from 'node:assert/strict';
import {expect} from '@playwright/test';

// Enter with a real pending synthetic price proposal. Leave it pending so the
// caller can continue checking the ordinary approval surface and old history.
export async function visitPriceReview(page,requests,mainBody){
  const button=name=>page.getByRole('button',{name,exact:true});
  await expect(page.getByRole('region',{name:'记下这笔价格'})).toBeVisible();
  const n=requests.length;
  await button('Iris 主会话').click();await expect(page.locator('#message')).toHaveValue(mainBody);
  await button('待核对，1 项').click();
  const dialog=page.getByRole('dialog',{name:'价格记录 · 待核对'});
  await expect(dialog.getByRole('region',{name:'记下这笔价格'})).toBeVisible();
  await expect(page.locator('#page-title')).toHaveText('价格记录');
  const savedLocation=await page.evaluate(async()=>(await window.iris.invoke('compose.location')).result.conversationId);
  assert.equal(savedLocation,'iris','a review detour is not a new writing location');
  await dialog.getByRole('button',{name:'返回Iris 主会话'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#message')).toHaveValue(mainBody);
  await expect(page.locator('#message')).toBeFocused();
  assert.equal(requests.length,n,'visiting a review must not call the model or decide the action');
  await button('价格记录').click();
}
