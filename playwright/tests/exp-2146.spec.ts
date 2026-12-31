/**
 * Copyright since 2026 Mifos Initiative
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

import { mkdirSync } from 'fs';
import { test, expect } from '../fixtures/test-fixtures';
import { createActiveTestClient } from '../factories/client.factory';
import { E2E_LOAN_PRODUCT_NAME } from '../factories/loan.factory';
import { CreateClientPage } from '../pages';
import { CreateLoanAccountPage } from '../pages/loans/create-loan-account.page';
import { fillDateField } from '../pages/material-form-helpers';

// Records what happens. It does not fail for the bug itself, only if a step can not be done.
test.use({ timezoneId: 'Asia/Kolkata' });
mkdirSync('exp-shots', { recursive: true });
const V1 = '/fineract-provider/api/v1';
const say = (key: string, value: unknown) => console.log(`OBS ${key}: ${JSON.stringify(value)}`);

const columns = [
  { name: 'agrees', type: 'Boolean', mandatory: true },
  { name: 'met_at', type: 'DateTime', mandatory: false },
  { name: 'born_on', type: 'Date', mandatory: false }
];

async function call(api: any, method: 'get' | 'post', path: string, data?: unknown) {
  const res = await api.ctx[method](V1 + path, data ? { data } : undefined);
  return { status: res.status(), body: await res.json().catch((): any => null) };
}

async function createTable(api: any, name: string, table: string, subType?: string) {
  const made = await call(api, 'post', '/datatables', {
    datatableName: name,
    apptableName: table,
    multiRow: false,
    ...(subType ? { entitySubType: subType } : {}),
    columns
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
}

async function requireTable(api: any, name: string, table: string) {
  const made = await call(api, 'post', '/entityDatatableChecks', { entity: table, status: 100, datatableName: name });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
}

async function fillWhen(step: any, stage: string) {
  const met = step.locator('mat-form-field').filter({ hasText: 'Met At' }).locator('input');
  const born = step.locator('mat-form-field').filter({ hasText: 'Born On' }).locator('input');
  const type = await met.getAttribute('type');
  say(`${stage} type of the date-time input`, type);
  if (type === 'datetime-local') {
    await met.fill('2024-01-05T14:35');
  } else {
    await fillDateField(met, '05 January 2024');
  }
  await fillDateField(born, '02 January 1990');
}

test('1 formats that Fineract accepts', async ({ fineractApi, apiSetup, cleanupGuard }) => {
  const client = await createActiveTestClient(apiSetup, cleanupGuard);
  await createTable(fineractApi, 'format_probe', 'm_client', 'PERSON');
  const time = '2024-01-05 14:35';
  const variants: [string, any][] = [
    ['only dateFormat yyyy-MM-dd', { met_at: time, dateFormat: 'yyyy-MM-dd' }],
    ['only dateFormat yyyy-MM-dd HH:mm', { met_at: time, dateFormat: 'yyyy-MM-dd HH:mm' }],
    ['both formats', { met_at: time, dateFormat: 'yyyy-MM-dd', dateTimeFormat: 'yyyy-MM-dd HH:mm' }],
    ['only dateTimeFormat, no date', { met_at: time, born_on: null, dateTimeFormat: 'yyyy-MM-dd HH:mm' }]
  ];
  for (const [name, extra] of variants) {
    const path = `/datatables/format_probe/${client.resourceId}`;
    const sent = await call(fineractApi, 'post', path, {
      agrees: false,
      born_on: '1990-01-02',
      locale: 'en',
      ...extra
    });
    const read = await call(fineractApi, 'get', `${path}?genericResultSet=true`);
    say(`API ${name}`, {
      status: sent.status,
      error: sent.body?.errors?.[0]?.developerMessage ?? sent.body?.developerMessage,
      row: read.body?.data?.[0]?.row
    });
    if (sent.status === 200) {
      const del = await (fineractApi as any).ctx.delete(V1 + path);
      expect(del.ok()).toBe(true);
    }
  }
});

test('2 create loan', async ({ page, fineractApi, apiSetup, cleanupGuard }) => {
  await apiSetup.ensureMinimalLoanProduct();
  const client = await createActiveTestClient(apiSetup, cleanupGuard);
  await createTable(fineractApi, 'loan_visit', 'm_loan');
  await requireTable(fineractApi, 'loan_visit', 'm_loan');

  const create = new CreateLoanAccountPage(page, client.resourceId);
  await create.navigate();
  await create.selectProduct(E2E_LOAN_PRODUCT_NAME);
  await create.fillDetailsStep({ submittedOnDate: '03 January 2024', expectedDisbursementDate: '03 January 2024' });
  await create.goToNextStep();
  await create.fillTermsStep();
  await create.goToNextStep();
  await create.goToNextStep();
  await create.waitForSchedule();
  await create.stepHeader('loan_visit').click();
  const step = page.locator('mifosx-loans-account-datatable-step');
  await expect(step.locator('mat-checkbox')).toBeVisible();
  await fillWhen(step, 'loan');
  await page.screenshot({ path: 'exp-shots/loan-step.png' });
  say('loan preview tab with the box untouched', await create.stepHeader('PREVIEW').count());

  for (const stage of ['untouched', 'ticked and unticked']) {
    if (stage !== 'untouched') {
      await create.stepHeader('loan_visit').click();
      const box = step.locator('mat-checkbox input');
      await box.check();
      await box.uncheck();
    }
    await create.stepHeader('PREVIEW').click();
    const answered = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/v1\/loans(\?.*)?$/.test(r.url())
    );
    await create.submitButton.click();
    const response = await answered;
    const body = await response.json().catch((): any => null);
    say(`loan ${stage} sent`, response.request().postDataJSON()?.datatables);
    say(`loan ${stage} answer`, {
      status: response.status(),
      error: body?.errors?.[0]?.developerMessage ?? body?.developerMessage
    });
    if (response.status() === 200) {
      const read = await call(fineractApi, 'get', `/datatables/loan_visit/${body.loanId}?genericResultSet=true`);
      say(`loan ${stage} saved`, read.body?.data?.[0]?.row);
      break;
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'exp-shots/loan-refused.png' });
  }
});

test('3 create client', async ({ page, fineractApi }) => {
  await createTable(fineractApi, 'kyc_visit', 'm_client', 'PERSON');
  await requireTable(fineractApi, 'kyc_visit', 'm_client');
  const offices = await fineractApi.getOffices();

  const create = new CreateClientPage(page);
  await create.navigate();
  await create.waitForLoad();
  await create.fillGeneralStep({
    office: offices[0].name,
    legalForm: 'PERSON',
    firstname: 'Exp',
    lastname: `Visit${Date.now()}`,
    submittedOnDate: '01 January 2024'
  });
  await create.goToStep('Kyc Visit');
  const step = page.locator('mifosx-client-datatable-step');
  await expect(step.locator('mat-checkbox')).toBeVisible();
  await fillWhen(step, 'client');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'exp-shots/client-step-untouched.png' });
  const untouched = await create.stepHeader('Preview').count();
  say('client preview tab with the box untouched', untouched);
  if (!untouched) {
    const box = step.locator('mat-checkbox input');
    await box.check();
    await box.uncheck();
    await page.waitForTimeout(500);
    say('client preview tab after tick and untick', await create.stepHeader('Preview').count());
    await page.screenshot({ path: 'exp-shots/client-step-after-toggle.png' });
  }
  const answered = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/v1\/clients(\?.*)?$/.test(r.url())
  );
  await create.goToStep('Preview');
  await create.previewSubmitButton.click();
  const response = await answered;
  const body = await response.json().catch((): any => null);
  say('client sent', response.request().postDataJSON()?.datatables);
  say('client answer', { status: response.status(), error: body?.errors?.[0]?.developerMessage });
  if (response.status() === 200) {
    const read = await call(fineractApi, 'get', `/datatables/kyc_visit/${body.clientId}?genericResultSet=true`);
    say('client saved', read.body?.data?.[0]?.row);
  }
});
