import assert from 'node:assert/strict';
import {expect} from '@playwright/test';

// Enter with a real pending synthetic price proposal. Leave it pending so the
// caller can continue checking the ordinary approval surface and old history.
export async function visitPriceReview(page,requests,mainBody,{olderReading=false}={}){
  const button=name=>page.getByRole('button',{name,exact:true});
  await expect(page.getByRole('region',{name:'记下这笔价格'})).toBeVisible();
  const n=requests.length;
  await button('Iris 主会话').click();await expect(page.locator('#message')).toHaveValue(mainBody);
  let previousOffset;
  const older=page.locator('.transcript article.message').filter({hasText:/^合成历史条目 30$/});
  const offset=()=>older.evaluate(m=>m.getBoundingClientRect().top-m.closest('.transcript').getBoundingClientRect().top);
  if(olderReading){
    await button('查看更早记录').click();
    await expect(older).toBeVisible();
    await older.evaluate(m=>{
      const box=m.closest('.transcript');
      box.scrollTop+=m.getBoundingClientRect().top-box.getBoundingClientRect().top-9;
    });
    previousOffset=await offset();
    assert.ok(Math.abs(previousOffset-9)<2);
  }
  await button('待核对，1 项').click();
  const dialog=page.getByRole('dialog',{name:'价格记录 · 待核对'});
  await expect(dialog.getByRole('region',{name:'记下这笔价格'})).toBeVisible();
  await expect(page.locator('#page-title')).toHaveText('价格记录');
  const savedLocation=await page.evaluate(async()=>(await window.iris.invoke('compose.location')).result.conversationId);
  assert.equal(savedLocation,'iris','a review detour is not a new writing location');
  await dialog.getByRole('button',{name:'返回Iris 主会话'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#message')).toHaveValue(mainBody);
  if(olderReading){
    await expect(button('回到最近')).toBeVisible();
    await expect.poll(async()=>Math.abs((await offset())-previousOffset)).toBeLessThan(2);
    await expect(page.locator('.transcript')).toBeFocused();
  }else await expect(page.locator('#message')).toBeFocused();
  assert.equal(requests.length,n,'visiting a review must not call the model or decide the action');
  await button('价格记录').click();
}
