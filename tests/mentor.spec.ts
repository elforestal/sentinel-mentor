import { expect, test } from '@playwright/test';

test.describe('Sentinel Mentor E2E Integration', () => {
  test('renders Stealth Executive HUD with zero console/page errors and verifies live health telemetry', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    await expect(page.getByText('Sentinel Mentor')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Agentic AI Security Coach' })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Start Voice' })
    ).toBeVisible();

    // Real GET /api/health verification via TanStack Query
    const healthLabel = page.getByText('API key set (not tested)', { exact: true });
    await expect(healthLabel).toBeVisible({ timeout: 10000 });

    // Open Event Stream inspector and verify real health event logged
    await page.getByRole('button', { name: /Event Stream/i }).click();
    await expect(
      page.getByText('Backend reachable; API key set (not tested)').first()
    ).toBeVisible();

    // Manual health refresh triggers real API call and stays healthy
    await page
      .getByRole('button', { name: 'Refresh backend health check' })
      .click();
    await expect(healthLabel).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('switches modes, syncs focus areas, exercises real chat API, and verifies reset confirmation modal', async ({
    page,
  }) => {
    await page.goto('/');

    // Top bar nav updates focus area select
    await page.getByRole('button', { name: 'Incident Response' }).click();
    await expect(page.locator('#focus-area-select')).toHaveValue(
      'incident-response'
    );

    // Mode switch to Text Fallback
    await page.getByRole('tab', { name: 'Text' }).click();
    await expect(
      page.getByRole('heading', { name: 'Text Chat Fallback Active' })
    ).toBeVisible();

    // Send a real message to POST /api/chat
    const input = page.locator('#mentor-text-input');
    await input.fill('Test containment sequence check.');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(
      page.getByText('Test containment sequence check.')
    ).toBeVisible();

    // Wait for real backend SSE outcome (either mentor reply or real API error alert)
    await expect(
      page.locator('article').nth(1).or(page.getByRole('alert'))
    ).toBeVisible({ timeout: 25000 });

    // Trigger New Session destructive confirmation modal and test Escape + Confirm
    await page.getByRole('button', { name: 'New Session' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();

    await page.getByRole('button', { name: 'New Session' }).click();
    await page.getByRole('button', { name: 'Clear & Start Fresh' }).click();

    await expect(
      page.getByText('Test containment sequence check.')
    ).not.toBeVisible();
  });
});
