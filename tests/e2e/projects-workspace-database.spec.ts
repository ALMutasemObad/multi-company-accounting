import { expect, test, type Page } from '@playwright/test';
import { createConnection } from 'mariadb';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// ADR-182 acceptance on the real API and the migrated, seeded database of the E2E gate.
// The mocked twin (projects-workspace.spec.ts) covers the permission variants.

const newProject = (page: Page) => page.getByRole('button', { name: 'New project', exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'What kind of project?' });
const internalForm = (page: Page) => page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'New project' }) });
const projectRow = (page: Page, name: string) => page.locator('.data-table tbody tr').filter({ hasText: name });

const uniqueSuffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Sends a write through the page, so the session cookie, origin and CSRF rules are the real ones. */
async function post<T>(page: Page, path: string, body: unknown, options: { anonymous?: boolean } = {}): Promise<T> {
  const result = await page.evaluate(async ({ path, body, anonymous }) => {
    const sessionToken = () => sessionStorage.getItem(Object.keys(sessionStorage).find((key) => key.endsWith('csrf')) ?? '');
    const token = anonymous
      ? (await (await fetch('/api/v1/auth/csrf')).json() as { csrfToken: string }).csrfToken
      : sessionToken();
    const response = await fetch(`/api/v1${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': token ?? '', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, status: response.status, text: await response.text() };
  }, { path, body, anonymous: options.anonymous ?? false });
  expect(result.ok, `POST ${path} answered ${result.status}: ${result.text}`).toBe(true);
  return (result.text ? JSON.parse(result.text) : undefined) as T;
}

async function signIn(page: Page, email: string, password: string) {
  await page.addInitScript(() => localStorage.setItem('mcap.locale', 'en'));
  await page.goto('/');
  const login = page.locator('.login-card');
  await login.locator('[name="email"]').fill(email);
  await login.locator('[name="password"]').fill(password);
  await login.getByRole('button', { name: 'Secure sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible({ timeout: 30_000 });
}

async function openProjects(page: Page) {
  await page.goto('/#projects');
  await expect(page.getByRole('heading', { name: 'Project management' })).toBeVisible();
  await expect(newProject(page)).toBeVisible();
}

async function createEmployee(page: Page, suffix: string) {
  const name = `Project lead ${suffix}`;
  await post(page, '/hr/employees', { nameAr: name, nameEn: name, employmentType: 'FULL_TIME', hireDate: '2026-01-01' });
  return name;
}

async function fillInternalProject(page: Page, name: string, managerName: string) {
  const form = internalForm(page);
  await form.getByLabel('Project name').fill(name);
  await form.getByLabel('Search — Project manager').fill(managerName);
  const manager = form.getByRole('combobox', { name: 'Project manager', exact: true });
  const option = manager.locator('option').filter({ hasText: managerName });
  await expect(option).toHaveCount(1);
  await manager.selectOption((await option.getAttribute('value'))!);
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
}

test('a company with both modules creates one project of each type and sees them in one list', async ({ page }) => {
  const password = process.env.SEED_ADMIN_PASSWORD;
  expect(password, 'The E2E gate seeds the administrator with SEED_ADMIN_PASSWORD').toBeTruthy();
  const suffix = uniqueSuffix();
  const internalName = `Internal ${suffix}`;
  const clientName = `Client ${suffix}`;
  const customerName = `Customer ${suffix}`;

  await signIn(page, 'admin@mcap.local', password!);
  const managerName = await createEmployee(page, suffix);
  await post(page, '/customers', { nameAr: customerName, nameEn: customerName });

  await openProjects(page);
  await newProject(page).click();
  await question(page).getByRole('button', { name: 'Internal project' }).click();
  await fillInternalProject(page, internalName, managerName);
  await page.getByRole('button', { name: 'Back to projects' }).click();

  await newProject(page).click();
  await question(page).getByRole('button', { name: 'Client project' }).click();
  const clientForm = page.getByRole('dialog', { name: 'Create client project' });
  const customer = clientForm.locator('[name="customerId"]');
  const customerOption = customer.locator('option').filter({ hasText: customerName });
  await expect(customerOption).toHaveCount(1);
  await customer.selectOption((await customerOption.getAttribute('value'))!);
  await clientForm.locator('[name="nameAr"]').fill(clientName);
  await clientForm.locator('[name="nameEn"]').fill(clientName);
  await clientForm.locator('[name="kind"]').selectOption('PROFESSIONAL_PROJECT');
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/professional-projects'));
  await clientForm.locator('button[type="submit"]').click();
  expect((await created).status()).toBe(201);
  await expect(clientForm).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to projects' }).click();

  await page.getByLabel('Search by name or code').fill(suffix);
  await expect(page.locator('.data-table tbody tr')).toHaveCount(2);
  await expect(projectRow(page, internalName)).toContainText('Internal');
  await expect(projectRow(page, clientName)).toContainText('For a client');

  await page.getByLabel('Project type').selectOption('client');
  await expect(projectRow(page, internalName)).toHaveCount(0);
  await expect(projectRow(page, clientName)).toBeVisible();
});

test('a company with the general module alone sees no type question and no billing sections', async ({ page }) => {
  const suffix = uniqueSuffix();
  const email = `e2e.projects.${suffix}@mcap.local`;
  const password = 'E2E-Only-Owner-Password-2026!';
  const companyName = `E2E Projects ${suffix}`;
  await registerCompany(page, { email, password, companyName });
  await keepOnlyGeneralProjects(companyName);

  await signIn(page, email, password);
  const managerName = await createEmployee(page, suffix);
  const clientRequests: string[] = [];
  page.on('request', (request) => { if (/\/api\/v1\/professional-/.test(request.url())) clientRequests.push(request.url()); });

  await openProjects(page);
  await expect(page.getByLabel('Project type')).toHaveCount(0);
  await newProject(page).click();
  await expect(question(page)).toHaveCount(0);
  await fillInternalProject(page, `Internal ${suffix}`, managerName);

  // The opened project offers the plan, and nothing that prices or invoices work.
  await expect(page.getByLabel('Phase title')).toBeVisible();
  await expect(page.getByText('Contracts, rates, and billing')).toHaveCount(0);
  await expect(page.getByText('Billing model')).toHaveCount(0);
  await expect(page.getByText('Approved-time billing runs')).toHaveCount(0);

  await page.getByRole('button', { name: 'Back to projects' }).click();
  await expect(projectRow(page, `Internal ${suffix}`)).toBeVisible();
  expect(clientRequests).toEqual([]);
  // The server refuses the other type as well; the screen is not the only guard.
  expect(await page.evaluate(async () => (await fetch('/api/v1/professional-projects')).status)).toBe(403);
});

/** A company of this test's own, through the public registration API and the captured verification message. */
async function registerCompany(page: Page, { email, password, companyName }: { email: string; password: string; companyName: string }) {
  const capturePath = process.env.E2E_REGISTRATION_CAPTURE_PATH;
  if (!capturePath) throw new Error('E2E_REGISTRATION_CAPTURE_PATH was not initialized by Playwright configuration');
  await mkdir(dirname(capturePath), { recursive: true });
  await page.goto('/');
  await post(page, '/auth/register', {
    email, password, displayName: 'E2E Projects Owner', organizationName: companyName, companyName,
    phone: '+9671000000', countryCode: 'YE', primaryBusinessActivityCode: 'PROFESSIONAL_SERVICES',
    timezone: 'Asia/Aden', baseCurrencyCode: 'YER', locale: 'en', chartTemplateCode: 'PROFESSIONAL_SERVICES',
  }, { anonymous: true });
  let token: string | null = null;
  await expect.poll(async () => {
    const lines = (await readFile(capturePath, 'utf8').catch(() => '')).split('\n').filter(Boolean);
    const message = lines.map((line) => JSON.parse(line) as { to: string; verificationUrl: string }).find((item) => item.to === email);
    token = message ? new URLSearchParams(message.verificationUrl.split('?')[1]).get('token') : null;
    return Boolean(token);
  }, { message: `verification email for ${email}`, timeout: 20_000 }).toBe(true);
  await post(page, '/auth/register/verify', { token }, { anonymous: true });
}

/** Swaps the new company's entitlements for the general module and the module it depends on.
 * The gate's start plan has no projects module, and only a platform operator may change a subscription.
 * `npm run e2e` has already refused any database that is not local and disposable. */
async function keepOnlyGeneralProjects(companyName: string) {
  const url = new URL(process.env.DATABASE_URL!);
  const connection = await createConnection({
    host: url.hostname, port: Number(url.port || 3306), database: url.pathname.slice(1),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  });
  try {
    await connection.beginTransaction();
    const subscriptions = await connection.query<Array<{ id: bigint; companyId: bigint }>>(
      'SELECT s.id, s.company_id AS companyId FROM platform_subscriptions s JOIN companies c ON c.id = s.company_id WHERE c.name = ?', [companyName]);
    expect(subscriptions).toHaveLength(1);
    const { id, companyId } = subscriptions[0]!;
    await connection.query('DELETE FROM platform_subscription_entitlements WHERE subscription_id = ? AND company_id = ?', [id, companyId]);
    const inserted = await connection.query<{ affectedRows: number }>(
      `INSERT INTO platform_subscription_entitlements (company_id, subscription_id, module_id, source, effective_from, reason)
       SELECT s.company_id, s.id, m.id, 'PLAN', s.starts_at, 'E2E fixture: general projects only'
       FROM platform_subscriptions s JOIN platform_modules m ON m.code IN ('GENERAL_PROJECTS', 'HUMAN_RESOURCES')
       WHERE s.id = ? AND s.company_id = ?`, [id, companyId]);
    expect(inserted.affectedRows).toBe(2);
    await connection.commit();
  } finally {
    await connection.end();
  }
}
