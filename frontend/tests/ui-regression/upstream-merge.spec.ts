// 职责: 验证上游任务管理与 Mini 独立模型设置在合并后的交互契约。
// 关联文件:
//   frontend/tests/ui-regression/helpers.ts
//   frontend/tests/ui-regression/harness.tsx
//   frontend/src/features/plugins/components/plugin-tasks.tsx
//   frontend/src/features/channels/components/channels-model-mapping-dialog.tsx
import { expect, test } from '@playwright/test';
import { openFixture } from './helpers';
import { channel } from './fixtures';

test('price sync and Mini independent models save together without dropping existing restrictions', async ({page}) => {
 const {operations,errors}=await openFixture(page,'native-ui');
 await page.getByTestId('open-alias-settings').click();
 await page.getByPlaceholder('e.g., deepseek',{exact:true}).fill('mini');
 await page.getByRole('switch',{name:'Sync model prices from provider',exact:true}).click();
 await page.locator('#independentListing').check();
 await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();
 await expect(page.getByRole('dialog')).not.toBeVisible();
 const saved=operations.find(op=>op.operationName==='UpdateChannel')!;
 expect(saved.variables.input.settings).toMatchObject({syncModelPrices:true,independentListing:true,extraModelPrefix:'mini',hammerRetry:channel.settings.hammerRetry});
 expect(saved.variables.input.settings.modelApiFormatPolicies).toBeDefined();
 expect(errors).toEqual([]);
});

test('Owner task controls run and pause the declared task while read-only view hides mutations',async({page})=>{
 const {operations,errors}=await openFixture(page,'plugin-tasks');
 await page.getByRole('button',{name:'Run now',exact:true}).click();
 await expect(page.getByText(/Last run .*Succeeded/)).toBeVisible();
 expect(operations.find(op=>op.operationName==='RunPluginTask')?.variables).toEqual({id:'gid://axonhub/Plugin/77',key:'quota'});
 await page.getByRole('button',{name:'Pause',exact:true}).click();
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toBeVisible();
 expect(operations.find(op=>op.operationName==='UpdatePluginTask')?.variables).toMatchObject({key:'quota',paused:true});
 expect(errors).toEqual([]);
 await page.goto('/tests/ui-regression/index.html?case=plugin-tasks-readonly');
 await expect(page.getByText('Tasks',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Run now',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
});
