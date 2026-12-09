import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { computeLedgerAccounting, roundCurrency, roundWeightKg } from '../src/utils/ledgerAccounting.ts';
import { normalizeKiranaState, validateBackupData, createEmptyStoreState } from '../src/data/defaultData.ts';
import {
  saveAttachmentNonOverwriting,
  saveRestoredAttachmentsBatch,
  getAllAttachments,
  clearAllAttachmentsStorage,
} from '../src/utils/attachmentStorage.ts';
import {
  assertStrictCloudReady,
  readLocalServerConfig,
  readServerConfig,
} from '../server/config.ts';
import { LocalFilesystemStorageProvider } from '../server/storage/localProvider.ts';
import { GcsStorageProvider } from '../server/storage/gcsProvider.ts';
import { PostgresDatabaseProvider } from '../server/db/postgresProvider.ts';
import { ConfiguredSmsProvider, type SmsProvider } from '../server/sms/provider.ts';
import {
  getPakistanDateParts,
  getPakistanDateRangeBounds,
  isTimestampInRange,
} from '../src/utils/pakistanTime.ts';
import {
  computeProductBillFrequency,
  computeRecordsSummary,
  sortPosProducts,
} from '../src/utils/recordsMetrics.ts';
import {
  buildRateListLayoutPlan,
  createRateListPdfBlob,
  SINGLE_PAGE_LEGIBLE_CAPACITY,
} from '../src/utils/rateListPdf.ts';
import {
  allocateFifoCostForLine,
  applyProductSaveToLots,
  computeProfitSummaryFromBills,
  ensureProfitPeriods,
  filterBillsByProfitTimeFilter,
  filterBillsForProfitPeriod,
  startNewProfitPeriod,
} from '../src/utils/profitAndLots.ts';
import { resolveProtectedTabAccess } from '../src/utils/security.ts';
import type { Bill, Customer, Product, StockLot } from '../src/types.ts';

// Tiny valid 1x1 JPEG base64 sample for fast attachment sync/binary/object-storage tests
const SAMPLE_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const SAMPLE_JPEG_DATA_URL = `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}`;

async function runTests(): Promise<void> {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khatapos-test-'));
  process.env.NODE_ENV = 'production';
  process.env.KHATAPOS_DATA_DIR = tempDataDir;
  process.env.KHATAPOS_NO_LISTEN = '1';
  delete process.env.APP_URL;

  const { createConfiguredServerApp } = await import('../server.ts');

  const localCtx = await createConfiguredServerApp();
  const server = localCtx.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      passed += 1;
      console.log(`PASS: ${name}`);
    } catch (err) {
      console.error(`FAIL: ${name}`);
      throw err;
    }
  };

  try {
    // 1. Local Configuration Safety
    await test('Local config resolves default .data directory safely without requiring external credentials', async () => {
      const emptyCfg = readLocalServerConfig({});
      assert.equal(emptyCfg.dataDir, path.resolve(process.cwd(), '.data'));
      assert.equal(emptyCfg.publicAppUrl, '');

      const customCfg = readLocalServerConfig({
        KHATAPOS_DATA_DIR: tempDataDir,
        APP_URL: 'https://shop.example.com/',
      });
      assert.equal(customCfg.dataDir, path.resolve(tempDataDir));
      assert.equal(customCfg.publicAppUrl, 'https://shop.example.com');

      const placeholderCfg = readLocalServerConfig({
        APP_URL: 'MY_APP_URL',
      });
      assert.equal(placeholderCfg.publicAppUrl, '');

      const cfgRes = await fetch(`${baseUrl}/api/config`);
      assert.equal(cfgRes.status, 200);
      const cfg = await cfgRes.json();
      assert.equal(cfg.mode, 'local');
    });

    // 2. Accounting & Precision
    await test('Ledger accounting handles bills, partial payments, advances, and loose weight precision', () => {
      assert.equal(roundWeightKg(0.1 + 0.2), 0.3);
      assert.equal(roundCurrency(149.6), 150);

      const ledger = [
        { id: 'e3', type: 'payment' as const, date: '2026-01-03T10:00:00Z', amount: 1500 },
        { id: 'e2', type: 'payment' as const, date: '2026-01-02T10:00:00Z', amount: 400 },
        { id: 'e1', type: 'bill' as const, date: '2026-01-01T10:00:00Z', amount: 1200 },
      ];
      const acc = computeLedgerAccounting(ledger);
      assert.equal(acc.totalSupplied, 1200);
      assert.equal(acc.totalPayments, 1900);
      assert.equal(acc.netBalance, -700);
      assert.equal(acc.status, 'CREDIT');

      const dueAcc = computeLedgerAccounting([
        { id: 'b1', type: 'bill', date: '2026-01-01T10:00:00Z', amount: 1000 },
        { id: 'p1', type: 'payment', date: '2026-01-01T10:01:00Z', amount: 300 },
      ]);
      assert.equal(dueAcc.netBalance, 700);
      assert.equal(dueAcc.status, 'DEBIT');

      const settledAcc = computeLedgerAccounting([
        { id: 'b1', type: 'bill', date: '2026-01-01T10:00:00Z', amount: 500 },
        { id: 'p1', type: 'payment', date: '2026-01-01T10:01:00Z', amount: 500 },
      ]);
      assert.equal(settledAcc.netBalance, 0);
      assert.equal(settledAcc.status, 'ZERO');
    });

    await test('normalizeKiranaState & validateBackupData keep data consistent and reject malformed backup', () => {
      const bad = validateBackupData({ products: 'invalid' });
      assert.equal(bad.ok, false);

      const empty = createEmptyStoreState();
      const valid = validateBackupData({
        ...empty,
        products: [
          {
            id: 'p1',
            name: 'Atta',
            type: 'loose',
            price: 140,
            costPrice: 120,
            stock: 50,
            lowLimit: 5,
          },
        ],
        customers: [],
        bills: [],
      });
      assert.equal(valid.ok, true);

      const norm = normalizeKiranaState(empty);
      assert.equal(norm.products.length, 0);
      assert.deepEqual(norm.deletedProductIds, []);
    });

    await test('Local attachment storage enforces non-overwriting transaction uniqueness', async () => {
      await clearAllAttachmentsStorage();
      const attA = {
        id: 'att_local_1',
        customerId: 'c_1',
        transactionId: 'tx_1',
        type: 'MANUAL_UDHAR_BILL' as const,
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_JPEG_DATA_URL,
        width: 1,
        height: 1,
        createdAt: new Date().toISOString(),
        syncStatus: 'pending' as const,
      };
      const first = await saveAttachmentNonOverwriting(attA);
      assert.equal(first.saved, true);

      const duplicate = await saveAttachmentNonOverwriting({
        ...attA,
        id: 'att_local_2',
      });
      assert.equal(duplicate.saved, false);
      assert.equal(duplicate.attachment.id, 'att_local_1');

      const restored = await saveRestoredAttachmentsBatch([attA]);
      assert.equal(Object.keys(restored).length, 1);
      assert.equal((await getAllAttachments()).length, 1);
      await clearAllAttachmentsStorage();
    });

    // 3. Storage Provider (Local FS)
    await test('LocalFilesystemStorageProvider persists, retrieves, isolates paths, and deletes objects', async () => {
      const fsTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'khatapos-fs-'));
      try {
        const provider = new LocalFilesystemStorageProvider(fsTemp);
        const val = await provider.validate();
        assert.equal(val.state, 'ACTIVE');

        const buf = Buffer.from(SAMPLE_JPEG_BASE64, 'base64');
        const meta = await provider.putObject({
          storeId: 'st_fs_1',
          customerId: 'cust_a',
          attachmentId: 'att_1',
          transactionId: 'tx_1',
          mimeType: 'image/jpeg',
          buffer: buf,
        });
        assert.equal(meta.storageBackend, 'local_fs');
        assert.equal(meta.sizeBytes, buf.length);

        const loaded = await provider.getObject({
          storeId: 'st_fs_1',
          customerId: 'cust_a',
          attachmentId: 'att_1',
          objectKey: meta.objectKey,
          mimeType: 'image/jpeg',
        });
        assert.ok(loaded);
        assert.equal(loaded.buffer.toString('base64'), SAMPLE_JPEG_BASE64);

        const deleted = await provider.deleteObject({
          storeId: 'st_fs_1',
          customerId: 'cust_a',
          attachmentId: 'att_1',
          objectKey: meta.objectKey,
        });
        assert.equal(deleted, true);
        assert.equal(
          await provider.getObject({
            storeId: 'st_fs_1',
            customerId: 'cust_a',
            attachmentId: 'att_1',
            objectKey: meta.objectKey,
          }),
          null
        );
      } finally {
        fs.rmSync(fsTemp, { recursive: true, force: true });
      }
    });

    // 4. Local Mode HTTP API: Store Sync, Idempotency & Non-Destructive Guard
    let storeId = '';
    let device1Secret = '';

    await test('Initial cloud sync creates store, returns credentials, and issues permanent share tokens', async () => {
      const res = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': 'sync_key_init_1',
        },
        body: JSON.stringify({
          shopName: 'Madina Kirana Store',
          sharingPreference: 'whatsapp',
          products: [
            {
              id: 'prod_1',
              name: 'Basmati Rice',
              type: 'loose',
              price: 320,
              costPrice: 280,
              stock: 40,
              lowLimit: 5,
            },
            {
              id: 'prod_del',
              name: 'Temp Biscuit',
              type: 'packed',
              price: 50,
              costPrice: 40,
              stock: 20,
              lowLimit: 5,
            },
          ],
          bills: [
            {
              id: 'B-1001',
              date: '2026-02-01T10:00:00Z',
              paymentMode: 'Udhar',
              customerName: 'Bilal',
              customerId: 'cust_1',
              total: 640,
              paidAmount: 200,
              totalProfit: 80,
              items: [
                {
                  productId: 'prod_1',
                  name: 'Basmati Rice',
                  type: 'loose',
                  qty: 2,
                  qtyLabel: '2 kg',
                  rate: 320,
                  costPrice: 280,
                  total: 640,
                  profit: 80,
                },
              ],
            },
          ],
          customers: [
            {
              id: 'cust_1',
              name: 'Bilal',
              phone: '03001112233',
              portalCode: 'BIL-1001',
              balance: 440,
              ledger: [
                {
                  id: 'tx_bill_1',
                  type: 'bill',
                  date: '2026-02-01T10:00:00Z',
                  amount: 640,
                  billId: 'B-1001',
                  entrySource: 'pos_bill',
                  attachmentId: 'att_bill_1',
                  attachmentType: 'AUTO_RECEIPT',
                },
                {
                  id: 'tx_pay_1',
                  type: 'payment',
                  date: '2026-02-01T10:00:01Z',
                  amount: 200,
                  billId: 'B-1001',
                  entrySource: 'payment',
                },
                {
                  id: 'tx_manual_1',
                  type: 'bill',
                  date: '2026-02-02T11:00:00Z',
                  amount: 300,
                  entrySource: 'manual_udhar',
                  note: 'Handwritten Parchee',
                  attachmentId: 'att_manual_1',
                  attachmentType: 'MANUAL_UDHAR_BILL',
                },
              ],
            },
            {
              id: 'cust_2',
              name: 'Zain',
              phone: '',
              portalCode: 'ZAI-2002',
              balance: 500,
              ledger: [
                {
                  id: 'tx_c2_1',
                  type: 'bill',
                  date: '2026-02-02T12:00:00Z',
                  amount: 500,
                  attachmentId: 'att_c2_1',
                  attachmentType: 'MANUAL_UDHAR_BILL',
                },
              ],
            },
          ],
        }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(data.storeId);
      assert.ok(data.syncSecret);
      assert.equal(data.portalExternallyReachable, false);
      storeId = data.storeId;
      device1Secret = data.syncSecret;
    });

    await test('Sync idempotency deduplicates replay and empty sync never overwrites server records', async () => {
      const replayRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
          'X-Idempotency-Key': 'sync_key_init_1',
        },
        body: JSON.stringify({ products: [], customers: [], bills: [] }),
      });
      assert.equal(replayRes.status, 200);
      const replayJson = await replayRes.json();
      assert.equal(replayJson.deduplicated, true);

      const emptySyncRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
          'X-Idempotency-Key': 'sync_key_empty_non_destructive',
        },
        body: JSON.stringify({ products: [], customers: [], bills: [] }),
      });
      assert.equal(emptySyncRes.status, 200);

      const restoreRes = await fetch(`${baseUrl}/api/store/restore`, {
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(restoreRes.status, 200);
      const restoreData = await restoreRes.json();
      assert.equal(restoreData.restore.products.length, 2);
      assert.equal(restoreData.restore.customers.length, 2);
      assert.equal(restoreData.restore.bills.length, 1);
    });

    await test('Product deletion tombstone prevents deleted product resurrection on stale sync', async () => {
      const delRes = await fetch(`${baseUrl}/api/products/prod_del/delete`, {
        method: 'POST',
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(delRes.status, 200);

      const staleSync = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
          'X-Idempotency-Key': 'sync_key_stale_device',
        },
        body: JSON.stringify({
          products: [
            {
              id: 'prod_1',
              name: 'Basmati Rice',
              type: 'loose',
              price: 320,
              costPrice: 280,
              stock: 40,
              lowLimit: 5,
            },
            {
              id: 'prod_del',
              name: 'Temp Biscuit',
              type: 'packed',
              price: 50,
              costPrice: 40,
              stock: 20,
              lowLimit: 5,
            },
          ],
          customers: [],
          bills: [],
        }),
      });
      assert.equal(staleSync.status, 200);

      const restoreRes = await fetch(`${baseUrl}/api/store/restore`, {
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      const { restore } = await restoreRes.json();
      assert.equal(restore.products.some((p: { id: string }) => p.id === 'prod_del'), false);
      assert.ok(restore.deletedProductIds.includes('prod_del'));
    });

    // 6. Attachments Upload (JSON & Binary) + Idempotency + Object Storage Hydration
    await test('Attachments sync via JSON & binary upload, hydrate from object storage, and respect isolation', async () => {
      const jsonSyncRes = await fetch(`${baseUrl}/api/attachments/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
        },
        body: JSON.stringify({
          attachments: [
            {
              id: 'att_bill_1',
              customerId: 'cust_1',
              transactionId: 'tx_bill_1',
              billId: 'B-1001',
              type: 'AUTO_RECEIPT',
              mimeType: 'image/jpeg',
              dataUrl: SAMPLE_JPEG_DATA_URL,
              width: 1,
              height: 1,
              createdAt: '2026-02-01T10:00:00Z',
            },
            {
              id: 'att_c2_1',
              customerId: 'cust_2',
              transactionId: 'tx_c2_1',
              type: 'MANUAL_UDHAR_BILL',
              mimeType: 'image/jpeg',
              dataUrl: SAMPLE_JPEG_DATA_URL,
              width: 1,
              height: 1,
              createdAt: '2026-02-02T12:00:00Z',
            },
          ],
        }),
      });
      assert.equal(jsonSyncRes.status, 200);
      const syncJson = await jsonSyncRes.json();
      assert.deepEqual(syncJson.syncedIds.sort(), ['att_bill_1', 'att_c2_1']);

      const binRes = await fetch(`${baseUrl}/api/attachments/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/jpeg',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
          'X-Attachment-Id': 'att_manual_1',
          'X-Customer-Id': 'cust_1',
          'X-Transaction-Id': 'tx_manual_1',
          'X-Attachment-Type': 'MANUAL_UDHAR_BILL',
        },
        body: Buffer.from(SAMPLE_JPEG_BASE64, 'base64'),
      });
      assert.equal(binRes.status, 200);
      const binJson = await binRes.json();
      assert.deepEqual(binJson.syncedIds, ['att_manual_1']);

      // Verify private download hydrates object-stored binary attachment back into dataUrl
      const dlRes = await fetch(`${baseUrl}/api/attachments/att_manual_1`, {
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(dlRes.status, 200);
      const dlJson = await dlRes.json();
      assert.equal(dlJson.attachment.dataUrl, SAMPLE_JPEG_DATA_URL);
      assert.equal(dlJson.attachment.storageBackend, 'local_fs');
    });

    // 7. Permanent Customer Ledger Links, Portal Live Updates, Attachments & Cross-Store Isolation
    await test('Customer share link is permanent, isolates single customer & attachments, and revokes cleanly', async () => {
      const linkRes = await fetch(`${baseUrl}/api/customers/cust_1/share-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': storeId,
          Authorization: `Bearer ${device1Secret}`,
        },
        body: JSON.stringify({ regenerate: false }),
      });
      assert.equal(linkRes.status, 200);
      const linkData = await linkRes.json();
      assert.equal(linkData.permanent, true);
      assert.equal(linkData.expiresAt, null);
      const cust1Token = linkData.token;

      const portalJsonRes = await fetch(
        `${baseUrl}/api/shared-ledger?token=${encodeURIComponent(cust1Token)}`
      );
      assert.equal(portalJsonRes.status, 200);
      const portalJson = await portalJsonRes.json();
      assert.equal(portalJson.customerName, 'Bilal');
      assert.equal(portalJson.accounting.netBalance, 740);
      assert.ok(portalJson.availableAttachmentIds.includes('att_bill_1'));
      assert.ok(portalJson.availableAttachmentIds.includes('att_manual_1'));
      assert.equal(portalJson.availableAttachmentIds.includes('att_c2_1'), false);

      const crossCustAtt = await fetch(
        `${baseUrl}/api/shared-ledger/attachment?token=${encodeURIComponent(cust1Token)}&attachmentId=att_c2_1`
      );
      assert.equal(crossCustAtt.status, 404);

      const rawAtt = await fetch(
        `${baseUrl}/api/shared-ledger/attachment?token=${encodeURIComponent(cust1Token)}&attachmentId=att_manual_1&raw=1`
      );
      assert.equal(rawAtt.status, 200);
      assert.equal(rawAtt.headers.get('content-type'), 'image/jpeg');
      const rawBuf = Buffer.from(await rawAtt.arrayBuffer());
      assert.equal(rawBuf.toString('base64'), SAMPLE_JPEG_BASE64);

      const htmlRes = await fetch(`${baseUrl}/shared-ledger?token=${encodeURIComponent(cust1Token)}`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes('Auto-updating'));
      assert.ok(html.includes('Ration Taken (Manual Udhar)'));
      assert.ok(html.includes('/api/shared-ledger?token='));
      assert.ok(html.includes('fetchLatest(false)') && html.includes('12000'));

      // Store B isolation check
      const storeBRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'sync_store_b' },
        body: JSON.stringify({ shopName: 'Other Store', products: [], customers: [], bills: [] }),
      });
      const storeB = await storeBRes.json();
      const crossStoreAtt = await fetch(`${baseUrl}/api/attachments/att_bill_1`, {
        headers: { 'X-Store-Id': storeB.storeId, Authorization: `Bearer ${storeB.syncSecret}` },
      });
      assert.equal(crossStoreAtt.status, 404);

      // Owner revokes customer 1 link -> portal immediately 404s
      const revokeLink = await fetch(`${baseUrl}/api/customers/cust_1/share-link/revoke`, {
        method: 'POST',
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(revokeLink.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/api/shared-ledger?token=${encodeURIComponent(cust1Token)}`)).status,
        404
      );
      assert.equal(
        (await fetch(`${baseUrl}/shared-ledger?token=${encodeURIComponent(cust1Token)}`)).status,
        404
      );
    });

    // 8. Health, Backups & JSON Export
    await test('SQLite snapshot backup, portable JSON export, and /api/health work cleanly', async () => {
      const exportRes = await fetch(`${baseUrl}/api/backup/export`, {
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(exportRes.status, 200);
      const exportJson = await exportRes.json();
      assert.equal(exportJson.restore.storeId, storeId);
      assert.equal(exportJson.restore.attachments.length, 3);

      const snapRes = await fetch(`${baseUrl}/api/backup/snapshot`, {
        method: 'POST',
        headers: { 'X-Store-Id': storeId, Authorization: `Bearer ${device1Secret}` },
      });
      assert.equal(snapRes.status, 200);
      const snapJson = await snapRes.json();
      assert.ok(snapJson.snapshot.sizeBytes > 0);
      assert.ok(snapJson.snapshots.length >= 1);

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.db, 'connected');
      assert.equal(health.mode, 'local');
      assert.equal(health.dbKind, 'sqlite');
      assert.equal(health.storageBackend, 'local_fs');
      assert.ok(health.snapshotCount >= 1);
    });

    // 12. Records Dashboard, Timezone Boundaries, Rate List PDF, POS Sorting, Security Access, FIFO Lots & Profit Periods
    await test('Records Dashboard computes Asia/Karachi date filters, midnight boundaries, payment dates, no double-counting, and invariant Udhar', async () => {
      // Anchor "now" to 2026-06-15T12:00:00Z = 2026-06-15 17:00:00 PKT
      const nowMs = Date.parse('2026-06-15T12:00:00Z');
      assert.equal(getPakistanDateParts(nowMs).dateKey, '2026-06-15');

      // Boundary check: 2026-06-14T18:59:59Z is 2026-06-14 23:59:59 PKT (Yesterday!)
      // Boundary check: 2026-06-14T19:00:00Z is 2026-06-15 00:00:00 PKT (Today!)
      const todayBounds = getPakistanDateRangeBounds('today', nowMs);
      assert.equal(isTimestampInRange('2026-06-14T18:59:59Z', todayBounds), false);
      assert.equal(isTimestampInRange('2026-06-14T19:00:00Z', todayBounds), true);

      const yesterdayBounds = getPakistanDateRangeBounds('yesterday', nowMs);
      assert.equal(isTimestampInRange('2026-06-14T18:59:59Z', yesterdayBounds), true);
      assert.equal(isTimestampInRange('2026-06-14T19:00:00Z', yesterdayBounds), false);

      const monthlyBounds = getPakistanDateRangeBounds('monthly', nowMs);
      // Rolling 30 days: today (Jun 15) + 29 prior days => starts 2026-05-17 00:00:00 PKT
      assert.equal(
        getPakistanDateParts(monthlyBounds.startMs!).dateKey,
        '2026-05-17'
      );

      const bills: Bill[] = [
        // 1. Old bill 40 days ago (May 1), partial cash Rs. 300 at checkout, remaining Rs. 700 Udhar
        {
          id: 'B-2001',
          date: '2026-05-01T10:00:00Z',
          paymentMode: 'Udhar',
          customerName: 'Usman',
          customerId: 'c_u',
          total: 1000,
          paidAmount: 300,
          status: 'completed',
          items: [{ productId: 'p1', name: 'Rice', type: 'loose', qty: 2, qtyLabel: '2 kg', rate: 500, costPrice: 400, total: 1000, profit: 200 }],
        },
        // 2. Yesterday PKT walk-in Cash bill (2026-06-14 23:59:59 PKT)
        {
          id: 'B-2002',
          date: '2026-06-14T18:59:59Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in Customer',
          customerId: null,
          total: 500,
          paidAmount: 500,
          status: 'completed',
          items: [{ productId: 'p1', name: 'Rice', type: 'loose', qty: 1, qtyLabel: '1 kg', rate: 500, costPrice: 400, total: 500, profit: 100 }],
        },
        // 3. Today PKT Online customer bill with BOTH bill.paidAmount AND ledger payment row (must NOT double count!)
        {
          id: 'B-2003',
          date: '2026-06-14T19:00:00Z', // 00:00:00 PKT June 15
          paymentMode: 'Online',
          customerName: 'Usman',
          customerId: 'c_u',
          total: 800,
          paidAmount: 800,
          status: 'completed',
          items: [{ productId: 'p1', name: 'Rice', type: 'loose', qty: 1.6, qtyLabel: '1.6 kg', rate: 500, costPrice: 400, total: 800, profit: 160 }],
        },
        // 4. Today cancelled bill must be excluded
        {
          id: 'B-2004',
          date: '2026-06-15T06:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in Customer',
          customerId: null,
          total: 9999,
          paidAmount: 9999,
          status: 'cancelled',
          items: [],
        },
      ];

      const customers: Customer[] = [
        {
          id: 'c_u',
          name: 'Usman',
          phone: '03001110000',
          portalCode: 'USM-1',
          balance: 200, // 1000 + 800 bills - (300 checkout + 800 checkout + 500 today later Khata payment) = 200
          ledger: [
            { id: 'l_b1', type: 'bill', date: '2026-05-01T10:00:00Z', amount: 1000, billId: 'B-2001' },
            { id: 'l_p1', type: 'payment', date: '2026-05-01T10:00:00Z', amount: 300, billId: 'B-2001' },
            { id: 'l_b3', type: 'bill', date: '2026-06-14T19:00:00Z', amount: 800, billId: 'B-2003' },
            { id: 'l_p3', type: 'payment', date: '2026-06-14T19:00:00Z', amount: 800, billId: 'B-2003' },
            // Later Khata recovery collected TODAY for old May 1 bill:
            { id: 'l_later', type: 'payment', date: '2026-06-15T10:00:00Z', amount: 500, note: 'Paid today' },
          ],
        },
        {
          id: 'c_adv',
          name: 'Credit Adv',
          phone: '03002220000',
          portalCode: 'ADV-1',
          balance: -150, // Advance (CREDIT) should NOT increase market Udhar
          ledger: [{ id: 'l_adv', type: 'payment', date: '2026-06-10T10:00:00Z', amount: 150 }],
        },
      ];

      const todayStats = computeRecordsSummary(bills, customers, 'today', nowMs);
      assert.equal(todayStats.totalDigitalSales, 800);
      assert.equal(todayStats.cashOnlineCollected, 800 + 500); // B-2003 (counted ONCE) + today later payment
      assert.equal(todayStats.totalOutstandingUdhar, 200);

      const yestStats = computeRecordsSummary(bills, customers, 'yesterday', nowMs);
      assert.equal(yestStats.totalDigitalSales, 500);
      assert.equal(yestStats.cashOnlineCollected, 500);
      assert.equal(yestStats.totalOutstandingUdhar, 200);

      const weekStats = computeRecordsSummary(bills, customers, '7d', nowMs);
      assert.equal(weekStats.totalDigitalSales, 1300);
      // Yesterday B-2002 (500) + Today B-2003 (800) + Today later pay (500) + Jun 10 advance (150) = 1950
      assert.equal(weekStats.cashOnlineCollected, 1950);
      assert.equal(weekStats.totalOutstandingUdhar, 200);

      const monthStats = computeRecordsSummary(bills, customers, 'monthly', nowMs);
      // B-2001 (May 1) is >30d ago so excluded from 30d sales/checkout collection
      assert.equal(monthStats.totalDigitalSales, 1300);
      assert.equal(monthStats.cashOnlineCollected, 1950);
      assert.equal(monthStats.totalOutstandingUdhar, 200);

      const allStats = computeRecordsSummary(bills, customers, 'all', nowMs);
      assert.equal(allStats.totalDigitalSales, 2300);
      assert.equal(allStats.cashOnlineCollected, 300 + 500 + 800 + 500 + 150);
      assert.equal(allStats.totalOutstandingUdhar, 200);
    });

    await test('POS product sorting ranks Best Selling by distinct bill frequency, deduplicates within bill, handles A-Z and excludes cancelled/deleted items', async () => {
      const products: Product[] = [
        { id: 'p_zeta', name: 'Zeta Oil', type: 'packed', price: 500, costPrice: 450, stock: 10, lowLimit: 2 },
        { id: 'p_atta', name: 'Atta', type: 'loose', price: 140, costPrice: 120, stock: 50, lowLimit: 5 },
        { id: 'p_chini', name: 'Chini', type: 'loose', price: 160, costPrice: 140, stock: 30, lowLimit: 5 },
        { id: 'p_chai', name: 'Chai', type: 'packed', price: 250, costPrice: 220, stock: 10, lowLimit: 2 },
      ];

      const bills: Bill[] = [
        // Bill 1 mentions Atta 3 times + deleted product 'p_deleted'
        {
          id: 'B-1',
          date: '2026-06-01T10:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in',
          total: 500,
          items: [
            { productId: 'p_atta', name: 'Atta', qty: 1, qtyLabel: '1 kg', rate: 140, total: 140 },
            { productId: 'p_atta', name: 'Atta', qty: 2, qtyLabel: '2 kg', rate: 140, total: 280 },
            { productId: 'p_atta', name: 'Atta', qty: 0.5, qtyLabel: '500g', rate: 140, total: 70 },
            { productId: 'p_deleted', name: 'Removed Item', qty: 5, qtyLabel: '5 pc', rate: 10, total: 50 },
          ],
        },
        // Bill 2 & Bill 3 mention Chini -> Chini has frequency 2 vs Atta 1
        {
          id: 'B-2',
          date: '2026-06-02T10:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in',
          total: 160,
          items: [{ productId: 'p_chini', name: 'Chini', qty: 1, qtyLabel: '1 kg', rate: 160, total: 160 }],
        },
        {
          id: 'B-3',
          date: '2026-06-03T10:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in',
          total: 160,
          items: [{ productId: 'p_chini', name: 'Chini', qty: 1, qtyLabel: '1 kg', rate: 160, total: 160 }],
        },
        // Cancelled bill must NOT boost Zeta Oil
        {
          id: 'B-4',
          date: '2026-06-04T10:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in',
          total: 500,
          status: 'cancelled',
          items: [{ productId: 'p_zeta', name: 'Zeta Oil', qty: 1, qtyLabel: '1 pc', rate: 500, total: 500 }],
        },
      ];

      const freq = computeProductBillFrequency(products, bills);
      assert.equal(freq.get('p_chini'), 2);
      assert.equal(freq.get('p_atta'), 1); // 3 lines in 1 bill => frequency 1!
      assert.equal(freq.get('p_zeta'), 0);
      assert.equal(freq.has('p_deleted'), false);

      const best = sortPosProducts(products, bills, 'best_selling');
      assert.deepEqual(
        best.map((p) => p.id),
        ['p_chini', 'p_atta', 'p_chai', 'p_zeta'] // ties at 0 sorted alphabetically: Chai before Zeta Oil
      );

      const alpha = sortPosProducts(products, bills, 'alphabetical');
      assert.deepEqual(
        alpha.map((p) => p.id),
        ['p_atta', 'p_chai', 'p_chini', 'p_zeta']
      );
    });

    await test('Rate List PDF plans two side-by-side groups with customer prices only, handles multi-page overflow with zero omissions, and outputs valid PDF', async () => {
      const makeProds = (count: number): Product[] =>
        Array.from({ length: count }, (_, idx) => ({
          id: `rl_${idx + 1}`,
          name: `Item ${String(idx + 1).padStart(3, '0')}`,
          type: idx % 2 === 0 ? 'loose' : 'packed',
          price: 100 + idx,
          costPrice: 50 + idx, // MUST NOT leak into Rate List entries
          stock: 20,
          lowLimit: 5,
        }));

      const smallPlan = buildRateListLayoutPlan({
        products: makeProds(20),
        shopName: 'Al-Noor Kirana',
      });
      assert.equal(smallPlan.totalProducts, 20);
      assert.equal(smallPlan.exceedsSinglePage, false);
      assert.equal(smallPlan.pages.length, 1);
      assert.equal(smallPlan.pages[0].leftColumn.length, 10);
      assert.equal(smallPlan.pages[0].rightColumn.length, 10);

      // Verify zero exposure of cost/profit/stock fields
      const sampleEntry = smallPlan.pages[0].leftColumn[0] as unknown as Record<string, unknown>;
      assert.equal('costPrice' in sampleEntry, false);
      assert.equal('stock' in sampleEntry, false);
      assert.equal('profit' in sampleEntry, false);

      // Large catalog > single A4 capacity must gracefully paginate without omitting any product
      const largeCount = SINGLE_PAGE_LEGIBLE_CAPACITY + 25;
      const largePlan = buildRateListLayoutPlan({
        products: makeProds(largeCount),
        shopName: 'Mega Kirana',
      });
      assert.equal(largePlan.exceedsSinglePage, true);
      assert.equal(largePlan.pages.length, 2);
      const renderedIds = largePlan.pages.flatMap((pg) =>
        [...pg.leftColumn, ...pg.rightColumn].map((e) => e.id)
      );
      assert.equal(renderedIds.length, largeCount);
      assert.equal(new Set(renderedIds).size, largeCount);

      const { blob } = createRateListPdfBlob(smallPlan);
      assert.equal(blob.type, 'application/pdf');
      const header = Buffer.from(await blob.slice(0, 5).arrayBuffer()).toString('utf8');
      assert.equal(header, '%PDF-');
    });

    await test('Protected navigation access gates Stock & Settings until session verification, avoids repeat prompts, and re-locks on lock/reset', async () => {
      const configuredSec = { pinHash: 'pbkdf2$100000$00$00', biometricEnabled: false };

      // 1. Unconfigured security must not lock out user from configuring Settings
      const unconfiguredSettings = resolveProtectedTabAccess({
        targetTab: 'settings',
        security: {},
        sessionUnlocked: false,
      });
      assert.equal(unconfiguredSettings.allowed, true);
      assert.equal(unconfiguredSettings.requiresAuth, false);

      // 2. Public tabs remain accessible when configured and app is unlocked
      const publicPos = resolveProtectedTabAccess({
        targetTab: 'pos',
        security: configuredSec,
        sessionUnlocked: false,
      });
      assert.equal(publicPos.allowed, true);
      assert.equal(publicPos.requiresAuth, false);

      // 3. Stock & Settings require verification when locked session
      const blockedStock = resolveProtectedTabAccess({
        targetTab: 'stock',
        security: configuredSec,
        sessionUnlocked: false,
      });
      assert.equal(blockedStock.allowed, false);
      assert.equal(blockedStock.requiresAuth, true);

      const blockedSettings = resolveProtectedTabAccess({
        targetTab: 'settings',
        security: configuredSec,
        sessionUnlocked: false,
      });
      assert.equal(blockedSettings.allowed, false);
      assert.equal(blockedSettings.requiresAuth, true);

      // 4. Unlocked session avoids repeat prompts across protected tabs
      const unlockedStock = resolveProtectedTabAccess({
        targetTab: 'stock',
        security: configuredSec,
        sessionUnlocked: true,
      });
      assert.equal(unlockedStock.allowed, true);
      assert.equal(unlockedStock.requiresAuth, false);

      // 5. Re-locking app blocks even public & protected tabs until verified
      const relocked = resolveProtectedTabAccess({
        targetTab: 'stock',
        security: configuredSec,
        sessionUnlocked: false,
        appLocked: true,
      });
      assert.equal(relocked.requiresAuth, true);
      assert.equal(relocked.reason, 'app_locked');
    });

    await test('FIFO stock batches preserve old unsold batch cost across new shipments & profit periods, and historical bill profits stay immutable', async () => {
      const prodV1: Product = {
        id: 'p_sugar',
        name: 'Sugar',
        type: 'loose',
        price: 170,
        costPrice: 120,
        stock: 10,
        lowLimit: 2,
      };

      // Batch 1: 10 kg @ Rs. 120
      let lots: StockLot[] = applyProductSaveToLots({
        savedProduct: prodV1,
        previousProduct: null,
        existingLots: [],
        nowIso: '2026-06-01T08:00:00Z',
      });
      assert.equal(lots.length, 1);
      assert.equal(lots[0].costPrice, 120);

      // Receive Batch 2 shipment: +10 kg @ Rs. 150 (Batch 1 remains Rs. 120!)
      const prodV2: Product = { ...prodV1, stock: 20, costPrice: 150 };
      lots = applyProductSaveToLots({
        savedProduct: prodV2,
        previousProduct: prodV1,
        existingLots: lots,
        newShipment: { qty: 10, costPrice: 150, receivedAt: '2026-06-05T08:00:00Z', note: 'Batch 2' },
        nowIso: '2026-06-05T08:00:00Z',
      });
      assert.equal(lots.length, 2);
      assert.equal(lots[0].remainingQty, 10);
      assert.equal(lots[0].costPrice, 120);
      assert.equal(lots[1].remainingQty, 10);
      assert.equal(lots[1].costPrice, 150);

      // Sell 12 kg spanning Batch 1 (10kg @ 120 = 1200) + Batch 2 (2kg @ 150 = 300) => Cost = 1500, Weighted = 125/kg
      const alloc1 = allocateFifoCostForLine({
        workingLots: lots,
        product: prodV2,
        qty: 12,
        lineTotal: 12 * 170, // 2040
      });
      assert.equal(alloc1.totalCost, 1500);
      assert.equal(alloc1.weightedUnitCost, 125);
      assert.equal(alloc1.profit, 540);
      assert.equal(lots[0].remainingQty, 0);
      assert.equal(lots[1].remainingQty, 8);

      // Period 1 Bill 1 vs Period 2 Bill 2 + Profit Period lifecycle + Overlap prevention
      const period1Bill: Bill = {
        id: 'B-P1',
        date: '2026-06-06T10:00:00Z',
        paymentMode: 'Cash',
        customerName: 'Walk-in',
        total: 2040,
        status: 'completed',
        items: [
          {
            productId: 'p_sugar',
            name: 'Sugar',
            type: 'loose',
            qty: 12,
            qtyLabel: '12 kg',
            rate: 170,
            costPrice: alloc1.weightedUnitCost,
            total: 2040,
            profit: alloc1.profit,
            lotAllocations: alloc1.allocations,
          },
        ],
      };

      const initialPeriods = ensureProfitPeriods(
        undefined,
        [period1Bill],
        undefined,
        Date.parse('2026-06-06T12:00:00Z')
      );
      const started = startNewProfitPeriod({
        periods: initialPeriods.profitPeriods,
        activeProfitPeriodId: initialPeriods.activeProfitPeriodId,
        bills: [period1Bill],
        products: [prodV2],
        startDateStr: '2026-06-10',
        periodName: 'June Cycle 2',
        nowMs: Date.parse('2026-06-10T09:00:00Z'),
      });
      assert.equal(started.ok, true);
      if (!started.ok) return;

      assert.equal(started.profitPeriods.length, 2);
      assert.equal(started.profitPeriods[0].closedSummary?.profit, 540);

      // Overlapping/earlier start date must be rejected
      const overlapAttempt = startNewProfitPeriod({
        periods: started.profitPeriods,
        activeProfitPeriodId: started.activeProfitPeriodId,
        bills: [period1Bill],
        products: [prodV2],
        startDateStr: '2026-06-09',
        nowMs: Date.parse('2026-06-12T09:00:00Z'),
      });
      assert.equal(overlapAttempt.ok, false);

      // Even if product cost changes to Rs. 999 later, historical period profit stays 540!
      const prodV3: Product = { ...prodV2, costPrice: 999 };
      const period2Bill: Bill = {
        id: 'B-P2',
        date: '2026-06-11T10:00:00Z',
        paymentMode: 'Cash',
        customerName: 'Walk-in',
        total: 1000,
        status: 'completed',
        items: [
          {
            productId: 'p_sugar',
            name: 'Sugar',
            type: 'loose',
            qty: 5,
            qtyLabel: '5 kg',
            rate: 200,
            costPrice: 150,
            total: 1000,
            profit: 250,
          },
        ],
      };

      const allBills = [period1Bill, period2Bill];
      const activePeriodObj = started.profitPeriods.find(
        (p) => p.id === started.activeProfitPeriodId
      )!;
      const p1Summary = computeProfitSummaryFromBills(
        filterBillsForProfitPeriod(allBills, started.profitPeriods[0]),
        [prodV3]
      );
      const p2Summary = computeProfitSummaryFromBills(
        filterBillsForProfitPeriod(allBills, activePeriodObj),
        [prodV3]
      );
      const overallSummary = computeProfitSummaryFromBills(allBills, [prodV3]);
      assert.equal(p1Summary.profit, 540);
      assert.equal(p2Summary.profit, 250);
      assert.equal(overallSummary.profit, 790);

      // Rolling 30-day filter check in ProfitAnalysis helper
      const oldBill = { ...period1Bill, id: 'B-OLD', date: '2026-04-01T10:00:00Z' };
      const rollingFiltered = filterBillsByProfitTimeFilter(
        [oldBill, period1Bill, period2Bill],
        'monthly',
        Date.parse('2026-06-15T12:00:00Z')
      );
      assert.deepEqual(
        rollingFiltered.map((b) => b.id),
        ['B-P1', 'B-P2']
      );
    });

    await test('Migration, JSON backup validation, and SQLite/Cloud sync preserve posSortMode, stockLots, profitPeriods, and activeProfitPeriodId', async () => {
      const legacy = createEmptyStoreState();
      legacy.products = [
        { id: 'p_mig', name: 'Flour', type: 'loose', price: 150, costPrice: 120, stock: 25, lowLimit: 5 },
      ];
      legacy.bills = [
        {
          id: 'B-MIG-1',
          date: '2026-06-01T10:00:00Z',
          paymentMode: 'Cash',
          customerName: 'Walk-in Customer',
          total: 300,
          items: [
            { productId: 'p_mig', name: 'Flour', qtyLabel: '2 kg', rate: 150, total: 300 },
          ],
        },
      ];
      const validated = validateBackupData(legacy);
      assert.equal(validated.ok, true);
      const normalized = normalizeKiranaState(legacy);
      assert.equal(normalized.posSortMode, 'best_selling');
      assert.ok((normalized.stockLots || []).length === 1);
      assert.equal(normalized.stockLots![0].remainingQty, 25);
      assert.ok((normalized.profitPeriods || []).length >= 1);
      assert.ok(normalized.activeProfitPeriodId);
      assert.equal(normalized.bills[0].totalProfit, 60); // 300 - (120 * 2) = 60

      // Sync & restore against SQLite server
      const syncNew = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'sync_new_fields_1' },
        body: JSON.stringify({
          shopName: 'FIFO Cloud Store',
          posSortMode: 'alphabetical',
          products: normalized.products,
          stockLots: normalized.stockLots,
          profitPeriods: normalized.profitPeriods,
          activeProfitPeriodId: normalized.activeProfitPeriodId,
          customers: [],
          bills: normalized.bills,
        }),
      });
      assert.equal(syncNew.status, 200);
      const syncMeta = await syncNew.json();

      const restoreRes = await fetch(`${baseUrl}/api/store/restore`, {
        headers: {
          'X-Store-Id': syncMeta.storeId,
          Authorization: `Bearer ${syncMeta.syncSecret}`,
        },
      });
      assert.equal(restoreRes.status, 200);
      const { restore } = await restoreRes.json();
      assert.equal(restore.posSortMode, 'alphabetical');
      assert.equal(restore.stockLots.length, 1);
      assert.equal(restore.stockLots[0].costPrice, 120);
      assert.equal(restore.profitPeriods.length, normalized.profitPeriods!.length);
      assert.equal(restore.activeProfitPeriodId, normalized.activeProfitPeriodId);
      assert.equal(restore.bills.length, 1);
    });

    await test('Dual-mode server config, strict cloud assertions, SMS/Postgres/GCS readiness behave safely offline', async () => {
      // Auto defaults cleanly to local SQLite + LocalFS with no credentials
      const autoEmpty = readServerConfig({});
      assert.equal(autoEmpty.operatingMode, 'local');
      assert.equal(autoEmpty.effectiveDbKind, 'sqlite');
      assert.equal(autoEmpty.effectiveStorageKind, 'local_fs');
      assert.equal(autoEmpty.smsConfigured, false);
      assert.equal(autoEmpty.pgPoolMax, 10);
      assert.equal(autoEmpty.cloudBlockers.length, 3);
      assertStrictCloudReady(autoEmpty); // non-strict never throws

      // Placeholder strings are ignored safely
      const placeholderEnv = readServerConfig({
        DATABASE_URL: 'MY_DATABASE_URL',
        GCS_BUCKET: 'your-bucket-name',
        TWILIO_ACCOUNT_SID: 'MY_TWILIO_SID',
        SMS_WEBHOOK_URL: 'http://example.com/non-https-webhook', // non-loopback HTTP rejected
      });
      assert.equal(placeholderEnv.effectiveDbKind, 'sqlite');
      assert.equal(placeholderEnv.effectiveStorageKind, 'local_fs');
      assert.equal(placeholderEnv.smsConfigured, false);

      // Cloud credentials activate Cloud Mode automatically
      const cloudDetected = readServerConfig({
        DATABASE_URL: 'postgres://user:pass@db.example.com:5432/khatapos',
        PG_POOL_MAX: '20',
        GCS_BUCKET: 'khatapos-prod-bucket',
        SMS_WEBHOOK_URL: 'https://sms.example.com/otp',
        SMS_WEBHOOK_TOKEN: 'secret-token',
      });
      assert.equal(cloudDetected.operatingMode, 'cloud');
      assert.equal(cloudDetected.effectiveDbKind, 'postgresql');
      assert.equal(cloudDetected.pgPoolMax, 20);
      assert.equal(cloudDetected.effectiveStorageKind, 'gcs');
      assert.equal(cloudDetected.smsConfigured, true);
      assert.equal(cloudDetected.cloudBlockers.length, 0);

      // KHATAPOS_MODE=local overrides cloud credentials safely
      const forcedLocal = readServerConfig({
        KHATAPOS_MODE: 'local',
        DATABASE_URL: 'postgres://user:pass@db.example.com:5432/khatapos',
        GCS_BUCKET: 'khatapos-prod-bucket',
      });
      assert.equal(forcedLocal.operatingMode, 'local');
      assert.equal(forcedLocal.effectiveDbKind, 'sqlite');
      assert.equal(forcedLocal.effectiveStorageKind, 'local_fs');

      // KHATAPOS_STRICT_CLOUD=true throws loudly when required cloud infrastructure is missing
      assert.throws(() => {
        assertStrictCloudReady(
          readServerConfig({
            KHATAPOS_STRICT_CLOUD: 'true',
          })
        );
      }, /KHATAPOS_STRICT_CLOUD=true requires cloud backends/);

      // ConfiguredSmsProvider safely inactive offline, configured when webhook is present
      const inactiveSms = new ConfiguredSmsProvider(autoEmpty);
      assert.equal(inactiveSms.isConfigured(), false);
      assert.equal(inactiveSms.getReadiness().state, 'INACTIVE');

      const activeSms = new ConfiguredSmsProvider(cloudDetected);
      assert.equal(activeSms.isConfigured(), true);
      assert.equal(activeSms.getReadiness().state, 'CONFIGURED');
      assert.equal(activeSms.getReadiness().backend, 'webhook');

      // PostgresDatabaseProvider & GcsStorageProvider instantiate cleanly without live credentials
      const pgProv = new PostgresDatabaseProvider({
        connectionString: cloudDetected.databaseUrl,
        poolMax: cloudDetected.pgPoolMax,
        sslMode: 'require',
      });
      assert.equal(pgProv.kind, 'postgresql');
      await pgProv.close();

      const gcsProv = new GcsStorageProvider('khatapos-test-bucket', 'khatapos-attachments');
      assert.equal(gcsProv.kind, 'gcs');
      assert.equal(gcsProv.getReadiness().state, 'CONFIGURED');

      // Unconfigured SMS returns HTTP 503 cleanly on /api/auth/request-otp
      const uncfgOtpRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '03001234567', purpose: 'register' }),
      });
      assert.equal(uncfgOtpRes.status, 503);
    });

    await test('Multi-device OTP auth, recovery key, device revocation, and account deletion work end-to-end with SmsProvider', async () => {
      const authTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khatapos-auth-test-'));
      const sentOtps: Array<{ phone: string; otp: string; purpose: string }> = [];
      const mockSms: SmsProvider = {
        isConfigured: () => true,
        getReadiness: () => ({
          state: 'ACTIVE',
          backend: 'webhook',
          detail: 'In-memory test SMS dispatcher',
        }),
        async sendOtp(phoneE164, otp, purpose) {
          sentOtps.push({ phone: phoneE164, otp, purpose });
          return { delivery: 'webhook' };
        },
      };

      const authCtx = await createConfiguredServerApp({
        config: readServerConfig({
          NODE_ENV: 'production',
          KHATAPOS_MODE: 'local',
          KHATAPOS_DATA_DIR: authTempDir,
        }),
        smsProvider: mockSms,
      });
      const authServer = authCtx.app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => authServer.once('listening', () => resolve()));
      const { port: authPort } = authServer.address() as AddressInfo;
      const authUrl = `http://127.0.0.1:${authPort}`;

      try {
        // Seed initial store on Device 1
        const initSync = await fetch(`${authUrl}/api/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'auth_seed_1' },
          body: JSON.stringify({
            shopName: 'Madina Auth Shop',
            products: [
              { id: 'p_auth_1', name: 'Tea', type: 'packed', price: 250, costPrice: 200, stock: 10, lowLimit: 2 },
            ],
            customers: [],
            bills: [],
          }),
        });
        assert.equal(initSync.status, 200);
        const initData = await initSync.json();
        const authStoreId = initData.storeId as string;
        const dev1Secret = initData.syncSecret as string;

        // 1. Register & link phone via OTP on Device 1
        const reqReg = await fetch(`${authUrl}/api/auth/request-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: '03009876543', purpose: 'register' }),
        });
        assert.equal(reqReg.status, 200);
        const reqRegJson = await reqReg.json();
        assert.equal(sentOtps.length, 1);

        const verReg = await fetch(`${authUrl}/api/auth/verify-otp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            challengeId: reqRegJson.challengeId,
            phone: '03009876543',
            otp: sentOtps[0].otp,
            purpose: 'register',
            deviceName: 'Owner Phone 1',
            existingStoreId: authStoreId,
            existingSyncSecret: dev1Secret,
          }),
        });
        assert.equal(verReg.status, 200);
        const verRegJson = await verReg.json();
        assert.equal(verRegJson.storeId, authStoreId);
        assert.ok(verRegJson.recoveryKey);
        const recoveryKey1 = verRegJson.recoveryKey as string;
        const regDev1Secret = verRegJson.syncSecret as string;

        // 2. Recover account on Device 2 using Recovery Key alone
        const recoverRes = await fetch(`${authUrl}/api/auth/recover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: '+923009876543',
            recoveryKey: recoveryKey1,
            deviceName: 'Backup Tablet 2',
          }),
        });
        assert.equal(recoverRes.status, 200);
        const recoverJson = await recoverRes.json();
        assert.equal(recoverJson.storeId, authStoreId);
        const dev2Secret = recoverJson.syncSecret as string;
        const dev2Id = recoverJson.deviceId as string;

        // 3. Device 2 lists active devices & can restore store data
        const devicesRes = await fetch(`${authUrl}/api/auth/devices`, {
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${dev2Secret}` },
        });
        assert.equal(devicesRes.status, 200);
        const { devices } = await devicesRes.json();
        assert.equal(devices.length, 2);

        // 4. Device 1 revokes Device 2 -> Device 2 is immediately blocked (401)
        const revokeDev2 = await fetch(`${authUrl}/api/auth/devices/${encodeURIComponent(dev2Id)}/revoke`, {
          method: 'POST',
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${regDev1Secret}` },
        });
        assert.equal(revokeDev2.status, 200);
        const blockedRestore = await fetch(`${authUrl}/api/store/restore`, {
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${dev2Secret}` },
        });
        assert.equal(blockedRestore.status, 401);

        // 5. Rotate Recovery Key invalidates old key
        const rotateRes = await fetch(`${authUrl}/api/auth/recovery-key/rotate`, {
          method: 'POST',
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${regDev1Secret}` },
        });
        assert.equal(rotateRes.status, 200);
        const rotateJson = await rotateRes.json();
        assert.notEqual(rotateJson.recoveryKey, recoveryKey1);

        const oldKeyAttempt = await fetch(`${authUrl}/api/auth/recover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: '03009876543',
            recoveryKey: recoveryKey1,
            deviceName: 'Rogue',
          }),
        });
        assert.equal(oldKeyAttempt.status, 401);

        // 6. Delete account permanently removes store
        const delRes = await fetch(`${authUrl}/api/account`, {
          method: 'DELETE',
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${regDev1Secret}` },
        });
        assert.equal(delRes.status, 200);
        const afterDelRestore = await fetch(`${authUrl}/api/store/restore`, {
          headers: { 'X-Store-Id': authStoreId, Authorization: `Bearer ${regDev1Secret}` },
        });
        assert.equal(afterDelRestore.status, 401);
      } finally {
        await new Promise<void>((resolve) => authServer.close(() => resolve()));
        await authCtx.dbProvider.close();
        fs.rmSync(authTempDir, { recursive: true, force: true });
      }
    });

    console.log(`\nAll ${passed} KhataPOS automated tests passed!`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await localCtx.dbProvider.close();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
