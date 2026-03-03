import path from 'path';
import fs from 'fs-extra';
import AccountManager from '../accounts/AccountManager';

jest.setTimeout(30000);

describe('Multi-Account Isolation', () => {
  const manager = AccountManager.getInstance();
  const fixturePath = path.resolve(__dirname, 'fixtures', 'accountConfig.test.json');

  beforeAll(async () => {
    process.env.JEST_WORKER = 'true';
    process.env.TS_WORKER = 'true';
    process.env.DRY_RUN = 'true';
    expect(await fs.pathExists(fixturePath)).toBe(true);
    await manager.startAll(fixturePath);

    // wait for workers to report started
    await new Promise((res) => setTimeout(res, 1500));
  });

  afterAll(async () => {
    await manager.stopAll();
  });

  it('simulating trade in Account A does not change Account B', async () => {
    const accA = 'Test-Acc-A';
    const accB = 'Test-Acc-B';

    const beforeA = manager.getState(accA);
    const beforeB = manager.getState(accB);

    expect(beforeA).toBeTruthy();
    expect(beforeB).toBeTruthy();

    const delta = 5;
    await manager.simulateTrade(accA, delta);

    // wait for tradeUpdate message to propagate
    await new Promise((res) => setTimeout(res, 500));

    const afterA = manager.getState(accA);
    const afterB = manager.getState(accB);

    expect(afterA).toBeTruthy();
    expect(afterB).toBeTruthy();

    expect(afterA!.uSample).toBe((beforeA!.uSample) + delta);
    expect(afterB!.uSample).toBe(beforeB!.uSample); // unchanged
  });
});
