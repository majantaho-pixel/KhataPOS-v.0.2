import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildCheckoutLedgerEntries,
  computeLedgerAccounting,
  deleteCustomerLedgerEntry,
  formatPaymentModeLabel,
  getCustomerLatestTransactionInfo,
  getLedgerEntryDisplayTitle,
  isSettledSaleLedgerEntry,
  roundCurrency,
  roundWeightKg,
  sortCustomersByLatestTransaction,
  updateCustomerLedgerEntry,
} from '../src/utils/ledgerAccounting.ts';
import {
  evaluateCalculatorExpression,
  evaluateCalculatorLivePreview,
  isIncompleteCalculatorExpression,
} from '../src/utils/calculatorParser.ts';
import {
  createReceiptPdfBlob,
  LEGACY_RECEIPT_ACCENT_COLOR,
  resolveReceiptBalanceContext,
  resolveReceiptPreviousKhataBalance,
  resolveReceiptTopAccentColor,
  resolveThemeReceiptAccentColor,
  savePdfArtifact,
} from '../src/utils/receiptGenerator.ts';
import {
  evaluateUpdateStatus,
  formatApkFileSize,
  isValidOtaManifest,
  parseReleaseVersionMetadata,
  pickApkReleaseAsset,
  planOtaDeltaDiff,
} from '../src/utils/appUpdater.ts';
import { normalizeKiranaState, validateBackupData, createEmptyStoreState } from '../src/data/defaultData.ts';
import {
  saveAttachmentNonOverwriting,
  saveRestoredAttachmentsBatch,
  upsertAutoReceiptAttachment,
  getAllAttachments,
  getAttachmentById,
  clearAllAttachmentsStorage,
  deleteAttachmentById,
} from '../src/utils/attachmentStorage.ts';
import {
  applyEditedInvoiceUpdate,
  buildBillSnapshotForLedgerEntry,
  buildEditableInvoiceLines,
  computeEditableLineTotal,
  createInvoiceLineId,
} from '../src/utils/invoiceEditor.ts';
import {
  assertStrictCloudReady,
  readLocalServerConfig,
  readServerConfig,
} from '../server/config.ts';
import { LocalFilesystemStorageProvider } from '../server/storage/localProvider.ts';
import { GcsStorageProvider } from '../server/storage/gcsProvider.ts';
import { renderSharedLedgerHtml } from '../server/portalHtml.ts';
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
  moveProductIdInOrder,
  normalizeCustomProductOrder,
  normalizePosSortMode,
  sortPosProducts,
} from '../src/utils/recordsMetrics.ts';
import {
  buildOrderedGridSlots,
  computeEdgeAutoScrollDelta,
  resolveLiveDropTargetId,
  resolveStableGridTargetIndex,
} from '../src/utils/dragSortHelpers.ts';
import {
  buildCustomerRateListEntries,
  buildRateListLayoutPlan,
  createRateListPdfBlob,
  MIN_RATE_LIST_FONT_PT,
  SINGLE_PAGE_LEGIBLE_CAPACITY,
  splitEnglishAndUrduName,
} from '../src/utils/rateListPdf.ts';
import {
  buildCompleteBackupEnvelope,
  classifyBackupFilename,
  formatBackupFileSize,
  formatBackupTimestampFilename,
  parseAndVerifyBackupPayload,
  resetAutoBackupLaunchGuardForTests,
  runOncePerLaunchAutoBackup,
  sortBackupFilesNewestFirst,
} from '../src/utils/backupStorage.ts';
import {
  allocateFifoCostForLine,
  applyProductSaveToLots,
  computeProfitSummaryFromBills,
  ensureProfitPeriods,
  filterBillsByProfitTimeFilter,
  filterBillsForProfitPeriod,
  startNewProfitPeriod,
} from '../src/utils/profitAndLots.ts';
import { isTxActionProofValid, resolveProtectedTabAccess } from '../src/utils/security.ts';
import {
  applyThemeToDocument,
  COLOR_THEME_PRESETS,
  COLOR_THEME_STORAGE_KEY,
  getColorThemePreset,
  normalizeAppColorTheme,
  normalizeAppTheme,
  readStoredColorThemePreference,
  readStoredThemePreference,
  resolveEffectiveTheme,
  saveStoredColorThemePreference,
  saveStoredThemePreference,
  subscribeToSystemThemeChange,
  syncNativeLauncherIcon,
  THEME_PREFERENCE_STORAGE_KEY,
} from '../src/utils/themeManager.ts';
import {
  CLICK_SOUND_STORAGE_KEY,
  findInteractiveFeedbackTarget,
  isClickSoundEnabledSync,
  readStoredClickSoundEnabled,
  resetClickFeedbackCacheForTests,
  saveStoredClickSoundEnabled,
} from '../src/utils/clickFeedback.ts';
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

    await test('Receipt previous Khata balance resolves chronologically prior ledger balance without altering math', () => {
      const customerWithHistory: Customer = {
        id: 'c_hist',
        name: 'Bilal',
        phone: '03001234567',
        portalCode: 'CUS-9001',
        balance: 1800,
        // Ledger is stored newest-first just like App.tsx checkout does
        ledger: [
          { id: 'l_b3', type: 'bill', date: '2026-12-10T12:00:00Z', amount: 500, billId: 'B-1003' },
          { id: 'p_b2', type: 'payment', date: '2026-12-10T11:00:00Z', amount: 200, billId: 'B-1002' },
          { id: 'l_b2', type: 'bill', date: '2026-12-10T11:00:00Z', amount: 1000, billId: 'B-1002' },
          { id: 'l_b1', type: 'bill', date: '2026-12-10T10:00:00Z', amount: 500, billId: 'B-1001' },
        ],
      };

      const bill1: Bill = { id: 'B-1001', date: '2026-12-10T10:00:00Z', customerId: 'c_hist', customerName: 'Bilal', total: 500, paymentMode: 'Udhar', paidAmount: 0, items: [] };
      const bill2: Bill = { id: 'B-1002', date: '2026-12-10T11:00:00Z', customerId: 'c_hist', customerName: 'Bilal', total: 1000, paymentMode: 'Udhar', paidAmount: 200, items: [] };
      const bill3: Bill = { id: 'B-1003', date: '2026-12-10T12:00:00Z', customerId: 'c_hist', customerName: 'Bilal', total: 500, paymentMode: 'Udhar', paidAmount: 0, items: [] };
      const missingBill: Bill = { id: 'B-9999', date: '2026-12-10T13:00:00Z', customerId: 'c_hist', customerName: 'Bilal', total: 300, paymentMode: 'Udhar', paidAmount: 0, items: [] };

      assert.equal(resolveReceiptPreviousKhataBalance(customerWithHistory, bill1), 0);
      assert.equal(resolveReceiptPreviousKhataBalance(customerWithHistory, bill2), 500);
      assert.equal(resolveReceiptPreviousKhataBalance(customerWithHistory, bill3), 1300);
      assert.equal(resolveReceiptPreviousKhataBalance(customerWithHistory, missingBill), null);
      assert.equal(resolveReceiptPreviousKhataBalance(null, bill2), null);
    });

    await test('Calculator handles incomplete expressions gracefully while supporting completion and exact evaluation', () => {
      for (const partial of ['250 +', '500 ×', '1000 ÷', '(500 +', '100 + 50 ×']) {
        assert.equal(isIncompleteCalculatorExpression(partial), true, `${partial} should be marked incomplete`);
        const evalPartial = evaluateCalculatorExpression(partial);
        assert.equal(evalPartial.ok, false);
      }

      assert.equal(isIncompleteCalculatorExpression('250 + 50'), false);
      const calcCases: [string, number][] = [
        ['250 + 50', 300],
        ['500 × 3', 1500],
        ['1000 ÷ 4', 250],
        ['(500 + 100) × 2', 1200],
        ['1000 − 15%', 850],
      ];
      for (const [expr, expected] of calcCases) {
        const res = evaluateCalculatorExpression(expr);
        assert.equal(res.ok, true, `${expr} should evaluate cleanly`);
        if (res.ok) assert.equal(res.value, expected);
      }

      const divZero = evaluateCalculatorExpression('100 ÷ 0');
      assert.equal(divZero.ok, false);
      if (!divZero.ok) assert.equal(divZero.error, 'Cannot divide by zero');
    });

    await test('Khata customers sort by latest transaction descending and Stock products sort by highest selling first', () => {
      const custOlder: Customer = {
        id: 'c_old',
        name: 'Ahsan',
        phone: '',
        portalCode: 'CUS-1',
        balance: 200,
        ledger: [{ id: 't1', type: 'bill', date: '2026-12-08T09:00:00Z', amount: 200 }],
      };
      const custEmpty: Customer = {
        id: 'c_empty',
        name: 'Zaid',
        phone: '',
        portalCode: 'CUS-2',
        balance: 0,
        ledger: [],
      };
      const custNewest: Customer = {
        id: 'c_new',
        name: 'Usman',
        phone: '',
        portalCode: 'CUS-3',
        balance: 0,
        ledger: [
          { id: 't2', type: 'bill', date: '2026-12-07T09:00:00Z', amount: 500 },
          { id: 't3', type: 'payment', date: '2026-12-10T15:30:00Z', amount: 500 },
        ],
      };

      const sortedCusts = sortCustomersByLatestTransaction([custEmpty, custOlder, custNewest]);
      assert.deepEqual(sortedCusts.map((c) => c.id), ['c_new', 'c_old', 'c_empty']);
      assert.equal(getCustomerLatestTransactionInfo(custNewest).latestDateIso, '2026-12-10T15:30:00Z');
      assert.equal(getCustomerLatestTransactionInfo(custEmpty).latestDateIso, null);

      const prodLow: Product = { id: 'p_low', name: 'Atta', type: 'loose', price: 140, costPrice: 120, stock: 50, lowLimit: 5 };
      const prodTop: Product = { id: 'p_top', name: 'Sugar', type: 'loose', price: 160, costPrice: 140, stock: 40, lowLimit: 5 };
      const prodZero: Product = { id: 'p_zero', name: 'Soap', type: 'packed', price: 100, costPrice: 80, stock: 20, lowLimit: 5 };
      const sampleBills: Bill[] = [
        { id: 'B-1', date: '2026-12-10T10:00:00Z', customerName: 'Walk-in', total: 160, paymentMode: 'Cash', items: [{ productId: 'p_top', name: 'Sugar', qty: 1, qtyLabel: '1 kg', rate: 160, total: 160 }] },
        { id: 'B-2', date: '2026-12-10T11:00:00Z', customerName: 'Walk-in', total: 300, paymentMode: 'Cash', items: [{ productId: 'p_top', name: 'Sugar', qty: 1, qtyLabel: '1 kg', rate: 160, total: 160 }, { productId: 'p_low', name: 'Atta', qty: 1, qtyLabel: '1 kg', rate: 140, total: 140 }] },
      ];
      const sortedStock = sortPosProducts([prodZero, prodLow, prodTop], sampleBills, 'best_selling');
      assert.deepEqual(sortedStock.map((p) => p.id), ['p_top', 'p_low', 'p_zero']);
    });

    await test('App updater accurately compares GitHub Release semver, build numbers, and APK timestamps', () => {
      const apkAsset = {
        id: 7001,
        name: 'KhataPOS.apk',
        browser_download_url: 'https://github.com/majantaho-pixel/KhataPOS/releases/download/latest-apk/KhataPOS.apk',
        size: 8_400_000,
        updated_at: '2026-12-10T12:00:00Z',
      };
      assert.equal(formatApkFileSize(8_400_000), '8.0 MB');
      assert.equal(pickApkReleaseAsset([apkAsset])?.id, 7001);

      const metaCi = parseReleaseVersionMetadata({
        tag_name: 'latest-apk',
        name: 'KhataPOS Android APK v1.0.15',
        body: 'Version: `v1.0.15` (Build `15`)',
      });
      assert.deepEqual(metaCi.semver, [1, 0, 15]);
      assert.equal(metaCi.buildNumber, 15);

      const installedOld = {
        isNativeAndroid: true,
        nativePluginAvailable: true,
        packageName: 'com.khatapos.app',
        versionName: '1.0.10',
        versionCode: 10,
        lastUpdateTime: Date.parse('2026-12-09T10:00:00Z'),
        canRequestPackageInstalls: true,
        installedAssetId: null,
        signingCertSha256: 'AABBCC112233...',
      };
      const needsUpdate = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedOld,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.15',
          body: 'Build `15`',
          assets: [apkAsset],
        },
      });
      assert.equal(needsUpdate.updateAvailable, true);

      const nonHigherVersionCode = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedOld,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.99',
          body: 'Build `10`',
          assets: [apkAsset],
        },
      });
      assert.equal(nonHigherVersionCode.updateAvailable, false);
      assert.equal(nonHigherVersionCode.reason, 'App is already up to date.');

      const installedCurrent = {
        ...installedOld,
        versionName: '1.0.15',
        versionCode: 15,
        lastUpdateTime: Date.parse('2026-12-10T12:05:00Z'),
      };
      const upToDate = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedCurrent,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.15',
          body: 'Build `15`',
          assets: [apkAsset],
        },
      });
      assert.equal(upToDate.updateAvailable, false);
      assert.equal(upToDate.reason, 'App is already up to date.');

      const sameAssetInstalled = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: { ...installedOld, installedAssetId: 7001 },
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK (Latest)',
          assets: [apkAsset],
        },
      });
      assert.equal(sameAssetInstalled.updateAvailable, false);
      assert.equal(sameAssetInstalled.reason, 'App is already up to date.');
    });

    await test('Editing and deleting Khata ledger transactions recalculates balances, preserves attachments, and cleans orphaned attachments', async () => {
      const initialLedger = [
        {
          id: 'tx_p1',
          type: 'payment' as const,
          date: '2026-12-09T10:00:00Z',
          amount: 400,
          note: 'Partial cash',
        },
        {
          id: 'tx_b1',
          type: 'bill' as const,
          date: '2026-12-08T10:00:00Z',
          amount: 1000,
          entrySource: 'manual_udhar' as const,
          attachmentId: 'att_del_test',
          note: 'Manual Udhar bill',
        },
      ];

      // Initial: 1000 - 400 = 600 DEBIT
      assert.equal(computeLedgerAccounting(initialLedger).netBalance, 600);

      // Edit payment amount from 400 -> 1200 and update note/date => flips to 200 CREDIT
      const editedRes = updateCustomerLedgerEntry(initialLedger, 'tx_p1', {
        amount: 1200,
        note: 'Full settlement + advance',
        date: '2026-12-10T09:00:00Z',
      });
      assert.equal(editedRes.found, true);
      assert.equal(editedRes.accounting.netBalance, -200);
      assert.equal(editedRes.accounting.status, 'CREDIT');
      assert.equal(editedRes.updatedEntry?.note, 'Full settlement + advance');
      assert.equal(editedRes.updatedEntry?.date, '2026-12-10T09:00:00.000Z');
      // Computed running balance on chronological entry matches final balance
      assert.equal(editedRes.accounting.computedLedger[0].runningNetBalance, -200);

      // Edit manual Udhar type -> payment or update amount keeping attachmentId intact
      const editedBillRes = updateCustomerLedgerEntry(editedRes.nextLedger, 'tx_b1', {
        amount: 1500,
        note: 'Corrected parchee total',
      });
      assert.equal(editedBillRes.accounting.netBalance, 300);
      assert.equal(editedBillRes.updatedEntry?.attachmentId, 'att_del_test');

      // Delete the manual Udhar bill entry and verify balance & attachment cleanup
      await clearAllAttachmentsStorage();
      await saveAttachmentNonOverwriting({
        id: 'att_del_test',
        customerId: 'c_del',
        transactionId: 'tx_b1',
        type: 'MANUAL_UDHAR_BILL',
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_JPEG_DATA_URL,
        width: 1,
        height: 1,
        createdAt: '2026-12-08T10:00:00Z',
        syncStatus: 'pending',
      });
      assert.equal((await getAllAttachments()).length, 1);

      const deletedRes = deleteCustomerLedgerEntry(editedBillRes.nextLedger, 'tx_b1');
      assert.equal(deletedRes.found, true);
      assert.equal(deletedRes.removedEntry?.id, 'tx_b1');
      assert.equal(deletedRes.nextLedger.length, 1);
      assert.equal(deletedRes.accounting.netBalance, -1200);
      assert.equal(deletedRes.accounting.status, 'CREDIT');

      await deleteAttachmentById('att_del_test');
      assert.equal((await getAllAttachments()).length, 0);
    });

    await test('Editing original Udhar invoice covers qty/rate/delete/add, partial payment preservation, difference sync, idempotency, and receipt regeneration', async () => {
      const products: Product[] = [
        { id: 'p_sugar', name: 'Sugar', type: 'loose', price: 180, costPrice: 150, stock: 50, lowLimit: 5 },
        { id: 'p_tea', name: 'Tapal Danedar', type: 'packed', price: 350, costPrice: 310, stock: 20, lowLimit: 3 },
        { id: 'p_oil', name: 'Cooking Oil', type: 'packed', price: 540, costPrice: 490, stock: 15, lowLimit: 3 },
      ];

      // Initial POS Udhar Bill #B-501: Sugar 2 kg @ 180 (360) + Tapal 1 pc @ 350 (350) + Bread 1 pc @ 180 (180) = Rs. 890
      // With partial cash payment at checkout Rs. 200 -> customer owes Rs. 690 DEBIT
      const billId = 'B-501';
      const billEntryId = 'l_501';
      const payEntryId = 'p_501';
      const initialBills: Bill[] = [
        {
          id: billId,
          date: '2026-12-09T10:00:00.000Z',
          paymentMode: 'Udhar',
          customerName: 'Usman Tariq',
          customerId: 'c_501',
          total: 890,
          paidAmount: 200,
          totalProfit: 100,
          status: 'completed',
          items: [
            { productId: 'p_sugar', name: 'Sugar', type: 'loose', qty: 2, qtyLabel: '2 kg', rate: 180, costPrice: 150, total: 360, profit: 60 },
            { productId: 'p_tea', name: 'Tapal Danedar', type: 'packed', qty: 1, qtyLabel: '1 pc', rate: 350, costPrice: 310, total: 350, profit: 40 },
            { name: 'Bread', type: 'packed', qty: 1, qtyLabel: '1 pc', rate: 180, costPrice: 160, total: 180, profit: 20 },
          ],
        },
      ];
      const initialCustomers: Customer[] = [
        {
          id: 'c_501',
          name: 'Usman Tariq',
          phone: '03001112233',
          balance: 690,
          portalCode: 'USM-5010',
          ledger: [
            {
              id: payEntryId,
              type: 'payment',
              date: '2026-12-09T10:00:00.000Z',
              amount: 200,
              billId,
              entrySource: 'payment',
              note: 'Cash paid with Bill #B-501',
            },
            {
              id: billEntryId,
              type: 'bill',
              date: '2026-12-09T10:00:00.000Z',
              amount: 890,
              billId,
              entrySource: 'pos_bill',
              attachmentId: 'att_l_501',
              attachmentType: 'AUTO_RECEIPT',
              items: [
                { name: 'Sugar', qtyLabel: '2 kg', total: 360 },
                { name: 'Tapal Danedar', qtyLabel: '1 pc', total: 350 },
                { name: 'Bread', qtyLabel: '1 pc', total: 180 },
              ],
            },
          ],
        },
      ];

      // Scenario 1 & 2: Change qty & rate (Sugar 1.5 kg @ 180 = 270; Tapal @ 338 = 338; keep Bread = 180 -> 788)
      const lines = buildEditableInvoiceLines({
        bill: initialBills[0],
        entry: initialCustomers[0].ledger[1],
        products,
      });
      assert.equal(lines.length, 3);
      assert.equal(lines[0].qty, 2);
      assert.equal(lines[0].unit, 'kg');

      const step1Lines = [
        { ...lines[0], qty: 1.5 }, // 1.5 * 180 = 270
        { ...lines[1], rate: 338 }, // 1 * 338 = 338
        lines[2], // 180
      ];
      const res1 = applyEditedInvoiceUpdate({
        customers: initialCustomers,
        bills: initialBills,
        products,
        customerId: 'c_501',
        entryId: billEntryId,
        editedLines: step1Lines,
        nextNote: 'Adjusted sugar & tea rate',
      });
      assert.equal(res1.ok, true);
      assert.equal(res1.previousTotal, 890);
      assert.equal(res1.newTotal, 788);
      assert.equal(res1.difference, -102);
      assert.equal(res1.updatedCustomer?.balance, 588); // 690 - 102 = 588!
      // Existing payment row MUST remain completely untouched
      assert.equal(res1.updatedCustomer?.ledger.length, 2);
      assert.equal(res1.updatedCustomer?.ledger[0].id, payEntryId);
      assert.equal(res1.updatedCustomer?.ledger[0].amount, 200);
      assert.equal(res1.updatedBill?.paidAmount, 200);
      assert.equal(res1.updatedEntry?.editHistory?.length, 1);
      assert.equal(res1.updatedEntry?.editHistory?.[0].originalTotal, 890);
      assert.equal(res1.updatedEntry?.editHistory?.[0].originalItems?.length, 3);

      // Scenario 3 & 4: Delete Bread & add loose Cooking Oil 500 g @ 520/kg (260) -> 270 + 338 + 260 = 868 (diff from 890 = -22)
      const step2Lines = [
        step1Lines[0],
        step1Lines[1],
        {
          lineId: createInvoiceLineId(),
          productId: 'p_oil',
          name: 'Cooking Oil',
          type: 'loose' as const,
          qty: 500,
          unit: 'g',
          rate: 520,
          costPrice: 480,
        },
      ];
      assert.equal(computeEditableLineTotal(step2Lines[2]), 260);

      const res2 = applyEditedInvoiceUpdate({
        customers: res1.nextCustomers,
        bills: res1.nextBills,
        products,
        customerId: 'c_501',
        entryId: billEntryId,
        editedLines: step2Lines,
      });
      assert.equal(res2.ok, true);
      assert.equal(res2.newTotal, 868);
      // Total customer balance vs original 690: Rs. 868 - Rs. 200 = Rs. 668 (exact Rs. 22 lower than 690!)
      assert.equal(res2.updatedCustomer?.balance, 668);
      assert.equal(res2.updatedEntry?.editHistory?.length, 2);
      assert.equal(res2.updatedBill?.items[2].qtyLabel, '500 g');
      assert.equal(res2.updatedBill?.items[2].total, 260);
      assert.equal(
        resolveReceiptPreviousKhataBalance(res2.updatedCustomer!, res2.updatedBill!),
        0
      );

      // Scenario 7: Idempotent re-save with identical lines must produce 0 difference & identical balance
      const resRepeat = applyEditedInvoiceUpdate({
        customers: res2.nextCustomers,
        bills: res2.nextBills,
        products,
        customerId: 'c_501',
        entryId: billEntryId,
        editedLines: step2Lines,
      });
      assert.equal(resRepeat.ok, true);
      assert.equal(resRepeat.difference, 0);
      assert.equal(resRepeat.updatedCustomer?.balance, 668);

      // Scenario 6: Regenerated AUTO_RECEIPT replaces old AUTO_RECEIPT while MANUAL_UDHAR_BILL remains immutable
      await clearAllAttachmentsStorage();
      await saveAttachmentNonOverwriting({
        id: 'att_l_501',
        customerId: 'c_501',
        transactionId: billEntryId,
        billId,
        type: 'AUTO_RECEIPT',
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_JPEG_DATA_URL,
        width: 100,
        height: 200,
        createdAt: '2026-12-09T10:00:00Z',
        syncStatus: 'synced',
      });
      const updatedDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAPUPDATED==';
      await upsertAutoReceiptAttachment({
        id: 'att_l_501',
        customerId: 'c_501',
        transactionId: billEntryId,
        billId,
        type: 'AUTO_RECEIPT',
        mimeType: 'image/jpeg',
        dataUrl: updatedDataUrl,
        width: 760,
        height: 980,
        createdAt: '2026-12-10T10:00:00Z',
        syncStatus: 'pending',
      });
      const refreshedAtt = await getAttachmentById('att_l_501');
      assert.equal(refreshedAtt?.dataUrl, updatedDataUrl);
      assert.equal(refreshedAtt?.syncStatus, 'pending');

      // Legacy entry without a Bill object reconstructs clean snapshot for ReceiptModal/PDF
      const legacyEntrySnapshot = buildBillSnapshotForLedgerEntry({
        bill: null,
        customer: res2.updatedCustomer!,
        entry: {
          id: 'legacy_99',
          type: 'bill',
          date: '2026-12-01T08:00:00Z',
          amount: 450,
          items: [{ name: 'Chini', qtyLabel: '2.5 kg', total: 450 }],
        },
        products,
      });
      assert.equal(legacyEntrySnapshot.total, 450);
      assert.equal(legacyEntrySnapshot.items[0].rate, 180);

      // Server SQLite attachment sync updates existing AUTO_RECEIPT without duplicating rows,
      // while keeping MANUAL_UDHAR_BILL immutable
      const serverSyncCustRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'inv_att_sync_1' },
        body: JSON.stringify({
          shopName: 'Invoice Edit Store',
          customers: res2.nextCustomers,
          bills: res2.nextBills,
        }),
      });
      assert.equal(serverSyncCustRes.status, 200);
      const invStoreMeta = await serverSyncCustRes.json();

      const uploadV1 = await fetch(`${baseUrl}/api/attachments/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': invStoreMeta.storeId,
          Authorization: `Bearer ${invStoreMeta.syncSecret}`,
        },
        body: JSON.stringify({
          attachments: [
            {
              id: 'att_l_501',
              customerId: 'c_501',
              transactionId: billEntryId,
              billId,
              type: 'AUTO_RECEIPT',
              mimeType: 'image/jpeg',
              dataUrl: SAMPLE_JPEG_DATA_URL,
              width: 100,
              height: 200,
              createdAt: '2026-12-09T10:00:00Z',
            },
          ],
        }),
      });
      assert.equal(uploadV1.status, 200);

      const uploadV2 = await fetch(`${baseUrl}/api/attachments/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Store-Id': invStoreMeta.storeId,
          Authorization: `Bearer ${invStoreMeta.syncSecret}`,
        },
        body: JSON.stringify({
          attachments: [
            {
              id: 'att_l_501',
              customerId: 'c_501',
              transactionId: billEntryId,
              billId,
              type: 'AUTO_RECEIPT',
              mimeType: 'image/jpeg',
              dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==',
              width: 760,
              height: 980,
              createdAt: '2026-12-10T10:00:00Z',
            },
          ],
        }),
      });
      assert.equal(uploadV2.status, 200);
      const uploadV2Body = await uploadV2.json();
      assert.deepEqual(uploadV2Body.syncedIds, ['att_l_501']);

      const fetchedServerAtt = await fetch(`${baseUrl}/api/attachments/att_l_501`, {
        headers: {
          'X-Store-Id': invStoreMeta.storeId,
          Authorization: `Bearer ${invStoreMeta.syncSecret}`,
        },
      });
      assert.equal(fetchedServerAtt.status, 200);
      const serverAttJson = await fetchedServerAtt.json();
      assert.equal(serverAttJson.attachment.width, 760);
      assert.equal(serverAttJson.attachment.height, 980);
    });

    await test('Settings uses Auto Update and AppUpdateModal omits repository link button', async () => {
      const settingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
        'utf8'
      );
      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/AppUpdateModal.tsx'),
        'utf8'
      );
      assert.ok(settingsSrc.includes('Auto Update'));
      assert.equal(settingsSrc.includes('>App Update<'), false);
      assert.equal(modalSrc.includes('View Release on GitHub'), false);
      assert.equal(modalSrc.includes('releaseUrl'), false);
      assert.ok(modalSrc.includes('Auto Update'));
      assert.ok(modalSrc.includes('startDownloadAndInstall(checkResult)'));
      assert.equal(modalSrc.includes('startDownloadAndInstall(result)'), false);
      assert.equal(modalSrc.includes('startDownloadAndInstall(initialCheckResult)'), false);
    });

    await test('Incremental OTA delta updater selects changed files only, reuses unchanged assets locally, and avoids full APK downloads', async () => {
      const shaA = 'a'.repeat(64);
      const shaB = 'b'.repeat(64);
      const shaBNew = 'c'.repeat(64);
      const shaNew = 'd'.repeat(64);

      const sampleFiles = [
        { path: 'index.html', sha256: shaA, size: 1200 },
        { path: 'assets/vendor.js', sha256: shaBNew, size: 220_000 },
        { path: 'assets/receipt.js', sha256: shaNew, size: 18_000 },
      ];

      // Local device already has identical assets/vendor? No, here index.html matches, vendor.js changed, receipt.js is new
      const diffPlan = planOtaDeltaDiff(sampleFiles, {
        'index.html': shaA,
        'assets/vendor.js': shaB,
      });
      assert.equal(diffPlan.reusedFiles.length, 1);
      assert.equal(diffPlan.reusedFiles[0].path, 'index.html');
      assert.equal(diffPlan.changedFiles.length, 2);
      assert.equal(diffPlan.downloadBytes, 238_000);
      assert.equal(diffPlan.savedBytes, 1200);

      // Suppose vendor.js is unchanged (most common case when only app index/UI chunk changed):
      const minimalDiff = planOtaDeltaDiff(sampleFiles, {
        'index.html': shaA,
        'assets/vendor.js': shaBNew,
      });
      assert.equal(minimalDiff.reusedFiles.length, 2);
      assert.equal(minimalDiff.changedFiles.length, 1);
      assert.equal(minimalDiff.downloadBytes, 18_000);
      assert.equal(minimalDiff.savedBytes, 221_200);

      const validManifest = {
        schemaVersion: 1,
        versionName: '1.0.25',
        buildNumber: 25,
        minNativeVersionCode: 10,
        bundleHash: 'e'.repeat(64),
        publishedAt: '2026-12-10T14:00:00Z',
        totalBytes: 239_200,
        rawBaseUrl: 'https://raw.githubusercontent.com/majantaho-pixel/KhataPOS/ota-live',
        files: sampleFiles,
      };
      assert.equal(isValidOtaManifest(validManifest), true);
      assert.equal(
        isValidOtaManifest({
          ...validManifest,
          files: [{ path: '../evil.js', sha256: shaA, size: 10 }],
        }),
        false
      );

      const apkAsset = {
        id: 8001,
        name: 'KhataPOS.apk',
        browser_download_url: 'https://github.com/majantaho-pixel/KhataPOS/releases/download/latest-apk/KhataPOS.apk',
        size: 35_000_000,
        updated_at: '2026-12-10T14:00:00Z',
      };

      // OTA-capable installed APK (versionCode 15 >= minNativeVersionCode 10) MUST use 'ota_delta', never 'native_apk'
      const otaInstalled = {
        isNativeAndroid: true,
        nativePluginAvailable: true,
        otaSupported: true,
        packageName: 'com.khatapos.app',
        versionName: '1.0.15',
        versionCode: 15,
        lastUpdateTime: Date.parse('2026-12-09T10:00:00Z'),
        canRequestPackageInstalls: true,
        installedAssetId: null,
        activeOtaVersionName: '1.0.20',
        activeOtaBuildNumber: 20,
        activeOtaBundleHash: 'f'.repeat(64),
      };
      const deltaEval = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: otaInstalled,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.25',
          body: 'Build `25`',
          assets: [apkAsset],
        },
        otaManifest: validManifest,
      });
      assert.equal(deltaEval.updateAvailable, true);
      assert.equal(deltaEval.updateKind, 'ota_delta');

      // Matching bundleHash reports up to date cleanly
      const alreadyAppliedEval = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: {
          ...otaInstalled,
          activeOtaVersionName: '1.0.25',
          activeOtaBuildNumber: 25,
          activeOtaBundleHash: validManifest.bundleHash,
        },
        release: { tag_name: 'latest-apk', assets: [apkAsset] },
        otaManifest: validManifest,
      });
      assert.equal(alreadyAppliedEval.updateAvailable, false);
      assert.equal(alreadyAppliedEval.updateKind, 'none');
      assert.equal(alreadyAppliedEval.reason, 'App is already up to date.');

      // Only if minNativeVersionCode > installed.versionCode does it fall back to 'native_apk'
      const nativeShellUpgradeEval = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: otaInstalled,
        release: { tag_name: 'latest-apk', assets: [apkAsset] },
        otaManifest: { ...validManifest, minNativeVersionCode: 18 },
      });
      assert.equal(nativeShellUpgradeEval.updateAvailable, true);
      assert.equal(nativeShellUpgradeEval.updateKind, 'native_apk');

      // Web/PWA browser mode must never schedule full .apk download
      const webEval = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: {
          isNativeAndroid: false,
          nativePluginAvailable: false,
          packageName: 'com.khatapos.app',
          versionName: '1.0.0',
          versionCode: 1,
          lastUpdateTime: 0,
          canRequestPackageInstalls: false,
          installedAssetId: null,
        },
        release: { tag_name: 'latest-apk', assets: [apkAsset] },
        otaManifest: validManifest,
      });
      assert.equal(webEval.updateKind, 'pwa_sw');
      assert.equal(webEval.updateAvailable, true);
    });

    await test('Local Mode gates cloud connection check and uses zero required env vars', async () => {
      const cfg = readServerConfig({});
      assert.equal(cfg.operatingMode, 'local');
      assert.equal(cfg.effectiveDbKind, 'sqlite');
      assert.equal(cfg.effectiveStorageKind, 'local_fs');

      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      assert.ok(appSrc.includes('if (!simulatedOffline && !browserOffline && stateRef.current.account)'));
      assert.equal(appSrc.includes('useEffect(() => {\n    let active = true;\n    void testFirestoreConnection();'), false);
    });

    await test('Upgraded Rate List PDF builds bordered structured customer entries, handles RTL Urdu, and generates valid PDF bytes', async () => {
      const mixedProducts: Product[] = [
        { id: 'r1', name: 'Basmati Rice Super', type: 'loose', price: 320, costPrice: 280, stock: 50, lowLimit: 5 },
        { id: 'r2', name: 'آٹا چکی 10 کلو', type: 'packed', price: 1150, costPrice: 1050, stock: 12, lowLimit: 2 },
        { id: 'r3', name: 'Cooking Oil 1L', type: 'packed', price: 540, costPrice: 500, stock: 25, lowLimit: 4 },
      ];
      const entries = buildCustomerRateListEntries(mixedProducts);
      assert.equal(entries.length, 3);
      assert.equal(entries[0].unit, 'KG');
      assert.equal(entries.some((e) => e.name === 'آٹا چکی 10 کلو' && e.unit === 'Item'), true);

      // Single item should populate leftColumn and leave rightColumn empty so no blank right table is rendered
      const singlePlan = buildRateListLayoutPlan({ products: [mixedProducts[0]], shopName: 'Al-Madina Kirana' });
      assert.equal(singlePlan.pages.length, 1);
      assert.equal(singlePlan.pages[0].leftColumn.length, 1);
      assert.equal(singlePlan.pages[0].rightColumn.length, 0);

      // Pure Latin-1 vector PDF output check
      const latinPlan = buildRateListLayoutPlan({
        products: [mixedProducts[0], mixedProducts[2]],
        shopName: 'Madina General Store',
      });
      const { blob } = createRateListPdfBlob(latinPlan);
      const pdfBytes = new Uint8Array(await blob.arrayBuffer());
      const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
      assert.equal(header, '%PDF-');
    });

    await test('Persistent folder backup creates non-overwriting timestamps, includes attachments, verifies SHA-256 integrity, and supports legacy v1 restore', async () => {
      const sampleDate = new Date(2026, 11, 11, 14, 5, 9);
      const existing = new Set<string>(['KhataPOS_Backup_2026-12-11_14-05-09.json']);
      const uniqueName = formatBackupTimestampFilename(sampleDate, 'manual', existing);
      assert.equal(uniqueName, 'KhataPOS_Backup_2026-12-11_14-05-09_02.json');

      const safetyName = formatBackupTimestampFilename(sampleDate, 'pre_restore_safety');
      assert.equal(safetyName, 'KhataPOS_PreRestore_Safety_2026-12-11_14-05-09.json');
      assert.equal(classifyBackupFilename(uniqueName), 'manual');
      assert.equal(classifyBackupFilename(safetyName), 'safety');
      assert.equal(formatBackupFileSize(2048), '2.0 KB');

      const baseState = createEmptyStoreState();
      const populatedState = {
        ...baseState,
        shopName: 'MashaAllah Kirana',
        storeId: 'store_backup_01',
        syncSecret: 'TOP_SECRET_DO_NOT_EXPORT',
        security: {
          pinHash: 'secret-pin-hash',
          biometricEnabled: true,
          webCredentialId: 'secret-webauthn-id',
          appLockEnabled: true,
          recoveryCodeHash: 'secret-recovery-hash',
          failedAttempts: 0,
          lockoutUntil: 0,
        },
        products: [
          { id: 'p_1', name: 'Sugar', type: 'loose' as const, price: 160, costPrice: 145, stock: 40, lowLimit: 5 },
        ],
        customers: [
          {
            id: 'c_1',
            name: 'Imran Khan',
            phone: '03001112233',
            portalCode: 'CUS-1111',
            balance: 500,
            ledger: [
              { id: 'l_1', type: 'bill' as const, date: '2026-12-11T10:00:00.000Z', amount: 500, itemsSummary: 'Sugar 3kg' },
            ],
          },
        ],
        bills: [
          {
            id: 'B-1001',
            date: '2026-12-11T10:00:00.000Z',
            paymentMode: 'Udhar' as const,
            customerId: 'c_1',
            customerName: 'Imran Khan',
            total: 500,
            paidAmount: 0,
            items: [
              { name: 'Sugar', productId: 'p_1', type: 'loose' as const, qty: 3.125, qtyLabel: '3.125 kg', rate: 160, total: 500 },
            ],
          },
        ],
      };

      const sampleAttachments = [
        {
          id: 'att_backup_1',
          customerId: 'c_1',
          transactionId: 'l_1',
          type: 'MANUAL_UDHAR_BILL' as const,
          mimeType: 'image/jpeg',
          dataUrl: SAMPLE_JPEG_DATA_URL,
          width: 400,
          height: 600,
          createdAt: '2026-12-11T10:01:00.000Z',
          syncStatus: 'pending' as const,
        },
      ];

      const { envelope, jsonContent } = await buildCompleteBackupEnvelope({
        state: populatedState,
        attachments: sampleAttachments,
        appVersion: '1.0.99',
        kind: 'manual',
        now: sampleDate,
      });

      assert.equal(envelope.format, 'khatapos-backup');
      assert.equal(envelope.schemaVersion, 2);
      assert.equal(envelope.attachments.length, 1);
      assert.equal(jsonContent.includes('TOP_SECRET_DO_NOT_EXPORT'), false);
      assert.equal(jsonContent.includes('secret-pin-hash'), false);
      assert.equal(jsonContent.includes('secret-recovery-hash'), false);
      assert.equal(jsonContent.includes('secret-webauthn-id'), false);

      // Valid v2 envelope verification passes
      const verified = await parseAndVerifyBackupPayload(jsonContent);
      assert.equal(verified.ok, true);
      if (verified.ok) {
        assert.equal(verified.schemaVersion, 2);
        assert.equal(verified.summary.products, 1);
        assert.equal(verified.summary.customers, 1);
        assert.equal(verified.summary.bills, 1);
        assert.equal(verified.summary.attachments, 1);
        assert.equal(verified.attachments[0].id, 'att_backup_1');
      }

      // Tampered payload fails SHA-256 integrity verification cleanly
      const tamperedObj = JSON.parse(jsonContent);
      tamperedObj.data.shopName = 'Tampered Shop';
      const tamperedCheck = await parseAndVerifyBackupPayload(JSON.stringify(tamperedObj));
      assert.equal(tamperedCheck.ok, false);

      // Legacy v1 raw backup restores cleanly with 0 attachments
      const { security: _s, syncSecret: _sec, ...legacyRaw } = populatedState;
      const legacyCheck = await parseAndVerifyBackupPayload(JSON.stringify(legacyRaw));
      assert.equal(legacyCheck.ok, true);
      if (legacyCheck.ok) {
        assert.equal(legacyCheck.schemaVersion, 1);
        assert.equal(legacyCheck.attachments.length, 0);
        assert.equal(legacyCheck.state.products.length, 1);
      }

      // History sorting puts newest backups first
      const sorted = sortBackupFilesNewestFirst([
        { id: '1', fileName: 'KhataPOS_Backup_2026-12-10_08-00-00.json', documentUri: '1', sizeBytes: 100, lastModified: 1000, createdAtIso: '', kind: 'manual' },
        { id: '2', fileName: 'KhataPOS_Backup_2026-12-11_09-00-00.json', documentUri: '2', sizeBytes: 120, lastModified: 3000, createdAtIso: '', kind: 'manual' },
        { id: '3', fileName: 'KhataPOS_PreRestore_Safety_2026-12-11_08-30-00.json', documentUri: '3', sizeBytes: 110, lastModified: 2000, createdAtIso: '', kind: 'safety' },
      ]);
      assert.deepEqual(
        sorted.map((s) => s.id),
        ['2', '3', '1']
      );
    });

    await test('Permanent signing workflows, Gradle release guard, and nativeCompatHash web-vs-native routing enforce update safety', async () => {
      const compatMod = await import('../scripts/compute-native-compat.mjs');
      const { computeNativeCompatInfo } = compatMod as {
        computeNativeCompatInfo: (rootDir: string) => {
          nativeCompatHash: string;
          fileCount: number;
          capacitorDeps: Record<string, string>;
        };
      };

      // Build isolated fixture directory to verify web edits don't mutate nativeCompatHash while native edits do
      const compatTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khatapos-compat-'));
      try {
        fs.mkdirSync(path.join(compatTmp, 'android/app/src/main/java/com/khatapos/app'), {
          recursive: true,
        });
        fs.mkdirSync(path.join(compatTmp, 'android/app/src/main/assets/public'), {
          recursive: true,
        });
        fs.mkdirSync(path.join(compatTmp, 'src'), { recursive: true });

        fs.writeFileSync(
          path.join(compatTmp, 'package.json'),
          JSON.stringify({
            dependencies: { '@capacitor/core': '^8.0.0', '@capacitor/android': '^8.0.0' },
          })
        );
        fs.writeFileSync(
          path.join(compatTmp, 'capacitor.config.json'),
          JSON.stringify({ appId: 'com.khatapos.app', appName: 'KhataPOS' })
        );
        fs.writeFileSync(path.join(compatTmp, 'android/app/build.gradle'), 'applicationId "com.khatapos.app"');
        fs.writeFileSync(
          path.join(compatTmp, 'android/app/src/main/java/com/khatapos/app/MainActivity.java'),
          'class MainActivity {}'
        );
        fs.writeFileSync(path.join(compatTmp, 'src/App.tsx'), 'export const v = 1;');
        fs.writeFileSync(path.join(compatTmp, 'android/app/src/main/assets/public/index.html'), '<h1>v1</h1>');

        const baseCompat = computeNativeCompatInfo(compatTmp);
        assert.match(baseCompat.nativeCompatHash, /^[a-f0-9]{64}$/);
        assert.equal(baseCompat.fileCount, 3);

        // Changing web source or synced web asset MUST keep nativeCompatHash identical (OTA delta applies)
        fs.writeFileSync(path.join(compatTmp, 'src/App.tsx'), 'export const v = 2;');
        fs.writeFileSync(path.join(compatTmp, 'android/app/src/main/assets/public/index.html'), '<h1>v2</h1>');
        const afterWebEdit = computeNativeCompatInfo(compatTmp);
        assert.equal(afterWebEdit.nativeCompatHash, baseCompat.nativeCompatHash);

        // Changing a Java native file or @capacitor/* dep MUST change nativeCompatHash (triggers native_apk)
        fs.writeFileSync(
          path.join(compatTmp, 'android/app/src/main/java/com/khatapos/app/MainActivity.java'),
          'class MainActivity { int x = 1; }'
        );
        const afterJavaEdit = computeNativeCompatInfo(compatTmp);
        assert.notEqual(afterJavaEdit.nativeCompatHash, baseCompat.nativeCompatHash);
      } finally {
        fs.rmSync(compatTmp, { recursive: true, force: true });
      }

      // evaluateUpdateStatus routes matching nativeCompatHash to ota_delta and mismatched hash to native_apk
      const hashInstalled = '1'.repeat(64);
      const hashChanged = '2'.repeat(64);
      const sampleFiles = [
        { path: 'index.html', sha256: 'a'.repeat(64), size: 1024 },
      ];
      const baseManifest = {
        schemaVersion: 1,
        versionName: '1.0.30',
        buildNumber: 30,
        minNativeVersionCode: 1,
        nativeCompatHash: hashInstalled,
        bundleHash: 'b'.repeat(64),
        publishedAt: '2026-12-11T10:00:00Z',
        totalBytes: 1024,
        rawBaseUrl: 'https://raw.githubusercontent.com/majantaho-pixel/KhataPOS-v.0.2/ota-live',
        files: sampleFiles,
      };
      assert.equal(isValidOtaManifest(baseManifest), true);
      assert.equal(
        isValidOtaManifest({ ...baseManifest, nativeCompatHash: 'not-a-sha' }),
        false
      );

      const apkAsset = {
        id: 9001,
        name: 'KhataPOS.apk',
        browser_download_url:
          'https://github.com/majantaho-pixel/KhataPOS-v.0.2/releases/download/latest-apk/KhataPOS.apk',
        size: 12_000_000,
        updated_at: '2026-12-11T10:00:00Z',
      };
      const installedNative = {
        isNativeAndroid: true,
        nativePluginAvailable: true,
        otaSupported: true,
        packageName: 'com.khatapos.app',
        versionName: '1.0.20',
        versionCode: 20,
        lastUpdateTime: Date.parse('2026-12-10T10:00:00Z'),
        canRequestPackageInstalls: true,
        installedAssetId: null,
        nativeCompatHash: hashInstalled,
        activeOtaVersionName: '1.0.25',
        activeOtaBuildNumber: 25,
        activeOtaBundleHash: 'c'.repeat(64),
      };

      const otaChoice = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS-v.0.2',
        installed: installedNative,
        release: { tag_name: 'latest-apk', assets: [apkAsset] },
        otaManifest: baseManifest,
      });
      assert.equal(otaChoice.updateAvailable, true);
      assert.equal(otaChoice.updateKind, 'ota_delta');

      const apkChoice = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS-v.0.2',
        installed: installedNative,
        release: { tag_name: 'latest-apk', assets: [apkAsset] },
        otaManifest: { ...baseManifest, nativeCompatHash: hashChanged },
      });
      assert.equal(apkChoice.updateAvailable, true);
      assert.equal(apkChoice.updateKind, 'native_apk');

      // Validate Gradle & GitHub workflow signing invariants on disk
      const gradleSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'android/app/build.gradle'),
        'utf8'
      );
      assert.ok(gradleSrc.includes('applicationId "com.khatapos.app"'));
      assert.ok(gradleSrc.includes('GradleException'));

      const setupWorkflow = fs.readFileSync(
        path.resolve(process.cwd(), '.github/workflows/setup-signing.yml'),
        'utf8'
      );
      assert.ok(setupWorkflow.includes('already_configured=true'));
      assert.ok(setupWorkflow.includes('::add-mask::'));
      assert.ok(setupWorkflow.includes('gh secret set KEYSTORE_BASE64'));

      const buildWorkflow = fs.readFileSync(
        path.resolve(process.cwd(), '.github/workflows/build-apk.yml'),
        'utf8'
      );
      assert.ok(buildWorkflow.includes('VITE_UPDATE_REPO: ${{ github.repository }}'));
      assert.ok(buildWorkflow.includes('ANDROID_VERSION_CODE'));
      assert.ok(buildWorkflow.includes('compute-native-compat.mjs --write-asset'));
      assert.ok(buildWorkflow.includes('assembleRelease'));
      assert.ok(buildWorkflow.includes('rm -f android/app/release.keystore'));
      assert.equal(buildWorkflow.includes('assembleDebug'), false);
      assert.equal(buildWorkflow.includes('keytool -genkeypair'), false);
    });

    await test('Transaction Edit/Delete auth gates block unverified, cancelled, wrong-entry, or locked actions and allow verified proofs', async () => {
      const configuredSec = { pinHash: 'pbkdf2$100000$00$00', biometricEnabled: false };
      const nowMs = Date.parse('2026-12-11T12:00:00Z');

      // 1. Null proof (auth failed or cancelled) MUST block both edit and delete
      assert.equal(
        isTxActionProofValid({
          proof: null,
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          nowMs,
        }),
        false
      );
      assert.equal(
        isTxActionProofValid({
          proof: null,
          action: 'delete-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          nowMs,
        }),
        false
      );

      // 2. Unconfigured security MUST block
      assert.equal(
        isTxActionProofValid({
          proof: { nonce: 'n1', action: 'edit-tx', customerId: 'c_1', entryId: 'tx_1', issuedAt: nowMs },
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: {},
          nowMs,
        }),
        false
      );

      // 3. Mismatched action / entryId / customerId / locked / expired MUST block
      const validEditProof = {
        nonce: 'nonce_ok_1',
        action: 'edit-tx' as const,
        customerId: 'c_1',
        entryId: 'tx_1',
        issuedAt: nowMs - 1000,
      };
      assert.equal(
        isTxActionProofValid({
          proof: validEditProof,
          action: 'delete-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          nowMs,
        }),
        false
      );
      assert.equal(
        isTxActionProofValid({
          proof: validEditProof,
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_other',
          security: configuredSec,
          nowMs,
        }),
        false
      );
      assert.equal(
        isTxActionProofValid({
          proof: validEditProof,
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          appLocked: true,
          nowMs,
        }),
        false
      );
      assert.equal(
        isTxActionProofValid({
          proof: validEditProof,
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          nowMs: nowMs + 20 * 60 * 1000,
        }),
        false
      );

      // 4. Valid proof passes & UI source wires Edit/Delete through AuthGateModal while keeping Receipt/PDF unblocked
      assert.equal(
        isTxActionProofValid({
          proof: validEditProof,
          action: 'edit-tx',
          customerId: 'c_1',
          entryId: 'tx_1',
          security: configuredSec,
          nowMs,
        }),
        true
      );
      const khataSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/KhataView.tsx'),
        'utf8'
      );
      assert.ok(khataSrc.includes("action: 'edit-tx'"));
      assert.ok(khataSrc.includes("action: 'delete-tx'"));
      assert.ok(khataSrc.includes('onOpenBillReceipt(activeCustomer.id, entry)'));
    });

    await test('Historical & recent Khata transactions edit/delete accurately and reopen/build receipts with exact selected transaction details', async () => {
      const products: Product[] = [
        { id: 'p_rice', name: 'Basmati Rice', type: 'loose', price: 320, costPrice: 280, stock: 50, lowLimit: 5 },
      ];

      // Customer with 3 historical/recent entries from different dates:
      // 1) Very old legacy 2024 Udhar bill without a Bill record (Rs. 1,200)
      // 2) Old 2025 POS Udhar Bill #B-801 (Rs. 640) + Partial payment linked to #B-801 (Rs. 200)
      // 3) Recent 2026 Manual Udhar (Rs. 500) + Recent Cash payment (Rs. 300)
      // Total supplied = 1200 + 640 + 500 = 2340; Total paid = 200 + 300 = 500 -> Net balance = 1840 DEBIT
      const oldBill: Bill = {
        id: 'B-801',
        date: '2025-05-10T11:30:00.000Z',
        paymentMode: 'Udhar',
        customerName: 'Tariq Mehmood',
        customerId: 'c_hist',
        total: 640,
        paidAmount: 200,
        totalProfit: 80,
        status: 'completed',
        items: [
          {
            productId: 'p_rice',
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
      };

      const customer: Customer = {
        id: 'c_hist',
        name: 'Tariq Mehmood',
        phone: '03009998877',
        portalCode: 'TAR-801',
        balance: 1840,
        ledger: [
          {
            id: 'tx_recent_pay',
            type: 'payment',
            date: '2026-12-01T15:00:00.000Z',
            amount: 300,
            note: 'December cash recovery',
          },
          {
            id: 'tx_recent_manual',
            type: 'bill',
            date: '2026-11-20T12:00:00.000Z',
            amount: 500,
            entrySource: 'manual_udhar',
            note: 'Parchee November',
          },
          {
            id: 'tx_old_partial_pay',
            type: 'payment',
            date: '2025-05-10T11:30:01.000Z',
            amount: 200,
            billId: 'B-801',
            entrySource: 'payment',
            note: 'Cash paid with Bill #B-801',
          },
          {
            id: 'tx_old_pos_bill',
            type: 'bill',
            date: '2025-05-10T11:30:00.000Z',
            amount: 640,
            billId: 'B-801',
            entrySource: 'pos_bill',
          },
          {
            id: 'tx_very_old_legacy',
            type: 'bill',
            date: '2024-03-15T09:00:00.000Z',
            amount: 1200,
            note: 'Old 2024 register balance',
          },
        ],
      };

      // 1. Reopen receipt for VERY OLD legacy 2024 entry (must use 2024 date, Rs. 1200, note, NOT latest 2026 tx!)
      const veryOldEntry = customer.ledger.find((e) => e.id === 'tx_very_old_legacy')!;
      const legacySnapshot = buildBillSnapshotForLedgerEntry({
        bill: null,
        customer,
        entry: veryOldEntry,
        products,
      });
      assert.equal(legacySnapshot.customerName, 'Tariq Mehmood');
      assert.equal(legacySnapshot.date, '2024-03-15T09:00:00.000Z');
      assert.equal(legacySnapshot.total, 1200);
      assert.equal(legacySnapshot.items[0].name, 'Old 2024 register balance');
      const legacyCtx = resolveReceiptBalanceContext(customer, legacySnapshot);
      assert.equal(legacyCtx.previousBalance, 0);
      assert.equal(legacyCtx.balanceAfterTransaction, 1200);
      assert.equal(legacyCtx.isLatestEntry, false);

      // 2. Reopen receipt for OLD payment linked to #B-801 (must NOT return the Rs. 640 bill!)
      const oldPartialPayEntry = customer.ledger.find((e) => e.id === 'tx_old_partial_pay')!;
      const paySnapshot = buildBillSnapshotForLedgerEntry({
        bill: oldBill,
        customer,
        entry: oldPartialPayEntry,
        products,
      });
      assert.equal(paySnapshot.receiptKind, 'payment');
      assert.equal(paySnapshot.total, 200);
      assert.equal(paySnapshot.date, '2025-05-10T11:30:01.000Z');
      assert.equal(paySnapshot.items[0].name, 'Cash paid with Bill #B-801');
      const payCtx = resolveReceiptBalanceContext(customer, paySnapshot);
      assert.equal(payCtx.previousBalance, 1840); // 1200 + 640
      assert.equal(payCtx.balanceAfterTransaction, 1640); // 1840 - 200
      assert.equal(payCtx.isLatestEntry, false);

      // 3. Reopen receipt for Manual Udhar & Recent Cash Payment
      const manualEntry = customer.ledger.find((e) => e.id === 'tx_recent_manual')!;
      const manualSnapshot = buildBillSnapshotForLedgerEntry({
        bill: null,
        customer,
        entry: manualEntry,
        products,
      });
      assert.equal(manualSnapshot.receiptKind, 'manual_udhar');
      assert.equal(manualSnapshot.total, 500);
      assert.equal(manualSnapshot.date, '2026-11-20T12:00:00.000Z');
      assert.equal(manualSnapshot.items[0].name, 'Parchee November');

      const recentPayEntry = customer.ledger.find((e) => e.id === 'tx_recent_pay')!;
      const recentPaySnapshot = buildBillSnapshotForLedgerEntry({
        bill: null,
        customer,
        entry: recentPayEntry,
        products,
      });
      assert.equal(recentPaySnapshot.receiptKind, 'payment');
      assert.equal(recentPaySnapshot.total, 300);
      assert.equal(recentPaySnapshot.items[0].name, 'December cash recovery');
      const recentPayCtx = resolveReceiptBalanceContext(customer, recentPaySnapshot);
      assert.equal(recentPayCtx.previousBalance, 2140);
      assert.equal(recentPayCtx.balanceAfterTransaction, 1840);
      assert.equal(recentPayCtx.isLatestEntry, true);

      // Verify PDF receipt generation works cleanly on historical snapshot
      const pdfBlob = createReceiptPdfBlob({
        dataUrl: SAMPLE_JPEG_DATA_URL,
        mimeType: 'image/jpeg',
        width: 760,
        height: 900,
      });
      assert.equal(pdfBlob.type, 'application/pdf');
      const pdfHead = Buffer.from(await pdfBlob.slice(0, 5).arrayBuffer()).toString('ascii');
      assert.equal(pdfHead, '%PDF-');

      // 4. Edit VERY OLD 2024 legacy transaction from 1200 -> 1000 & confirm isolation + accurate balance
      const editOldRes = applyEditedInvoiceUpdate({
        customers: [customer],
        bills: [oldBill],
        products,
        customerId: 'c_hist',
        entryId: 'tx_very_old_legacy',
        editedLines: [
          {
            lineId: createInvoiceLineId(),
            name: 'Old 2024 Atta Sack',
            type: 'packed',
            qty: 1,
            unit: 'pc',
            rate: 1000,
          },
        ],
        nextDateIso: '2024-03-15T09:00:00.000Z',
        nextNote: 'Old 2024 register corrected',
      });
      assert.equal(editOldRes.ok, true);
      assert.equal(editOldRes.difference, -200);
      assert.equal(editOldRes.updatedCustomer?.balance, 1640); // 1840 - 200
      // Unrelated recent transactions stay untouched
      assert.equal(editOldRes.updatedCustomer?.ledger.find((e) => e.id === 'tx_recent_pay')?.amount, 300);
      assert.equal(editOldRes.updatedCustomer?.ledger.find((e) => e.id === 'tx_recent_manual')?.amount, 500);

      // 5. Edit recent payment 300 -> 450 -> net balance drops 150 (1640 -> 1490)
      const editRecentPay = updateCustomerLedgerEntry(
        editOldRes.updatedCustomer!.ledger,
        'tx_recent_pay',
        { amount: 450, note: 'December cash recovery updated' }
      );
      assert.equal(editRecentPay.found, true);
      assert.equal(editRecentPay.accounting.netBalance, 1490);

      // 6. Delete historical Manual Udhar (500) -> net balance becomes 990; Records summary matches
      const afterDel = deleteCustomerLedgerEntry(editRecentPay.nextLedger, 'tx_recent_manual');
      assert.equal(afterDel.found, true);
      assert.equal(afterDel.accounting.netBalance, 990);
      const updatedCust: Customer = {
        ...editOldRes.updatedCustomer!,
        balance: afterDel.accounting.netBalance,
        ledger: afterDel.nextLedger,
      };
      const records = computeRecordsSummary([oldBill], [updatedCust], 'all');
      assert.equal(records.totalOutstandingUdhar, 990);
      assert.equal(records.totalDigitalSales, 640);
      assert.equal(records.cashOnlineCollected, 200 + 450);
    });

    await test('SplashLogo renders exact Arabic Durood with complete diacritics in upper empty area without altering logo, title, background, or duration', async () => {
      const splashSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/SplashLogo.tsx'),
        'utf8'
      );
      const cssSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/index.css'),
        'utf8'
      );

      const expectedDurood = 'صَلَّى اللَّهُ عَلَيْهِ وَآلِهِ وَسَلَّمَ';
      assert.ok(
        splashSrc.includes(`SPLASH_DUROOD_TEXT = '${expectedDurood}'`),
        'Exact Durood text with all diacritical marks must be present'
      );

      // Verify all diacritical code points (Fatha/Zabar, Kasra/Zer, Damma/Pesh, Shadda, Sukun, Maddah) are intact
      const cps = [...expectedDurood].map((c) => c.codePointAt(0));
      assert.equal(cps.length, 41);
      assert.ok(cps.includes(0x064e)); // Fatha / Zabar
      assert.ok(cps.includes(0x0650)); // Kasra / Zer
      assert.ok(cps.includes(0x064f)); // Damma / Pesh
      assert.ok(cps.includes(0x0651)); // Shadda
      assert.ok(cps.includes(0x0652)); // Sukun
      assert.ok(cps.includes(0x0622)); // Alif Maddah

      // Verify RTL rendering, non-wrapping single-line sizing, non-clipped diacritic vertical space, and upper placement
      assert.ok(splashSrc.includes('dir="rtl"'));
      assert.ok(splashSrc.includes('lang="ar"'));
      assert.ok(splashSrc.includes('whitespace-nowrap'));
      assert.ok(splashSrc.includes('overflow-visible'));
      assert.ok(splashSrc.includes('leading-[2.1]'));
      assert.ok(splashSrc.includes('bottom-[calc(50%+86px)]'));
      assert.ok(splashSrc.includes('font-arabic-durood'));
      assert.ok(cssSrc.includes('.font-arabic-durood'));
      assert.ok(cssSrc.includes('letter-spacing: 0;'));
      assert.ok(cssSrc.includes('"mark" 1, "mkmk" 1'));

      // Verify existing splash screen background, logo, title, subtitle, and duration remain unchanged
      assert.ok(splashSrc.includes('bg-emerald-700 flex flex-col items-center justify-center p-6'));
      assert.ok(splashSrc.includes('prefersReducedMotion ? 450 : 1500'));
      assert.ok(splashSrc.includes('w-24 h-24 rounded-3xl'));
      assert.ok(splashSrc.includes('>KhataPOS</h1>'));
      assert.ok(splashSrc.includes("Smart Shop Billing & Digital Khata"));
    });

    await test('Theme Manager resolves Light, Dark, and Default (System) dynamically, persists preferences, and updates DOM cleanly', async () => {
      assert.equal(normalizeAppTheme('light'), 'light');
      assert.equal(normalizeAppTheme('dark'), 'dark');
      assert.equal(normalizeAppTheme('system'), 'system');
      assert.equal(normalizeAppTheme('invalid-theme'), 'system');
      assert.equal(normalizeAppTheme(undefined), 'system');

      assert.equal(resolveEffectiveTheme('light', true), 'light');
      assert.equal(resolveEffectiveTheme('light', false), 'light');
      assert.equal(resolveEffectiveTheme('dark', true), 'dark');
      assert.equal(resolveEffectiveTheme('dark', false), 'dark');
      assert.equal(resolveEffectiveTheme('system', false), 'light');
      assert.equal(resolveEffectiveTheme('system', true), 'dark');

      const empty = createEmptyStoreState();
      assert.equal(empty.theme, 'system');
      assert.equal(empty.appearanceDensity, 'comfortable');

      const normalizedDarkCompact = normalizeKiranaState({
        ...empty,
        theme: 'dark',
        appearanceDensity: 'compact',
        shopName: 'Al-Madina General Store',
      });
      assert.equal(normalizedDarkCompact.theme, 'dark');
      assert.equal(normalizedDarkCompact.appearanceDensity, 'compact');
      assert.equal(normalizedDarkCompact.shopName, 'Al-Madina General Store');

      const normalizedFallback = normalizeKiranaState({
        ...empty,
        theme: 'sepia' as unknown as 'system',
        appearanceDensity: 'ultra' as unknown as 'compact',
      });
      assert.equal(normalizedFallback.theme, 'system');
      assert.equal(normalizedFallback.appearanceDensity, 'comfortable');

      // Simulated browser localStorage + document + matchMedia environment for DOM/listener checks
      const g = globalThis as Record<string, unknown>;
      const prevWindow = g.window;
      const prevDocument = g.document;
      const prevLocalStorage = g.localStorage;

      const storeMap = new Map<string, string>();
      const classSet = new Set<string>();
      const dataset: Record<string, string> = {};
      const style: Record<string, string> = {};
      let themeMetaContent = '#059669';
      let currentSystemDark = false;
      const listeners = new Set<(e: MediaQueryListEvent) => void>();

      g.localStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      };
      g.document = {
        documentElement: {
          classList: {
            toggle: (cls: string, force?: boolean) => {
              const next = typeof force === 'boolean' ? force : !classSet.has(cls);
              if (next) classSet.add(cls);
              else classSet.delete(cls);
              return next;
            },
          },
          dataset,
          style,
        },
        querySelector: (selector: string) =>
          selector === 'meta[name="theme-color"]'
            ? {
                setAttribute: (attr: string, val: string) => {
                  if (attr === 'content') themeMetaContent = val;
                },
              }
            : null,
      };
      g.window = {
        matchMedia: () => ({
          get matches() {
            return currentSystemDark;
          },
          addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
            listeners.add(cb);
          },
          removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
            listeners.delete(cb);
          },
        }),
      };

      try {
        // Default stored value before saving
        assert.equal(readStoredThemePreference(), 'system');

        saveStoredThemePreference('dark');
        assert.equal(storeMap.get(THEME_PREFERENCE_STORAGE_KEY), 'dark');
        assert.equal(readStoredThemePreference(), 'dark');

        assert.equal(applyThemeToDocument('dark'), 'dark');
        assert.equal(classSet.has('dark'), true);
        assert.equal(dataset.theme, 'dark');
        assert.equal(dataset.themePreference, 'dark');
        assert.equal(style.colorScheme, 'dark');
        assert.equal(themeMetaContent, '#0b1117');

        assert.equal(applyThemeToDocument('light'), 'light');
        assert.equal(classSet.has('dark'), false);
        assert.equal(dataset.theme, 'light');
        assert.equal(themeMetaContent, '#059669');

        // System mode tracks live OS switches
        let observedSystemDark: boolean | null = null;
        const unsub = subscribeToSystemThemeChange((prefersDark) => {
          observedSystemDark = prefersDark;
          applyThemeToDocument('system', prefersDark);
        });

        currentSystemDark = true;
        for (const cb of listeners) {
          cb({ matches: true } as MediaQueryListEvent);
        }
        assert.equal(observedSystemDark, true);
        assert.equal(classSet.has('dark'), true);
        assert.equal(dataset.themePreference, 'system');

        currentSystemDark = false;
        for (const cb of listeners) {
          cb({ matches: false } as MediaQueryListEvent);
        }
        assert.equal(observedSystemDark, false);
        assert.equal(classSet.has('dark'), false);

        unsub();
        assert.equal(listeners.size, 0);
      } finally {
        if (prevWindow === undefined) delete g.window;
        else g.window = prevWindow;
        if (prevDocument === undefined) delete g.document;
        else g.document = prevDocument;
        if (prevLocalStorage === undefined) delete g.localStorage;
        else g.localStorage = prevLocalStorage;
      }
    });

    await test('Display Density, Theme Settings (replacing Install App button), and Dark Mode classes are wired consistently across all views & modals', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      const cssSrc = readSrc('src/index.css');
      assert.ok(cssSrc.includes('@custom-variant dark (&:where(.dark, .dark *));'));
      assert.ok(cssSrc.includes('html.dark'));

      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      // Install App button completely removed from SettingsView
      assert.equal(settingsSrc.includes('PWAInstallButton'), false);
      assert.equal(settingsSrc.includes('<PWAInstallButton'), false);
      // Shop name settings + Preview Launch Logo preserved alongside new Theme buttons
      assert.ok(settingsSrc.includes('Store Name &amp; Theme'));
      assert.ok(settingsSrc.includes('Preview Launch Logo'));
      assert.ok(settingsSrc.includes('Save Shop Name'));
      assert.ok(settingsSrc.includes("id: 'light'") && settingsSrc.includes("label: 'Light'"));
      assert.ok(settingsSrc.includes("id: 'dark'") && settingsSrc.includes("label: 'Dark'"));
      assert.ok(settingsSrc.includes("id: 'system'") && settingsSrc.includes("label: 'Default (System)'"));
      assert.ok(settingsSrc.includes('Comfortable (Standard)'));
      assert.ok(settingsSrc.includes('Compact Lists'));
      assert.ok(settingsSrc.includes('<ProfitAnalysisView'));
      assert.ok(settingsSrc.includes('<BusinessHistoryView'));
      assert.ok(settingsSrc.includes('compact={isCompact}'));
      assert.ok(settingsSrc.includes('<SecuritySettingsView'));

      const appSrc = readSrc('src/App.tsx');
      assert.ok(appSrc.includes('subscribeToSystemThemeChange'));
      assert.ok(appSrc.includes('applyThemeToDocument'));
      assert.ok(appSrc.includes('dataset.density'));
      assert.ok(appSrc.includes('compact={isCompact}'));

      // Density & dark mode across primary views + all modals
      const densityComponents = [
        'src/components/CartPanel.tsx',
        'src/components/KhataView.tsx',
        'src/components/StockView.tsx',
        'src/components/RecordsView.tsx',
        'src/components/BusinessHistoryView.tsx',
        'src/components/ProfitAnalysisView.tsx',
        'src/components/SecuritySettingsView.tsx',
      ];
      for (const file of densityComponents) {
        const src = readSrc(file);
        assert.ok(src.includes('compact'), `${file} must support compact Display Density`);
        assert.ok(src.includes('dark:'), `${file} must include dark mode styling`);
      }

      const modalComponents = [
        'src/components/LooseCalculatorModal.tsx',
        'src/components/AddCustomerModal.tsx',
        'src/components/ReceiptModal.tsx',
        'src/components/RateListModal.tsx',
        'src/components/AttachmentPreviewModal.tsx',
        'src/components/PopupCalculatorModal.tsx',
        'src/components/AuthGateModal.tsx',
        'src/components/DeleteWarningModal.tsx',
        'src/components/ManualUdharModal.tsx',
        'src/components/EditInvoiceModal.tsx',
        'src/components/AppUpdateModal.tsx',
        'src/components/AccountAuthModal.tsx',
      ];
      for (const file of modalComponents) {
        const src = readSrc(file);
        assert.ok(src.includes('dark:'), `${file} must include dark mode styling`);
      }

      // Splash screen green background must stay unchanged across Light/Dark themes
      const splashSrc = readSrc('src/components/SplashLogo.tsx');
      assert.equal(splashSrc.includes('dark:'), false);
      assert.ok(splashSrc.includes('bg-emerald-700'));
    });

    await test('Auto Update never triggers when installed and latest version+build match (even with mismatched hashes or newer timestamps)', async () => {
      const apkAsset = {
        id: 9901,
        name: 'KhataPOS.apk',
        browser_download_url:
          'https://github.com/majantaho-pixel/KhataPOS/releases/download/latest-apk/KhataPOS.apk',
        size: 5_242_880,
        updated_at: '2026-12-14T20:00:00Z',
      };
      const installedV11 = {
        isNativeAndroid: true,
        nativePluginAvailable: true,
        otaSupported: true,
        packageName: 'com.khatapos.app',
        versionName: '1.0.11',
        versionCode: 11,
        lastUpdateTime: Date.parse('2026-12-14T10:00:00Z'),
        canRequestPackageInstalls: true,
        installedAssetId: null,
        nativeCompatHash: '1'.repeat(64),
        activeOtaBundleHash: 'a'.repeat(64),
      };
      const manifestV11 = {
        schemaVersion: 1,
        versionName: '1.0.11',
        buildNumber: 11,
        minNativeVersionCode: 1,
        nativeCompatHash: '2'.repeat(64),
        bundleHash: 'b'.repeat(64),
        publishedAt: '2026-12-14T20:00:00Z',
        totalBytes: 5_242_880,
        rawBaseUrl: 'https://raw.githubusercontent.com/majantaho-pixel/KhataPOS/ota-live',
        files: [{ path: 'index.html', sha256: 'c'.repeat(64), size: 1024 }],
      };

      // 1. Exact version + build match (1.0.11 Build 11 == 1.0.11 Build 11): MUST NOT trigger update even with mismatched hashes
      const identicalOtaCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedV11,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.11',
          body: 'Build `11`',
          assets: [apkAsset],
        },
        otaManifest: manifestV11,
      });
      assert.equal(identicalOtaCheck.updateAvailable, false);
      assert.equal(identicalOtaCheck.updateKind, 'none');
      assert.equal(identicalOtaCheck.reason, 'App is already up to date.');

      // 2. Fallback path without OTA manifest & without buildNumber in release: identical semver MUST NOT fall through to timestamp
      const identicalLegacyCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: {
          ...installedV11,
          otaSupported: false,
          versionCode: 0,
        },
        release: {
          tag_name: 'v1.0.11',
          name: 'KhataPOS v1.0.11',
          published_at: '2026-12-14T20:00:00Z',
          assets: [apkAsset],
        },
      });
      assert.equal(identicalLegacyCheck.updateAvailable, false);
      assert.equal(identicalLegacyCheck.updateKind, 'none');

      // 3. Genuinely newer release (v1.0.12 Build 12) STILL triggers update normally
      const newerOtaCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedV11,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.12',
          body: 'Build `12`',
          assets: [apkAsset],
        },
        otaManifest: {
          ...manifestV11,
          versionName: '1.0.12',
          buildNumber: 12,
          nativeCompatHash: installedV11.nativeCompatHash,
        },
      });
      assert.equal(newerOtaCheck.updateAvailable, true);
      assert.equal(newerOtaCheck.updateKind, 'ota_delta');

      const newerNativeCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: installedV11,
        release: {
          tag_name: 'latest-apk',
          name: 'KhataPOS Android APK v1.0.12',
          body: 'Build `12`',
          assets: [apkAsset],
        },
        otaManifest: {
          ...manifestV11,
          versionName: '1.0.12',
          buildNumber: 12,
        },
      });
      assert.equal(newerNativeCheck.updateAvailable, true);
      assert.equal(newerNativeCheck.updateKind, 'native_apk');

      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/AppUpdateModal.tsx'),
        'utf8'
      );
      assert.ok(modalSrc.includes("You&apos;re using the latest version."));
      assert.ok(modalSrc.includes("!targetResult.updateAvailable || targetResult.updateKind === 'none'"));
    });

    await test('All four search bars provide a conditional clear (×) button with focus retention and auto-clear on result selection', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      // 1. Billing / POS search bar (reused via BillingProductList)
      const appSrc = readSrc('src/App.tsx');
      const billingListSrc = readSrc('src/components/BillingProductList.tsx');
      assert.ok(appSrc.includes('posSearchInputRef'));
      assert.ok(billingListSrc.includes('search.length > 0'));
      assert.ok(billingListSrc.includes('resolvedSearchRef.current?.focus()'));
      assert.ok(appSrc.includes("if (posSearch) setPosSearch('')"));

      // 2. Khata search bar (reused via KhataCustomerList)
      const khataSrc = readSrc('src/components/KhataView.tsx');
      const khataListSrc = readSrc('src/components/KhataCustomerList.tsx');
      assert.ok(khataListSrc.includes('searchInputRef'));
      assert.ok(khataListSrc.includes('search.length > 0'));
      assert.ok(khataListSrc.includes('searchInputRef.current?.focus()'));
      assert.ok(khataSrc.includes("if (search) setSearch('')"));

      // 3. Stock search bar
      const stockSrc = readSrc('src/components/StockView.tsx');
      assert.ok(stockSrc.includes('searchInputRef'));
      assert.ok(stockSrc.includes('search.length > 0'));
      assert.ok(stockSrc.includes('searchInputRef.current?.focus()'));
      assert.ok(stockSrc.includes("if (search) setSearch('')"));

      // 4. Records & Business History search bar
      const histSrc = readSrc('src/components/BusinessHistoryView.tsx');
      assert.ok(histSrc.includes('searchInputRef'));
      assert.ok(histSrc.includes('searchQuery.length > 0'));
      assert.ok(histSrc.includes('searchInputRef.current?.focus()'));
      assert.ok(histSrc.includes("if (searchQuery) setSearchQuery('')"));
    });

    await test('Automatic launch backup executes strictly once per launch, preserves existing backups, verifies SHA-256, and keeps manual backup/restore intact', async () => {
      const sampleDate = new Date(2026, 11, 14, 21, 30, 5);
      const autoFile1 = formatBackupTimestampFilename(sampleDate, 'auto_launch');
      assert.equal(autoFile1, 'KhataPOS_AutoBackup_2026-12-14_21-30-05.json');
      const autoFile2 = formatBackupTimestampFilename(
        sampleDate,
        'auto_launch',
        new Set([autoFile1])
      );
      assert.equal(autoFile2, 'KhataPOS_AutoBackup_2026-12-14_21-30-05_02.json');
      assert.equal(classifyBackupFilename(autoFile1), 'auto');

      const baseState = createEmptyStoreState();
      const storeState = {
        ...baseState,
        shopName: 'Madina Traders',
        products: [
          { id: 'p_auto', name: 'Basmati', type: 'loose' as const, price: 320, costPrice: 280, stock: 25, lowLimit: 5 },
        ],
      };
      const { envelope, jsonContent } = await buildCompleteBackupEnvelope({
        state: storeState,
        attachments: [],
        appVersion: '1.0.11',
        kind: 'auto_launch',
        now: sampleDate,
      });
      assert.equal(envelope.backupKind, 'auto_launch');
      const parsed = await parseAndVerifyBackupPayload(jsonContent);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.backupKind, 'auto_launch');
        assert.equal(parsed.state.products.length, 1);
      }

      // Launch singleton guard guarantees at most 1 backup per genuine app launch
      resetAutoBackupLaunchGuardForTests();
      let execCount = 0;
      const runTask = async () => {
        execCount += 1;
        return { saved: true, location: 'indexeddb' as const, fileName: autoFile1 };
      };
      const [r1, r2, r3] = await Promise.all([
        runOncePerLaunchAutoBackup(runTask),
        runOncePerLaunchAutoBackup(runTask),
        runOncePerLaunchAutoBackup(runTask),
      ]);
      assert.equal(execCount, 1);
      assert.equal(r1?.saved, true);
      assert.equal(r2?.fileName, autoFile1);
      assert.equal(r3?.fileName, autoFile1);

      // Next app launch executes cleanly again without overwriting
      resetAutoBackupLaunchGuardForTests();
      const rNext = await runOncePerLaunchAutoBackup(runTask);
      assert.equal(execCount, 2);
      assert.equal(rNext?.saved, true);

      // Verify Android native atomic bridge, SettingsView UI preservation, and App launch wiring
      const pluginSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'android/app/src/main/java/com/khatapos/app/ReceiptBridgePlugin.java'),
        'utf8'
      );
      assert.ok(pluginSrc.includes('public void saveAutoBackup'));
      assert.ok(pluginSrc.includes('.getFD().sync()'));
      assert.ok(pluginSrc.includes('tmpFile.renameTo(targetFile)'));

      const settingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
        'utf8'
      );
      assert.ok(settingsSrc.includes('Backup Now'));
      assert.ok(settingsSrc.includes('Import Backup File...'));
      assert.ok(settingsSrc.includes('Auto Backup'));

      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      assert.ok(appSrc.includes('runOncePerLaunchAutoBackup'));
      assert.ok(appSrc.includes("showToast('Auto-backup saved')"));
    });

    await test('Khata Screen uses exact Red/Green palette (#FEF1F2, #D94350, #F0F9F3, #43B879) scoped strictly to the Khata Screen', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const khataSrc = readSrc('src/components/KhataView.tsx');
      const khataListSrc = readSrc('src/components/KhataCustomerList.tsx');
      const appSrc = readSrc('src/App.tsx');

      // Total Market Udhar Card & customer list colors + layout + larger figure sizes
      assert.ok(khataSrc.includes('bg-[#FEF1F2]'));
      assert.ok(khataSrc.includes('text-[#D94350]'));
      assert.ok(khataSrc.includes('bg-[#D94350]'));
      assert.ok(khataSrc.includes('text-3xl sm:text-4xl'));
      assert.ok(khataListSrc.includes('text-lg font-extrabold tabular-nums ${khataListBalanceToneClass'));
      assert.ok(khataSrc.includes('text-[#43B879]'));
      assert.ok(khataListSrc.includes('text-[#43B879]'));
      assert.ok(khataListSrc.includes('text-[#D94350]'));
      assert.ok(khataListSrc.includes('khataListBalanceToneClass'));
      // Existing customer ledger modal balanceToneClass untouched
      assert.ok(khataSrc.includes("if (status === 'DEBIT') return 'text-rose-600 dark:text-rose-400';"));

      // Navigation bar & header Online Status Badge MUST consume unified theme tokens (no hardcoded green override on Khata tab)
      assert.equal(appSrc.includes('isKhataActive'), false);
      assert.equal(appSrc.includes('khata-nav-bubble-khata'), false);
      assert.equal(appSrc.includes('bg-[#F0F9F3]'), false);
      assert.equal(appSrc.includes('text-[#43B879]'), false);
      assert.ok(appSrc.includes("'khata-text-accent'"));
      assert.ok(appSrc.includes("'khata-badge-accent'"));

      // Unrelated screens must NOT contain the Khata-specific hex overrides
      for (const other of [
        'src/components/StockView.tsx',
        'src/components/RecordsView.tsx',
        'src/components/SettingsView.tsx',
        'src/components/CartPanel.tsx',
      ]) {
        const src = readSrc(other);
        assert.equal(src.includes('#D94350'), false, `${other} should remain untouched`);
        assert.equal(src.includes('#F4515D'), false, `${other} should remain untouched`);
        assert.equal(src.includes('#FEF1F2'), false, `${other} should remain untouched`);
        assert.equal(src.includes('#F0F9F3'), false, `${other} should remain untouched`);
      }
    });

    await test('Universal Click Feedback targets interactive elements cleanly, defaults Click Sound ON, persists toggle across launches, and works offline', async () => {
      const storageBacking = new Map<string, string>();
      const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
      (globalThis as { localStorage: Storage }).localStorage = {
        get length() {
          return storageBacking.size;
        },
        clear: () => storageBacking.clear(),
        getItem: (k: string) => (storageBacking.has(k) ? storageBacking.get(k)! : null),
        key: (i: number) => Array.from(storageBacking.keys())[i] ?? null,
        removeItem: (k: string) => {
          storageBacking.delete(k);
        },
        setItem: (k: string, v: string) => {
          storageBacking.set(k, String(v));
        },
      };

      try {
        resetClickFeedbackCacheForTests();
        // Default state must be ON
        assert.equal(readStoredClickSoundEnabled(), true);
        assert.equal(isClickSoundEnabledSync(), true);

        // Toggling OFF updates immediate sync state & persists cleanly
        assert.equal(saveStoredClickSoundEnabled(false), false);
        assert.equal(storageBacking.get(CLICK_SOUND_STORAGE_KEY), 'false');
        assert.equal(isClickSoundEnabledSync(), false);

        // Simulated restart reads persisted OFF value
        resetClickFeedbackCacheForTests();
        assert.equal(readStoredClickSoundEnabled(), false);

        // Toggling ON persists & updates immediately
        assert.equal(saveStoredClickSoundEnabled(true), true);
        assert.equal(storageBacking.get(CLICK_SOUND_STORAGE_KEY), 'true');
        assert.equal(isClickSoundEnabledSync(), true);

        // Invalid stored strings fall back safely to ON
        storageBacking.set(CLICK_SOUND_STORAGE_KEY, 'corrupted-value');
        resetClickFeedbackCacheForTests();
        assert.equal(readStoredClickSoundEnabled(), true);
      } finally {
        if (prevStorage === undefined) {
          delete (globalThis as { localStorage?: Storage }).localStorage;
        } else {
          (globalThis as { localStorage: Storage }).localStorage = prevStorage;
        }
        resetClickFeedbackCacheForTests();
      }

      // Interactive target resolution & exclusions
      const createMockEl = (opts: {
        interactive?: boolean;
        disabled?: boolean;
        ariaDisabled?: boolean;
        noRipple?: boolean;
        rect?: { width: number; height: number; left: number; top: number };
      }) => {
        const el: Record<string, unknown> = {
          hasAttribute: (name: string) => (name === 'disabled' ? Boolean(opts.disabled) : false),
          getAttribute: (name: string) => {
            if (name === 'aria-disabled') return opts.ariaDisabled ? 'true' : null;
            if (name === 'data-no-ripple') return opts.noRipple ? 'true' : null;
            return null;
          },
          disabled: Boolean(opts.disabled),
          getBoundingClientRect: () =>
            opts.rect || { width: 120, height: 44, left: 10, top: 20 },
        };
        el.closest = (selector: string) => {
          if (selector === '[data-no-ripple="true"]') return opts.noRipple ? ({} as Element) : null;
          return opts.interactive ? (el as unknown as Element) : null;
        };
        return el;
      };
      const btnEl = createMockEl({ interactive: true });
      assert.equal(findInteractiveFeedbackTarget(btnEl as unknown as EventTarget, { width: 400, height: 800 }), btnEl);

      const nonInteractive = createMockEl({ interactive: false });
      assert.equal(findInteractiveFeedbackTarget(nonInteractive as unknown as EventTarget, { width: 400, height: 800 }), null);

      const disabledBtn = createMockEl({ interactive: true, disabled: true });
      assert.equal(findInteractiveFeedbackTarget(disabledBtn as unknown as EventTarget, { width: 400, height: 800 }), null);

      const fullScreenOverlay = createMockEl({
        interactive: true,
        rect: { width: 400, height: 800, left: 0, top: 0 },
      });
      assert.equal(
        findInteractiveFeedbackTarget(fullScreenOverlay as unknown as EventTarget, { width: 400, height: 800 }),
        null
      );

      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const clickSrc = readSrc('src/utils/clickFeedback.ts');
      const cssSrc = readSrc('src/index.css');
      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      const appSrc = readSrc('src/App.tsx');

      assert.equal(clickSrc.includes('http://'), false);
      assert.equal(clickSrc.includes('https://'), false);
      assert.ok(clickSrc.includes('AudioContext'));
      assert.ok(cssSrc.includes('.khata-ripple-host'));
      assert.ok(cssSrc.includes('.khata-ripple-wave'));
      assert.ok(cssSrc.includes('@keyframes khata-ripple-expand'));
      assert.ok(settingsSrc.includes('Click Sound'));
      assert.ok(settingsSrc.includes('Play a subtle sound whenever an interactive element is tapped.'));
      assert.ok(settingsSrc.includes('aria-label="Click Sound"'));
      assert.ok(settingsSrc.includes('data-skip-global-click-sound="true"'));
      assert.ok(appSrc.includes('initUniversalClickFeedback'));
      assert.ok(appSrc.includes('clickSoundEnabled={clickSoundEnabled}'));
    });

    await test('Auto Update strict versionCode validation, manual Update Now trigger, cache reuse, and TEST A-G lifecycle hold cleanly', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const apkAsset16 = {
        id: 16001,
        name: 'KhataPOS.apk',
        browser_download_url:
          'https://github.com/majantaho-pixel/KhataPOS/releases/download/latest-apk/KhataPOS.apk',
        size: 5_400_000,
        updated_at: '2026-12-16T12:00:00Z',
        digest: `sha256:${'f'.repeat(64)}`,
      };
      const makeInstalled = (versionCode: number, extra: Record<string, unknown> = {}) => ({
        isNativeAndroid: true,
        nativePluginAvailable: true,
        otaSupported: true,
        packageName: 'com.khatapos.app',
        versionName: `1.0.${versionCode}`,
        versionCode,
        lastUpdateTime: Date.parse('2026-12-15T10:00:00Z'),
        canRequestPackageInstalls: true,
        installedAssetId: null,
        nativeCompatHash: '1'.repeat(64),
        activeOtaVersionName: null,
        activeOtaBuildNumber: null,
        activeOtaBundleHash: null,
        ...extra,
      });
      const release16 = {
        tag_name: 'latest-apk',
        name: 'KhataPOS Android APK v1.0.16',
        body: `Version: \`v1.0.16\` (Build \`16\`)\nAPK SHA-256: \`${'f'.repeat(64)}\``,
        assets: [apkAsset16],
      };
      const manifest16 = {
        schemaVersion: 1,
        versionName: '1.0.16',
        buildNumber: 16,
        minNativeVersionCode: 1,
        nativeCompatHash: '2'.repeat(64), // native changed -> native_apk
        bundleHash: 'b'.repeat(64),
        publishedAt: '2026-12-16T12:00:00Z',
        totalBytes: 5_400_000,
        rawBaseUrl: 'https://raw.githubusercontent.com/majantaho-pixel/KhataPOS/ota-live',
        files: [{ path: 'index.html', sha256: 'c'.repeat(64), size: 1024 }],
      };

      // TEST A: Installed Build 15, Latest Build 16 -> Update Available, uses real Android versionCode 15
      const testA = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: makeInstalled(15),
        release: release16,
        otaManifest: manifest16,
      });
      assert.equal(testA.updateAvailable, true);
      assert.equal(testA.updateKind, 'native_apk');
      assert.equal(testA.installedVersionCode, 15);
      assert.equal(testA.latestVersionCode, 16);
      assert.equal(testA.currentVersionLabel, 'v1.0.15 (Build 15)');
      assert.equal(testA.latestVersionLabel, 'v1.0.16 (Build 16)');
      assert.equal(testA.apkSha256, 'f'.repeat(64));

      // Root-cause regression check: activeOtaBuildNumber=16 on APK versionCode=15 MUST NOT hide APK 16
      const otaMaskCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: makeInstalled(15, {
          activeOtaVersionName: '1.0.16',
          activeOtaBuildNumber: 16,
          activeOtaBundleHash: 'b'.repeat(64),
        }),
        release: release16,
        otaManifest: manifest16,
      });
      assert.equal(otaMaskCheck.updateAvailable, true);
      assert.equal(otaMaskCheck.updateKind, 'native_apk');
      assert.equal(otaMaskCheck.currentVersionLabel, 'v1.0.15 (Build 15)');

      // Root-cause regression check: stale CDN-cached otaManifest (Build 15) MUST NOT hide Release Build 16
      const staleOtaManifest15 = { ...manifest16, versionName: '1.0.15', buildNumber: 15 };
      const staleOtaCheck = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: makeInstalled(15),
        release: release16,
        otaManifest: staleOtaManifest15,
      });
      assert.equal(staleOtaCheck.updateAvailable, true);
      assert.equal(staleOtaCheck.updateKind, 'native_apk');
      assert.equal(staleOtaCheck.latestVersionCode, 16);

      // TEST B & G: Installed Build 16, Latest Build 16 -> Already Up to Date, zero downloads
      const testB = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: makeInstalled(16, { nativeCompatHash: '2'.repeat(64) }),
        release: release16,
        otaManifest: manifest16,
      });
      assert.equal(testB.updateAvailable, false);
      assert.equal(testB.updateKind, 'none');
      assert.equal(testB.isInstalledNewer, false);
      assert.equal(testB.reason, 'App is already up to date.');

      // Strict version comparison: Installed Build 17, Latest Build 16 -> Installed newer, refuse downgrade
      const installedNewer = evaluateUpdateStatus({
        repo: 'majantaho-pixel/KhataPOS',
        installed: makeInstalled(17),
        release: release16,
        otaManifest: manifest16,
      });
      assert.equal(installedNewer.updateAvailable, false);
      assert.equal(installedNewer.updateKind, 'none');
      assert.equal(installedNewer.isInstalledNewer, true);
      assert.equal(installedNewer.reason, 'Installed version is newer than the published version.');

      // Verify App.tsx launch check NEVER downloads APK or background bundles automatically
      const appSrc = readSrc('src/App.tsx');
      assert.equal(appSrc.includes('startNativeOtaDeltaUpdate('), false);
      assert.ok(appSrc.includes('setAutoUpdateLaunchResult(result)'));

      // Verify AppUpdateModal.tsx NEVER auto-downloads on mount or Check Again, shows Update Now, Done closes only
      const modalSrc = readSrc('src/components/AppUpdateModal.tsx');
      assert.ok(modalSrc.includes('Update Now'));
      assert.ok(modalSrc.includes('New Update Available'));
      assert.ok(modalSrc.includes("You&apos;re using the latest version.") || modalSrc.includes("You're using the latest version."));
      assert.ok(modalSrc.includes('Installed version is newer than the published version.'));
      assert.ok(modalSrc.includes('Unable to check for updates. Please try again.'));
      assert.ok(modalSrc.includes('checkInProgressRef'));
      assert.ok(modalSrc.includes('downloadActionLockRef'));

      // Verify native Android APK verification, cache reuse, signature check, and data preservation
      const javaSrc = readSrc('android/app/src/main/java/com/khatapos/app/AppUpdaterPlugin.java');
      assert.ok(javaSrc.includes('KEY_CACHED_VERSION_CODE'));
      assert.ok(javaSrc.includes('KEY_CACHED_APK_SHA256'));
      assert.ok(javaSrc.includes('findAndValidateCachedApk'));
      assert.ok(javaSrc.includes('Incompatible APK signature'));
      assert.ok(javaSrc.includes('Download failed. Please try again.'));
      assert.ok(javaSrc.includes('expectedVersionCode'));
      assert.ok(javaSrc.includes('expectedSha256'));
    });

    await test('Multi-Theme Color System preserves Emerald default, switches all 6 new palettes live, syncs Android system bars, and wires Floating Pill Navigation', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      // 1. All 7 presets (Default Emerald + 6 palettes) exist with exact anchor colors
      const ids = COLOR_THEME_PRESETS.map((p) => p.id);
      assert.deepEqual(ids, ['default', 'blue', 'violet', 'gold', 'turquoise', 'midnight', 'cream']);
      assert.equal(getColorThemePreset('turquoise').anchorHex, '#46F0D2');
      assert.equal(getColorThemePreset('midnight').anchorHex, '#131321');
      assert.equal(getColorThemePreset('midnight').inherentlyDark, false);
      assert.equal(getColorThemePreset('cream').anchorHex, '#FBE2B4');

      // Normalization & Light/Dark resolution for all themes including Midnight
      assert.equal(normalizeAppColorTheme('unknown-palette'), 'default');
      assert.equal(normalizeAppColorTheme('violet'), 'violet');
      assert.equal(resolveEffectiveTheme('light', false, 'midnight'), 'light');
      assert.equal(resolveEffectiveTheme('dark', false, 'midnight'), 'dark');
      assert.equal(resolveEffectiveTheme('system', true, 'midnight'), 'dark');
      assert.equal(resolveEffectiveTheme('system', false, 'midnight'), 'light');
      assert.equal(resolveEffectiveTheme('light', false, 'cream'), 'light');

      // State normalization keeps default green for existing/unset stores and preserves chosen palette
      const empty = createEmptyStoreState();
      const unsetColorState = normalizeKiranaState({ ...empty, colorTheme: undefined });
      assert.equal(unsetColorState.colorTheme, 'default');
      const violetState = normalizeKiranaState({ ...empty, colorTheme: 'violet' });
      assert.equal(violetState.colorTheme, 'violet');

      // Simulated browser DOM + localStorage + native Capacitor bridge call
      const g = globalThis as Record<string, unknown>;
      const prevWindow = g.window;
      const prevDocument = g.document;
      const prevLocalStorage = g.localStorage;

      const storeMap = new Map<string, string>();
      const classSet = new Set<string>();
      const dataset: Record<string, string> = {};
      const style: Record<string, string> = {};
      let themeMetaContent = '';
      const bridgeCalls: Array<Record<string, unknown>> = [];

      g.localStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      };
      g.document = {
        documentElement: {
          classList: {
            toggle: (cls: string, force?: boolean) => {
              const next = typeof force === 'boolean' ? force : !classSet.has(cls);
              if (next) classSet.add(cls);
              else classSet.delete(cls);
              return next;
            },
          },
          dataset,
          style,
        },
        querySelector: (selector: string) =>
          selector === 'meta[name="theme-color"]'
            ? {
                setAttribute: (attr: string, val: string) => {
                  if (attr === 'content') themeMetaContent = val;
                },
              }
            : null,
      };
      g.window = {
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: {
            ReceiptBridge: {
              setSystemBarTheme: async (opts: Record<string, unknown>) => {
                bridgeCalls.push(opts);
                return { applied: true };
              },
            },
          },
        },
      };

      try {
        assert.equal(readStoredColorThemePreference(), 'default');
        saveStoredColorThemePreference('turquoise');
        assert.equal(storeMap.get(COLOR_THEME_STORAGE_KEY), 'turquoise');
        assert.equal(readStoredColorThemePreference(), 'turquoise');

        assert.equal(applyThemeToDocument('light', false, 'turquoise'), 'light');
        assert.equal(dataset.colorTheme, 'turquoise');
        assert.equal(classSet.has('dark'), false);
        assert.equal(themeMetaContent, getColorThemePreset('turquoise').lightThemeColor);

        // Midnight follows Light vs Dark mode cleanly and updates system bar contrast immediately
        assert.equal(applyThemeToDocument('light', false, 'midnight'), 'light');
        assert.equal(dataset.colorTheme, 'midnight');
        assert.equal(dataset.theme, 'light');
        assert.equal(classSet.has('dark'), false);
        assert.equal(themeMetaContent, '#4f46e5');
        assert.equal(applyThemeToDocument('dark', false, 'midnight'), 'dark');
        assert.equal(dataset.colorTheme, 'midnight');
        assert.equal(dataset.theme, 'dark');
        assert.equal(classSet.has('dark'), true);
        assert.equal(themeMetaContent, '#131321');
        assert.equal(bridgeCalls.length, 3);
        assert.equal(bridgeCalls[0].colorTheme, 'turquoise');
        assert.equal(bridgeCalls[0].lightNavIcons, true);
        assert.equal(bridgeCalls[1].colorTheme, 'midnight');
        assert.equal(bridgeCalls[1].statusBarColor, '#3730a3');
        assert.equal(bridgeCalls[1].navigationBarColor, '#eef2ff');
        assert.equal(bridgeCalls[1].lightNavIcons, true);
        assert.equal(bridgeCalls[2].colorTheme, 'midnight');
        assert.equal(bridgeCalls[2].statusBarColor, '#131321');
        assert.equal(bridgeCalls[2].navigationBarColor, '#131321');
        assert.equal(bridgeCalls[2].lightNavIcons, false);
      } finally {
        if (prevWindow === undefined) delete g.window;
        else g.window = prevWindow;
        if (prevDocument === undefined) delete g.document;
        else g.document = prevDocument;
        if (prevLocalStorage === undefined) delete g.localStorage;
        else g.localStorage = prevLocalStorage;
      }

      // Verify CSS theme rules, UI wiring, touch feedback tokens, and Android native Java sync
      const cssSrc = readSrc('src/index.css');
      for (const themeId of ['violet', 'blue', 'gold', 'turquoise', 'midnight', 'cream']) {
        assert.ok(cssSrc.includes(`[data-color-theme="${themeId}"]`), `index.css missing ${themeId}`);
      }
      // Verify Midnight Light Mode and Dark Mode have distinct page, card, and text CSS variables
      const midLightStart = cssSrc.indexOf(':root[data-color-theme="midnight"] {');
      const midDarkStart = cssSrc.indexOf(':root.dark[data-color-theme="midnight"] {');
      assert.ok(midLightStart > 0 && midDarkStart > midLightStart);
      const midLightBlock = cssSrc.slice(midLightStart, midDarkStart);
      const midDarkBlock = cssSrc.slice(midDarkStart, cssSrc.indexOf(':root[data-color-theme="cream"]'));
      assert.ok(midLightBlock.includes('--khata-page-bg: #eef0fa;'));
      assert.ok(midLightBlock.includes('--khata-card-bg: #ffffff;'));
      assert.ok(midLightBlock.includes('--khata-text-primary: #131321;'));
      assert.ok(midDarkBlock.includes('--khata-page-bg: #131321;'));
      assert.ok(midDarkBlock.includes('--khata-card-bg: #1b1b2f;'));
      assert.ok(midDarkBlock.includes('--khata-text-primary: #f8fafc;'));
      for (const cls of ['.khata-app-canvas', '.khata-header', '.khata-card', '.khata-nav-pill', '.khata-nav-bubble', '.khata-btn-primary']) {
        assert.ok(cssSrc.includes(cls), `index.css missing ${cls}`);
      }

      const clickSrc = readSrc('src/utils/clickFeedback.ts');
      assert.ok(clickSrc.includes('--khata-ripple-accent'));
      assert.ok(clickSrc.includes('--khata-press-accent'));

      const appSrc = readSrc('src/App.tsx');
      assert.ok(appSrc.includes('khata-nav-pill'));
      assert.ok(appSrc.includes('khata-nav-bubble'));
      assert.ok(appSrc.includes('onUpdateColorTheme'));

      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      assert.ok(settingsSrc.includes('COLOR_THEME_PRESETS'));
      assert.ok(settingsSrc.includes('Color Theme Palette'));

      const pluginSrc = readSrc('android/app/src/main/java/com/khatapos/app/ReceiptBridgePlugin.java');
      assert.ok(pluginSrc.includes('public void setSystemBarTheme'));
      assert.ok(pluginSrc.includes('public void setLauncherIcon'));
      assert.ok(pluginSrc.includes('WindowInsetsControllerCompat'));
      assert.ok(pluginSrc.includes('khatapos_theme_prefs'));
      assert.ok(pluginSrc.includes('PREF_LAUNCHER_ICON_THEME'));
      assert.ok(pluginSrc.includes('PackageManager.DONT_KILL_APP'));

      const mainActSrc = readSrc('android/app/src/main/java/com/khatapos/app/MainActivity.java');
      assert.ok(mainActSrc.includes('ReceiptBridgePlugin.applyPersistedSystemBarTheme'));
    });

    await test('App-Wide Theme Consistency & Android Launcher Icon Variants stay unified across all 5 nav tabs and all 7 palettes', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      // 1. Verify unified theme tokens & zero nav green overrides
      const cssSrc = readSrc('src/index.css');
      assert.equal(cssSrc.includes('.khata-nav-bubble-khata'), false);

      const appSrc = readSrc('src/App.tsx');
      assert.equal(appSrc.includes('isKhataActive'), false);
      assert.equal(appSrc.includes('khata-nav-bubble-khata'), false);
      // Verify syncNativeLauncherIcon is invoked inside handleUpdateColorTheme and never inside themeManager.applyThemeToDocument
      assert.ok(appSrc.includes('syncNativeLauncherIcon(cleanColorTheme)'));
      const themeMgrSrc = readSrc('src/utils/themeManager.ts');
      const applyFnBody = themeMgrSrc.slice(
        themeMgrSrc.indexOf('export function applyThemeToDocument'),
        themeMgrSrc.indexOf('export function subscribeToSystemThemeChange')
      );
      assert.equal(applyFnBody.includes('syncNativeLauncherIcon'), false);

      // 2. Verify app-wide non-semantic emerald focus/button classes were replaced with theme tokens
      const cartSrc = readSrc('src/components/CartPanel.tsx');
      assert.equal(cartSrc.includes('khata-text-accent text-emerald-700'), false);

      const histSrc = readSrc('src/components/BusinessHistoryView.tsx');
      assert.equal(histSrc.includes('focus:ring-emerald-600'), false);
      assert.ok(histSrc.includes('khata-focus'));

      const stockSrc = readSrc('src/components/StockView.tsx');
      assert.equal(stockSrc.includes('focus:ring-emerald-600'), false);
      assert.ok(stockSrc.includes('khata-option-active'));

      const profitSrc = readSrc('src/components/ProfitAnalysisView.tsx');
      assert.equal(profitSrc.includes('bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400'), false);
      assert.ok(profitSrc.includes('khata-option-active'));

      const khataSrc = readSrc('src/components/KhataView.tsx');
      assert.equal(khataSrc.includes('focus:ring-emerald-600'), false);
      assert.equal(khataSrc.includes('focus:ring-[#43B879]'), false);
      assert.equal(khataSrc.includes('bg-[#43B879]'), false);
      assert.ok(khataSrc.includes('khata-btn-primary'));
      assert.ok(khataSrc.includes('khata-btn-soft'));
      assert.ok(khataSrc.includes('khata-badge-accent'));

      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      assert.equal(settingsSrc.includes('hover:border-emerald-400'), false);

      // 3. Verify AndroidManifest themed launcher activities and all 24 themed icon XML resources exist
      const manifestSrc = readSrc('android/app/src/main/AndroidManifest.xml');
      for (const [alias, styleName] of [
        ['.MainActivityDefault', '@style/AppTheme.Launch.Default'],
        ['.MainActivityBlue', '@style/AppTheme.Launch.Blue'],
        ['.MainActivityViolet', '@style/AppTheme.Launch.Violet'],
        ['.MainActivityGold', '@style/AppTheme.Launch.Gold'],
        ['.MainActivityTurquoise', '@style/AppTheme.Launch.Turquoise'],
        ['.MainActivityMidnight', '@style/AppTheme.Launch.Midnight'],
        ['.MainActivityCream', '@style/AppTheme.Launch.Cream'],
      ]) {
        assert.ok(manifestSrc.includes(`android:name="${alias}"`), `Manifest missing ${alias}`);
        assert.ok(manifestSrc.includes(`android:theme="${styleName}"`), `Manifest missing ${styleName}`);
      }
      assert.ok(
        manifestSrc.includes(
          '.MainActivityDefault"\n            android:label="@string/app_name"\n            android:icon="@mipmap/ic_launcher"\n            android:roundIcon="@mipmap/ic_launcher_round"\n            android:theme="@style/AppTheme.Launch.Default"\n            android:launchMode="singleTask"\n            android:enabled="true"'
        )
      );

      for (const theme of ['blue', 'violet', 'gold', 'turquoise', 'midnight', 'cream']) {
        const resPaths = [
          `android/app/src/main/res/drawable/ic_launcher_bg_${theme}.xml`,
          `android/app/src/main/res/drawable/ic_launcher_fg_${theme}.xml`,
          `android/app/src/main/res/mipmap-anydpi/ic_launcher_${theme}.xml`,
          `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_${theme}.xml`,
        ];
        for (const p of resPaths) {
          assert.ok(fs.existsSync(path.resolve(process.cwd(), p)), `Missing launcher resource ${p}`);
        }
        const fgXml = readSrc(`android/app/src/main/res/drawable/ic_launcher_fg_${theme}.xml`);
        assert.ok(fgXml.includes('<vector'), `${theme} foreground must be valid VectorDrawable`);
        assert.ok(fgXml.includes('M16,23'), `${theme} foreground must preserve KhataPOS open-book path`);
      }

      // 4. Verify syncNativeLauncherIcon bridge payload on explicit invocation
      const g = globalThis as Record<string, unknown>;
      const prevWindow = g.window;
      const launcherCalls: Array<Record<string, unknown>> = [];
      g.window = {
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: {
            ReceiptBridge: {
              setLauncherIcon: async (opts: Record<string, unknown>) => {
                launcherCalls.push(opts);
                return { applied: true, changed: true };
              },
            },
          },
        },
      };
      try {
        syncNativeLauncherIcon('gold');
        syncNativeLauncherIcon('default');
        assert.deepEqual(launcherCalls, [{ colorTheme: 'gold' }, { colorTheme: 'default' }]);
      } finally {
        if (prevWindow === undefined) delete g.window;
        else g.window = prevWindow;
      }
    });

    await test('Startup eliminates green screen flash across all 7 themes while preserving Welcome Darood Screen', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      // 1. HTML entry must NOT hardcode #047857 on #root and must resolve theme synchronously in <head>
      const indexHtml = readSrc('index.html');
      assert.equal(indexHtml.includes('background-color:#047857'), false);
      assert.ok(indexHtml.includes('background-color:var(--khata-boot-bg, #047857)'));
      for (const theme of ['default', 'blue', 'violet', 'gold', 'turquoise', 'midnight', 'cream']) {
        assert.ok(indexHtml.includes(`${theme}:`), `index.html boot script missing ${theme}`);
      }
      // Verify inline <head> boot script executes and resolves every theme cleanly (including first launch unset -> default)
      const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(indexHtml);
      assert.ok(scriptMatch, 'index.html missing synchronous head theme script');
      const bootScript = scriptMatch[1];

      const g = globalThis as Record<string, unknown>;
      const prevWin = g.window;
      const prevDoc = g.document;
      const prevLS = g.localStorage;
      const storage = new Map<string, string>();
      const cls = new Set<string>();
      const ds: Record<string, string> = {};
      const props = new Map<string, string>();
      const docStyle: Record<string, unknown> & { setProperty: (k: string, v: string) => void } = {
        setProperty: (k: string, v: string) => {
          props.set(k, v);
        },
      };
      let metaContent = '';
      g.localStorage = {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, v),
      };
      g.window = {
        matchMedia: () => ({ matches: false }),
      };
      g.document = {
        documentElement: {
          classList: {
            toggle: (name: string, force?: boolean) => {
              if (force) cls.add(name);
              else cls.delete(name);
            },
          },
          dataset: ds,
          style: docStyle,
        },
        querySelector: (sel: string) =>
          sel === 'meta[name="theme-color"]'
            ? {
                setAttribute: (_a: string, v: string) => {
                  metaContent = v;
                },
              }
            : null,
      };
      try {
        const runBoot = new Function(bootScript);
        // Unset (fresh install) -> uses existing default Emerald theme (#047857)
        runBoot();
        assert.equal(ds.colorTheme, 'default');
        assert.equal(props.get('--khata-boot-bg'), '#047857');
        assert.equal(docStyle.backgroundColor, '#047857');

        // Test every other palette prevents green from appearing on frame 0
        const expectedBoot: Array<[Parameters<typeof syncNativeLauncherIcon>[0], string, boolean]> = [
          ['blue', '#0369a1', false],
          ['violet', '#5b21b6', false],
          ['gold', '#92400e', false],
          ['turquoise', '#0f766e', false],
          ['midnight', '#131321', false],
          ['cream', '#92400e', false],
        ];
        for (const [themeId, expectedBg, expectedDark] of expectedBoot) {
          storage.set('khatapos_color_theme', themeId);
          storage.set('khatapos_theme_pref', 'light');
          runBoot();
          assert.equal(ds.colorTheme, themeId);
          assert.equal(props.get('--khata-boot-bg'), expectedBg);
          assert.equal(docStyle.backgroundColor, expectedBg);
          assert.equal(cls.has('dark'), expectedDark);
          assert.ok(metaContent.length > 0);
        }
        // Midnight preserves Dark preference on restart as well
        storage.set('khatapos_color_theme', 'midnight');
        storage.set('khatapos_theme_pref', 'dark');
        runBoot();
        assert.equal(ds.colorTheme, 'midnight');
        assert.equal(ds.theme, 'dark');
        assert.equal(cls.has('dark'), true);
        assert.equal(metaContent, '#131321');
      } finally {
        if (prevWin === undefined) delete g.window;
        else g.window = prevWin;
        if (prevDoc === undefined) delete g.document;
        else g.document = prevDoc;
        if (prevLS === undefined) delete g.localStorage;
        else g.localStorage = prevLS;
      }

      // 2. Android launch styles & MainActivity pre-super theme restoration (zero green fallback in AppTheme.NoActionBarLaunch)
      const stylesXml = readSrc('android/app/src/main/res/values/styles.xml');
      const stylesV31Xml = readSrc('android/app/src/main/res/values-v31/styles.xml');
      const nightColorsXml = readSrc('android/app/src/main/res/values-night/colors.xml');
      assert.ok(nightColorsXml.includes('#0B1117'));
      assert.equal(
        stylesXml.slice(stylesXml.indexOf('name="AppTheme.NoActionBarLaunch"'), stylesXml.indexOf('name="AppTheme.Launch.Default"')).includes('khatapos_splash_bg'),
        false
      );
      assert.equal(
        stylesV31Xml.slice(stylesV31Xml.indexOf('name="AppTheme.NoActionBarLaunch"'), stylesV31Xml.indexOf('name="AppTheme.Launch.Default"')).includes('khatapos_splash_bg'),
        false
      );
      for (const styleSuffix of ['Default', 'Blue', 'Violet', 'Gold', 'Turquoise', 'Midnight', 'Cream']) {
        assert.ok(stylesXml.includes(`AppTheme.Launch.${styleSuffix}`));
        assert.ok(stylesV31Xml.includes(`AppTheme.Launch.${styleSuffix}`));
        const clsFile = `android/app/src/main/java/com/khatapos/app/MainActivity${styleSuffix}.java`;
        assert.ok(fs.existsSync(path.resolve(process.cwd(), clsFile)), `Missing ${clsFile}`);
      }

      const mainActSrc = readSrc('android/app/src/main/java/com/khatapos/app/MainActivity.java');
      assert.ok(
        mainActSrc.indexOf('ReceiptBridgePlugin.applyPersistedActivityTheme(this)') <
          mainActSrc.indexOf('super.onCreate(savedInstanceState)')
      );
      assert.ok(mainActSrc.includes('setSplashScreenTheme'));

      const pluginSrc = readSrc('android/app/src/main/java/com/khatapos/app/ReceiptBridgePlugin.java');
      assert.ok(pluginSrc.includes('applyPersistedActivityTheme'));
      assert.ok(pluginSrc.includes('new ColorDrawable(bgColor)'));
      assert.ok(pluginSrc.includes('resolveDefaultSplashHexForTheme'));

      // 3. Welcome Darood Splash screen & logo are strictly preserved
      const splashSrc = readSrc('src/components/SplashLogo.tsx');
      assert.ok(splashSrc.includes('SPLASH_DUROOD_TEXT'));
      assert.ok(splashSrc.includes('khata-splash-surface'));
      assert.ok(splashSrc.includes('KhataPOS'));
    });

    await test('Customer Rate List PDF enforces >=18pt B&W layout, splits English/Urdu without truncation for 42 items, and downloads PDF cleanly', async () => {
      // 1. Bilingual name splitter preserves full English & Urdu words without dropping anything
      assert.deepEqual(splitEnglishAndUrduName('Basmati Rice Super / باسمتی چاول سپر'), {
        englishName: 'Basmati Rice Super',
        urduName: 'باسمتی چاول سپر',
      });
      assert.deepEqual(splitEnglishAndUrduName('Chakki Atta 10 KG چکی آٹا 10 کلو'), {
        englishName: 'Chakki Atta 10 KG',
        urduName: 'چکی آٹا 10 کلو',
      });
      assert.deepEqual(splitEnglishAndUrduName('Tapal Danedar Tea 900g (ٹپال دانے دار چائے)'), {
        englishName: 'Tapal Danedar Tea 900g',
        urduName: 'ٹپال دانے دار چائے',
      });
      assert.deepEqual(splitEnglishAndUrduName('Sugar Refined White'), {
        englishName: 'Sugar Refined White',
        urduName: '',
      });
      assert.deepEqual(splitEnglishAndUrduName('چینی سفید'), {
        englishName: '',
        urduName: 'چینی سفید',
      });

      // 2. Full 42-product bilingual catalog preserves all items, exact 16pt font size, 2 side-by-side groups, sequential S.No., Total Products header & multi-page pagination
      const bilingual42: Product[] = Array.from({ length: 42 }, (_, idx) => ({
        id: `prod_42_${idx + 1}`,
        name:
          idx === 0
            ? 'Extra Long Super Fine Kernel Basmati Rice 5KG / ایکسٹرا لانگ سپر فائن کرنل باسمتی چاول 5 کلو'
            : `Grocery Product ${String(idx + 1).padStart(2, '0')} / گروسری آئٹم ${idx + 1}`,
        type: idx % 2 === 0 ? 'loose' : 'packed',
        price: 120 + idx * 15,
        costPrice: 90 + idx * 10,
        stock: 25,
        lowLimit: 5,
      }));

      const plan42 = buildRateListLayoutPlan({
        products: bilingual42,
        shopName: 'Al-Madina Store',
      });
      assert.equal(plan42.totalProducts, 42);
      assert.equal(MIN_RATE_LIST_FONT_PT, 16);
      assert.equal(plan42.fontSizePt, 16);
      assert.equal(plan42.urduFontSizePt, 16);
      assert.equal(plan42.exceedsSinglePage, true);
      assert.ok(plan42.pages.length >= 2);

      const allPlannedEntries = plan42.pages.flatMap((pg) => [...pg.leftColumn, ...pg.rightColumn]);
      assert.equal(allPlannedEntries.length, 42);
      assert.equal(new Set(allPlannedEntries.map((e) => e.id)).size, 42);

      // Verify sequential unique serial numbers 1..42 continuing across columns & pages
      assert.deepEqual(
        allPlannedEntries.map((e) => e.index),
        Array.from({ length: 42 }, (_, i) => i + 1)
      );

      // Zero truncation ellipses ("...") anywhere in wrapped English or Urdu rows & every multi-item page uses 2 columns
      for (const pg of plan42.pages) {
        assert.equal(pg.fontSizePt, 16);
        assert.ok(pg.leftRows.length > 0);
        if (pg.leftRows.length + pg.rightRows.length >= 2) {
          assert.ok(pg.rightRows.length > 0, `Page ${pg.pageNumber} must use two side-by-side groups`);
        }
        const leftH = pg.leftRows.reduce((s, r) => s + r.heightMm, 0);
        const rightH = pg.rightRows.reduce((s, r) => s + r.heightMm, 0);
        assert.ok(leftH <= 251.5, `Left column overflowed A4 body (${leftH}mm)`);
        assert.ok(rightH <= 251.5, `Right column overflowed A4 body (${rightH}mm)`);
        for (const r of [...pg.leftRows, ...pg.rightRows]) {
          assert.equal(r.englishLines.join(' ').includes('...'), false);
          assert.equal(r.urduLines.join(' ').includes('...'), false);
          assert.equal(r.englishLines.join(' '), r.entry.englishName);
          assert.equal(r.urduLines.join(' '), r.entry.urduName);
        }
      }

      // 2b. Verify sorting: English & mixed English+Urdu sorted A-Z FIRST, then Urdu-only in Urdu alphabetical order
      const mixedSortTest: Product[] = [
        { id: 's1', name: 'تيل سرسوں', type: 'loose', price: 480, costPrice: 400, stock: 10, lowLimit: 2 },
        { id: 's2', name: 'پیاز', type: 'loose', price: 120, costPrice: 90, stock: 10, lowLimit: 2 },
        { id: 's3', name: 'Badyan Khatai / بادیان خطائی', type: 'loose', price: 1280, costPrice: 1000, stock: 10, lowLimit: 2 },
        { id: 's4', name: 'آٹا چکی', type: 'loose', price: 150, costPrice: 130, stock: 10, lowLimit: 2 },
        { id: 's5', name: 'Ajwain Sabit', type: 'loose', price: 420, costPrice: 350, stock: 10, lowLimit: 2 },
        { id: 's6', name: 'Badam Giri / بادام گری', type: 'loose', price: 3320, costPrice: 3000, stock: 10, lowLimit: 2 },
        { id: 's7', name: 'ٹماٹر', type: 'loose', price: 180, costPrice: 140, stock: 10, lowLimit: 2 },
        { id: 's8', name: 'پپیتا / Apple', type: 'loose', price: 300, costPrice: 250, stock: 10, lowLimit: 2 },
      ];
      const sortedEntries = buildCustomerRateListEntries(mixedSortTest);
      assert.deepEqual(
        sortedEntries.map((e) => e.id),
        ['s5', 's8', 's6', 's3', 's4', 's2', 's1', 's7']
        // Ajwain Sabit, Apple (mixed starts with Urdu script), Badam Giri, Badyan Khatai -> آٹا چکی, پیاز, تيل سرسوں, ٹماٹر
      );
      assert.deepEqual(sortedEntries.map((e) => e.index), [1, 2, 3, 4, 5, 6, 7, 8]);

      // 3. Strictly Black & White colors, Total Products header, S.No. column, and 16pt unit/rate/sno in rateListPdf.ts
      const rateListSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/rateListPdf.ts'), 'utf8');
      for (const forbiddenColor of ['#047857', '#065f46', '#ecfdf5', '#f8fafc', '#cbd5e1', '#94a3b8', '4, 120, 87', '236, 253, 245']) {
        assert.equal(rateListSrc.includes(forbiddenColor), false, `Found non-B&W color ${forbiddenColor} in rateListPdf.ts`);
      }
      assert.ok(rateListSrc.includes('#000000'));
      assert.ok(rateListSrc.includes('#ffffff'));
      assert.ok(rateListSrc.includes('Total Products: ${plan.totalProducts}'));
      assert.ok(rateListSrc.includes("'S.No.'"));
      assert.ok(rateListSrc.includes('const RATE_LIST_SNO_PT = 16;'));
      assert.ok(rateListSrc.includes('const RATE_LIST_PRICE_PT = 16;'));
      assert.ok(rateListSrc.includes('const RATE_LIST_UNIT_PT = 16;'));

      // 4. Generated PDF starts with %PDF- and savePdfArtifact integrates with native Android bridge cleanly
      const { blob } = createRateListPdfBlob(plan42);
      const pdfHeader = Buffer.from(await blob.slice(0, 5).arrayBuffer()).toString('ascii');
      assert.equal(pdfHeader, '%PDF-');

      await assert.rejects(() => savePdfArtifact({ blob: new Blob([]), fileName: 'empty.pdf' }), /empty/i);
      await assert.rejects(() => savePdfArtifact({ blob: new Blob(['not-a-pdf']), fileName: 'bad.pdf' }), /not a valid PDF/i);

      const g = globalThis as unknown as {
        window?: Record<string, unknown>;
        FileReader?: typeof FileReader;
      };
      const prevWin = g.window;
      const prevFileReader = g.FileReader;
      try {
        const capturedCalls: { base64Data: string; fileName: string }[] = [];
        g.FileReader = class MockFileReader {
          result: string | null = null;
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          readAsDataURL() {
            this.result = 'data:application/pdf;base64,JVBERi0xLjQ=';
            if (this.onload) this.onload();
          }
        } as unknown as typeof FileReader;
        g.window = {
          Capacitor: {
            isNativePlatform: () => true,
            Plugins: {
              ReceiptBridge: {
                savePdfFile: async (opts: { base64Data: string; fileName: string }) => {
                  capturedCalls.push(opts);
                  return { saved: true, location: 'downloads', fileName: opts.fileName };
                },
              },
            },
          },
        };
        const nativeRes = await savePdfArtifact({ blob, fileName: 'KhataPOS_Rate_List.pdf' });
        assert.equal(nativeRes.status, 'native');
        assert.equal(nativeRes.location, 'downloads');
        assert.equal(capturedCalls[0]?.fileName, 'KhataPOS_Rate_List.pdf');
      } finally {
        if (prevWin === undefined) delete g.window;
        else g.window = prevWin;
        if (prevFileReader === undefined) delete g.FileReader;
        else g.FileReader = prevFileReader;
      }

      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/RateListModal.tsx'), 'utf8');
      assert.ok(modalSrc.includes('savePdfArtifact'));
      assert.ok(modalSrc.includes('shareImageOrPdfArtifact'));
      assert.ok(modalSrc.includes('printPdfArtifact'));

      const javaPluginSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'android/app/src/main/java/com/khatapos/app/ReceiptBridgePlugin.java'),
        'utf8'
      );
      assert.ok(javaPluginSrc.includes('public void savePdfFile'));
      assert.ok(javaPluginSrc.includes('MediaStore.Downloads.EXTERNAL_CONTENT_URI'));
    });

    await test('Rose Crimson theme is completely removed (safely falls back to default) while Glassmorphic Calculator and Toolbar Icon remain intact', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

      // 1. Rose Crimson is removed everywhere and any stored reference safely falls back to 'default'
      assert.equal(COLOR_THEME_PRESETS.some((p) => (p.id as string) === 'rose_crimson' || p.name === 'Rose Crimson'), false);
      assert.equal(normalizeAppColorTheme('rose_crimson'), 'default');

      const empty = createEmptyStoreState();
      const fallbackState = normalizeKiranaState({ ...empty, colorTheme: 'rose_crimson' as unknown as undefined });
      assert.equal(fallbackState.colorTheme, 'default');

      const cssSrc = readSrc('src/index.css');
      assert.equal(cssSrc.includes('rose_crimson'), false);
      assert.equal(readSrc('index.html').includes('rose_crimson'), false);
      assert.equal(readSrc('android/app/src/main/AndroidManifest.xml').includes('RoseCrimson'), false);
      assert.equal(readSrc('android/app/src/main/java/com/khatapos/app/ReceiptBridgePlugin.java').includes('rose_crimson'), false);

      // 2. Glassmorphic Calculator CSS (Light & Dark frosted glass + theme-accented uniform operators)
      for (const cls of [
        '.khata-calc-glass',
        'html.dark .khata-calc-glass',
        '.khata-calc-display-glass',
        'html.dark .khata-calc-display-glass',
        '.khata-calc-key-num',
        '.khata-calc-key-fn',
        '.khata-calc-key-op',
        '.khata-calc-key-eq',
      ]) {
        assert.ok(cssSrc.includes(cls), `Missing calculator glassmorphism style ${cls}`);
      }

      const calcSrc = readSrc('src/components/PopupCalculatorModal.tsx');
      assert.ok(calcSrc.includes('khata-calc-glass'));
      assert.ok(calcSrc.includes('khata-calc-display-glass'));
      assert.ok(calcSrc.includes('khata-calc-key-eq'));
      const opMatches = calcSrc.match(/khata-calc-key-op/g) ?? [];
      assert.equal(opMatches.length, 5);

      // 3. Glass Calculator Toolbar Icon replaces Lucide Calculator in App.tsx top bar cleanly
      const glassIconSrc = readSrc('src/components/GlassCalculatorIcon.tsx');
      assert.ok(glassIconSrc.includes('--khata-accent'));
      assert.ok(glassIconSrc.includes('useId'));

      const appSrc = readSrc('src/App.tsx');
      assert.ok(appSrc.includes('<GlassCalculatorIcon'));
      assert.equal(appSrc.includes('<Calculator className='), false);
    });

    await test('Global Premium Pearl Surface Design System covers Light Mode, Dark Mode, theme buttons, and inputs without altering 7 themes or financial colors', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const cssSrc = readSrc('src/index.css');

      // 1. Both Light Mode (:root) and Dark Mode (:root.dark) define centralized Pearl surface variables
      for (const token of [
        '--khata-pearl-card-bg',
        '--khata-pearl-muted-bg',
        '--khata-pearl-header-bg',
        '--khata-pearl-input-bg',
        '--khata-pearl-hero-sheen',
        '--khata-pearl-primary-sheen',
        '--khata-pearl-soft-sheen',
        '--khata-pearl-card-shadow',
        '--khata-pearl-muted-shadow',
        '--khata-pearl-input-shadow',
        '--khata-pearl-header-shadow',
        '--khata-pearl-nav-shadow',
        '--khata-pearl-primary-shadow',
        '--khata-pearl-soft-shadow',
      ]) {
        assert.ok(cssSrc.includes(token), `index.css missing Pearl token ${token}`);
      }

      // Verify both Light and Dark Pearl variable blocks exist cleanly and are set to 60% intensity
      const lightPearlStart = cssSrc.indexOf('/* Global Premium Pearl Surface Tokens');
      const darkPearlStart = cssSrc.indexOf(':root.dark {', lightPearlStart);
      assert.ok(lightPearlStart > 0 && darkPearlStart > lightPearlStart);
      const lightPearlBlock = cssSrc.slice(lightPearlStart, darkPearlStart);
      const darkPearlBlock = cssSrc.slice(darkPearlStart, cssSrc.indexOf('@layer base', darkPearlStart));
      assert.ok(lightPearlBlock.includes('--khata-pearl-intensity: 0.6;'));
      assert.ok(darkPearlBlock.includes('--khata-pearl-intensity: 0.6;'));
      assert.ok(lightPearlBlock.includes('rgba(255, 255, 255, 0.588)'));
      assert.ok(darkPearlBlock.includes('--khata-pearl-card-bg'));
      assert.ok(darkPearlBlock.includes('--khata-pearl-primary-sheen'));
      assert.ok(darkPearlBlock.includes('--khata-pearl-input-shadow'));
      assert.ok(darkPearlBlock.includes('rgba(255, 255, 255, 0.033)'));

      // 2. Semantic UI classes and inputs reference Pearl variables while preserving print output
      for (const cls of [
        '.khata-header',
        '.khata-card',
        '.khata-card-interactive',
        '.khata-surface-muted',
        '.khata-hero-gradient',
        '.khata-btn-primary',
        '.khata-btn-soft',
        '.khata-badge-accent',
        '.khata-tab-active',
        '.khata-option-active',
        '.khata-switch-on',
        '.khata-nav-pill',
        '.khata-nav-bubble',
      ]) {
        const idx = cssSrc.indexOf(`${cls} {`);
        assert.ok(idx > 0, `Missing semantic class ${cls}`);
        const block = cssSrc.slice(idx, cssSrc.indexOf('}', idx));
        assert.ok(block.includes('--khata-pearl-'), `${cls} should apply Pearl styling`);
      }
      assert.ok(cssSrc.includes('background-image: var(--khata-pearl-input-bg);'));
      assert.ok(cssSrc.includes('box-shadow: var(--khata-pearl-input-shadow);'));

      // 3. All 7 original color palettes remain intact and Khata financial colors remain untouched
      assert.equal(COLOR_THEME_PRESETS.length, 7);
      const khataSrc = readSrc('src/components/KhataView.tsx');
      assert.ok(khataSrc.includes('#FEF1F2'));
      assert.ok(khataSrc.includes('#D94350'));
      assert.ok(khataSrc.includes('#43B879'));
      assert.ok(khataSrc.includes('khata-surface-muted'));

      const pwaBtnSrc = readSrc('src/components/PWAInstallButton.tsx');
      assert.ok(pwaBtnSrc.includes('khata-card'));
      assert.ok(pwaBtnSrc.includes('khata-surface-muted'));
    });

    await test('Calculator live preview preserves last valid result on pending operators and updates across chained operations', async () => {
      // Exact examples from specification:
      // 25 + 25 -> 50 -> + -> 50 -> 10 -> 60
      const step1 = evaluateCalculatorLivePreview('25 + 25');
      assert.equal(step1.ok, true);
      if (step1.ok) {
        assert.equal(step1.formatted, '50');
        assert.equal(step1.isExact, true);
      }

      const step2 = evaluateCalculatorLivePreview('25 + 25 +');
      assert.equal(step2.ok, true);
      if (step2.ok) {
        assert.equal(step2.formatted, '50');
        assert.equal(step2.isExact, false);
      }

      const step3 = evaluateCalculatorLivePreview('25 + 25 + 10');
      assert.equal(step3.ok, true);
      if (step3.ok) {
        assert.equal(step3.formatted, '60');
        assert.equal(step3.isExact, true);
      }

      // 25 × 25 -> 625 -> ÷ -> 625 -> 5 -> 125
      const mul1 = evaluateCalculatorLivePreview('25 × 25');
      assert.equal(mul1.ok && mul1.formatted, '625');
      const mul2 = evaluateCalculatorLivePreview('25 × 25 ÷');
      assert.equal(mul2.ok && mul2.formatted, '625');
      const mul3 = evaluateCalculatorLivePreview('25 × 25 ÷ 5');
      assert.equal(mul3.ok && mul3.formatted, '125');

      // Additional chained examples & operator precedence:
      assert.equal(evaluateCalculatorLivePreview('100 − 20 −').ok && (evaluateCalculatorLivePreview('100 − 20 −') as { ok: true; formatted: string }).formatted, '80');
      assert.equal(evaluateCalculatorLivePreview('10 × 5 ÷').ok && (evaluateCalculatorLivePreview('10 × 5 ÷') as { ok: true; formatted: string }).formatted, '50');
      assert.equal(evaluateCalculatorLivePreview('10 × 5 ÷ 2').ok && (evaluateCalculatorLivePreview('10 × 5 ÷ 2') as { ok: true; formatted: string }).formatted, '25');

      // Operator precedence on chained input: 10 + 5 × -> 15; 10 + 5 × 2 -> 20; 10 + 5 × 2 − -> 20; 10 + 5 × 2 − 4 -> 16
      assert.equal((evaluateCalculatorLivePreview('10 + 5 ×') as { ok: true; formatted: string }).formatted, '15');
      assert.equal((evaluateCalculatorLivePreview('10 + 5 × 2') as { ok: true; formatted: string }).formatted, '20');
      assert.equal((evaluateCalculatorLivePreview('10 + 5 × 2 −') as { ok: true; formatted: string }).formatted, '20');
      assert.equal((evaluateCalculatorLivePreview('10 + 5 × 2 − 4') as { ok: true; formatted: string }).formatted, '16');

      // Decimals & percentage chained operations
      assert.equal((evaluateCalculatorLivePreview('2.5 × 4 ÷') as { ok: true; formatted: string }).formatted, '10');
      assert.equal((evaluateCalculatorLivePreview('2.5 × 4 ÷ 8') as { ok: true; formatted: string }).formatted, '1.25');
      assert.equal((evaluateCalculatorLivePreview('1000 − 15% +') as { ok: true; formatted: string }).formatted, '850');

      // Incomplete leading signs & brackets never yield an operator in the result
      const leadingNeg = evaluateCalculatorLivePreview('−');
      assert.equal(leadingNeg.ok, false);
      if (!leadingNeg.ok) assert.equal(leadingNeg.kind, 'incomplete');

      const openParen = evaluateCalculatorLivePreview('25 + (');
      assert.equal(openParen.ok, true);
      if (openParen.ok) assert.equal(openParen.formatted, '25');

      // Division by zero reports error safely even with a trailing operator, and recovers on decimal ".5"
      const divZero = evaluateCalculatorLivePreview('100 ÷ 0');
      assert.equal(divZero.ok, false);
      if (!divZero.ok) {
        assert.equal(divZero.kind, 'error');
        assert.equal(divZero.error, 'Cannot divide by zero');
      }

      const divZeroTrailingOp = evaluateCalculatorLivePreview('100 ÷ 0 +');
      assert.equal(divZeroTrailingOp.ok, false);
      if (!divZeroTrailingOp.ok) {
        assert.equal(divZeroTrailingOp.kind, 'error');
        assert.equal(divZeroTrailingOp.error, 'Cannot divide by zero');
      }

      const divHalf = evaluateCalculatorLivePreview('100 ÷ 0.5');
      assert.equal(divHalf.ok && divHalf.formatted, '200');

      // Verify PopupCalculatorModal wires evaluateCalculatorLivePreview and never falls back to raw expression in calc-result-display
      const calcModalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/PopupCalculatorModal.tsx'),
        'utf8'
      );
      assert.ok(calcModalSrc.includes('evaluateCalculatorLivePreview'));
      assert.equal(calcModalSrc.includes('livePreview !== null ? `= ${livePreview}` : expression'), false);
      assert.ok(calcModalSrc.includes("liveError !== null\n          ? 'Error'\n          : '0'"));
      assert.ok(calcModalSrc.includes('{displayedResultText}'));
      // UI classes remain completely intact
      assert.ok(calcModalSrc.includes('khata-calc-glass'));
      assert.ok(calcModalSrc.includes('khata-calc-display-glass'));
      assert.ok(calcModalSrc.includes('khata-calc-key-op'));
      assert.ok(calcModalSrc.includes('khata-calc-key-eq'));
    });

    await test('App Preferences displays Quick Calculator and Quick Calculator popup uses the exact header GlassCalculatorIcon', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      assert.ok(settingsSrc.includes('>Quick Calculator</div>'));
      assert.ok(settingsSrc.includes('aria-label="Quick Calculator"'));
      assert.equal(settingsSrc.includes('>Popup Calculator</div>'), false);
      assert.ok(settingsSrc.includes('aria-checked={showPopupCalculator}'));
      assert.ok(settingsSrc.includes('onUpdateShowPopupCalculator(!showPopupCalculator)'));

      const calcModalSrc = readSrc('src/components/PopupCalculatorModal.tsx');
      assert.ok(calcModalSrc.includes("import { GlassCalculatorIcon } from './GlassCalculatorIcon';"));
      assert.ok(calcModalSrc.includes('<GlassCalculatorIcon className="w-5 h-5" />'));
      assert.equal(calcModalSrc.includes('<Calculator'), false);

      const appSrc = readSrc('src/App.tsx');
      assert.ok(appSrc.includes('<GlassCalculatorIcon className="w-5 h-5" active={calculatorOpen} />'));
    });

    await test('Settings Store Name & Theme logo uses theme-aware BrandMark synced with all theme palettes', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const settingsSrc = readSrc('src/components/SettingsView.tsx');
      assert.ok(settingsSrc.includes("import { BrandMark } from './SplashLogo';"));
      assert.ok(settingsSrc.includes('<BrandMark className="w-full h-full" />'));
      assert.equal(settingsSrc.includes('/pwa-192x192.png'), false);

      const splashSrc = readSrc('src/components/SplashLogo.tsx');
      assert.ok(splashSrc.includes('--khata-mark-start'));
      assert.ok(splashSrc.includes('--khata-mark-end'));
      assert.ok(splashSrc.includes('--khata-accent'));
    });

    await test('Quick Calculator increases expression, result, and 0-9 digit visibility without clipping or breaking logic', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const calcSrc = readSrc('src/components/PopupCalculatorModal.tsx');

      // Larger expression display with safe wrapping/scrolling
      assert.ok(calcSrc.includes('text-[15px] sm:text-base font-mono font-semibold'));
      assert.ok(calcSrc.includes('break-all leading-snug min-h-[24px] max-h-[84px] overflow-y-auto'));

      // Significantly larger result display with length-aware scaling & no truncate clipping
      assert.ok(calcSrc.includes("text-4xl sm:text-[2.625rem]"));
      assert.ok(calcSrc.includes("text-3xl sm:text-4xl"));
      assert.ok(calcSrc.includes("text-2xl sm:text-[1.75rem]"));
      assert.equal(calcSrc.includes('tracking-tight truncate'), false);
      assert.ok(calcSrc.includes('tracking-tight leading-tight break-all max-w-full'));

      // Numerical keypad buttons (0-9) enlarged consistently
      const digitButtonMatches = calcSrc.match(/khata-calc-key-num font-bold text-xl sm:text-\[1\.375rem\]/g) ?? [];
      assert.equal(digitButtonMatches.length, 4); // 3 map blocks (7-9, 4-6, 1-3) + 0 button

      // Calculation engine continues handling small and large numbers cleanly
      const smallEval = evaluateCalculatorLivePreview('12 + 34');
      assert.equal(smallEval.ok && smallEval.formatted, '46');
      const largeEval = evaluateCalculatorLivePreview('999999 × 123456');
      assert.equal(largeEval.ok && largeEval.formatted, '123,455,876,544');
    });

    await test('Digital Receipt top accent line uses active theme color and preserves historical receipt theme snapshots permanently', async () => {
      // 1. Dynamic theme accent resolution reads directly from COLOR_THEME_PRESETS
      for (const preset of COLOR_THEME_PRESETS) {
        assert.equal(resolveThemeReceiptAccentColor(preset.id), preset.accentHex);
      }
      assert.equal(resolveThemeReceiptAccentColor('default'), '#059669');
      assert.equal(resolveThemeReceiptAccentColor('violet'), '#7c3aed');
      assert.equal(resolveThemeReceiptAccentColor('blue'), '#0284c7');

      // 2. Green receipt vs Purple receipt retain independent permanent snapshots
      const greenReceiptColor = resolveThemeReceiptAccentColor('default');
      const purpleReceiptColor = resolveThemeReceiptAccentColor('violet');

      const greenBill: Bill = {
        id: 'B-9101',
        date: '2026-12-18T10:00:00.000Z',
        paymentMode: 'Udhar',
        customerName: 'Tariq Store',
        customerId: 'c_theme_1',
        total: 1500,
        paidAmount: 0,
        status: 'completed',
        themeAccentColor: greenReceiptColor,
        items: [{ productId: 'p1', name: 'Sugar', type: 'loose', qty: 10, qtyLabel: '10 kg', rate: 150, costPrice: 135, total: 1500, profit: 150 }],
      };

      const purpleBill: Bill = {
        id: 'B-9102',
        date: '2026-12-18T10:05:00.000Z',
        paymentMode: 'Cash',
        customerName: 'Tariq Store',
        customerId: 'c_theme_1',
        total: 800,
        paidAmount: 800,
        status: 'completed',
        themeAccentColor: purpleReceiptColor,
        items: [{ productId: 'p2', name: 'Tea Pack', type: 'packed', qty: 2, qtyLabel: '2 pc', rate: 400, costPrice: 350, total: 800, profit: 100 }],
      };

      // Legacy receipt without themeAccentColor preserves original green without adopting active theme
      const legacyBill: Bill = {
        id: 'B-9000',
        date: '2025-01-01T10:00:00.000Z',
        paymentMode: 'Cash',
        customerName: 'Old Customer',
        total: 500,
        items: [{ name: 'Atta', qtyLabel: '5 kg', rate: 100, total: 500 }],
      };

      assert.equal(resolveReceiptTopAccentColor(greenBill), '#059669');
      assert.equal(resolveReceiptTopAccentColor(purpleBill), '#7c3aed');
      assert.equal(resolveReceiptTopAccentColor(legacyBill), LEGACY_RECEIPT_ACCENT_COLOR);

      // 3. Ledger snapshots, reopened receipts, invoice edits, backups, and cloud sync all preserve themeAccentColor
      const customerWithSnapshots: Customer = {
        id: 'c_theme_1',
        name: 'Tariq Store',
        phone: '03001234567',
        balance: 1500,
        portalCode: 'TAR-1234',
        ledger: [
          {
            id: 'l_pay_purple',
            type: 'payment',
            date: '2026-12-18T10:10:00.000Z',
            amount: 300,
            themeAccentColor: purpleReceiptColor,
            note: 'Partial recovery',
          },
          {
            id: 'l_bill_green',
            type: 'bill',
            date: '2026-12-18T10:00:00.000Z',
            amount: 1500,
            billId: 'B-9101',
            entrySource: 'pos_bill',
            themeAccentColor: greenReceiptColor,
            items: [{ name: 'Sugar', qtyLabel: '10 kg', total: 1500 }],
          },
        ],
      };

      // Reopening earlier green bill while purple theme is active still yields green
      const reopenedGreen = buildBillSnapshotForLedgerEntry({
        bill: greenBill,
        customer: customerWithSnapshots,
        entry: customerWithSnapshots.ledger[1],
      });
      assert.equal(resolveReceiptTopAccentColor(reopenedGreen), '#059669');

      // Reopening ledger-only payment receipt yields its captured purple snapshot
      const reopenedPayment = buildBillSnapshotForLedgerEntry({
        customer: customerWithSnapshots,
        entry: customerWithSnapshots.ledger[0],
      });
      assert.equal(resolveReceiptTopAccentColor(reopenedPayment), '#7c3aed');

      // Invoice edit preserves original bill/entry themeAccentColor & accurate balance math
      const editRes = applyEditedInvoiceUpdate({
        customers: [customerWithSnapshots],
        bills: [greenBill, purpleBill],
        customerId: 'c_theme_1',
        entryId: 'l_bill_green',
        editedLines: [{ lineId: '1', productId: 'p1', name: 'Sugar', type: 'loose', qty: 12, unit: 'kg', rate: 150 }],
      });
      assert.equal(editRes.ok, true);
      assert.equal(editRes.updatedEntry?.themeAccentColor, '#059669');
      assert.equal(editRes.updatedBill?.themeAccentColor, '#059669');
      assert.equal(editRes.updatedCustomer?.balance, 1500); // 1800 bill - 300 payment = 1500

      // Normalization & backup validation keep themeAccentColor intact
      const normalized = normalizeKiranaState(
        {
          ...createEmptyStoreState(),
          colorTheme: 'blue',
          customers: [customerWithSnapshots],
          bills: [greenBill, purpleBill, legacyBill],
        },
        false
      );
      assert.equal(normalized.bills.find((b) => b.id === 'B-9101')?.themeAccentColor, '#059669');
      assert.equal(normalized.bills.find((b) => b.id === 'B-9102')?.themeAccentColor, '#7c3aed');
      assert.equal(normalized.bills.find((b) => b.id === 'B-9000')?.themeAccentColor, undefined);

      // Receipt canvas renderer & App.tsx capture wiring check
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const receiptGenSrc = readSrc('src/utils/receiptGenerator.ts');
      assert.ok(receiptGenSrc.includes('ctx.fillStyle = resolveReceiptTopAccentColor(bill);'));
      assert.equal(receiptGenSrc.includes("ctx.fillStyle = '#047857';\n  ctx.fillRect(0, 0, width, 16);"), false);
      const appSrc = readSrc('src/App.tsx');
      assert.ok(appSrc.includes('resolveThemeReceiptAccentColor('));
    });

    await test('Subtle Glass Gloss effect applies only to colored interactive controls while keeping Pearl Effect at 60%', async () => {
      const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

      // Pearl Effect must remain strictly at 60% in both Light and Dark modes
      const intensityMatches = cssSrc.match(/--khata-pearl-intensity:\s*0\.6;/g) ?? [];
      assert.equal(intensityMatches.length, 2);

      // Extract the Glass Gloss :root (light) and :root.dark blocks
      const glossMarker = '/* Subtle Glass Gloss Tokens for Colored Interactive Elements';
      const glossStart = cssSrc.indexOf(glossMarker);
      assert.ok(glossStart >= 0, 'Glass Gloss token section should exist');
      const glossEnd = cssSrc.indexOf('@layer base {', glossStart);
      assert.ok(glossEnd > glossStart);
      const glossSection = cssSrc.slice(glossStart, glossEnd);

      const lightBlock = glossSection.match(/:root\s*\{([^}]*)\}/)?.[1] ?? '';
      const darkBlock = glossSection.match(/:root\.dark\s*\{([^}]*)\}/)?.[1] ?? '';
      for (const token of [
        '--khata-glass-gloss-overlay',
        '--khata-glass-gloss-soft-overlay',
        '--khata-glass-gloss-band',
        '--khata-glass-gloss-edge',
      ]) {
        assert.ok(lightBlock.includes(token), `Light Glass Gloss block missing ${token}`);
        assert.ok(darkBlock.includes(token), `Dark Glass Gloss block missing ${token}`);
      }

      const getClassBlock = (selector: string): string => {
        const idx = cssSrc.indexOf(`${selector} {`);
        assert.ok(idx >= 0, `Missing CSS rule ${selector}`);
        const end = cssSrc.indexOf('}', idx);
        return cssSrc.slice(idx, end + 1);
      };

      // Solid colored interactive classes must layer Glass Gloss over Pearl sheen + opaque theme color
      for (const cls of ['.khata-btn-primary', '.khata-tab-active', '.khata-nav-bubble', '.khata-switch-on']) {
        const block = getClassBlock(cls);
        assert.ok(block.includes('background-color: var(--khata-accent);'), `${cls} must keep solid accent background`);
        assert.ok(block.includes('--khata-glass-gloss-overlay'), `${cls} should apply curved gloss overlay`);
        assert.ok(block.includes('--khata-glass-gloss-band'), `${cls} should apply horizon gloss band`);
        assert.ok(block.includes('--khata-glass-gloss-edge'), `${cls} should apply subtle edge depth`);
        assert.ok(block.includes('--khata-pearl-'), `${cls} must preserve Pearl Effect`);
        assert.equal(block.includes('backdrop-filter'), false, `${cls} must not blur or become frosted`);
      }

      // Soft colored interactive controls must layer soft Glass Gloss over Pearl sheen
      for (const cls of ['.khata-btn-soft', '.khata-option-active']) {
        const block = getClassBlock(cls);
        assert.ok(block.includes('background-color: var(--khata-accent-soft);'), `${cls} must keep theme soft color`);
        assert.ok(block.includes('--khata-glass-gloss-soft-overlay'), `${cls} should apply soft gloss overlay`);
        assert.ok(block.includes('--khata-pearl-'), `${cls} must preserve Pearl Effect`);
        assert.equal(block.includes('backdrop-filter'), false, `${cls} must not become frosted`);
      }

      // Non-target / plain / content surfaces must NOT receive Glass Gloss
      for (const cls of ['.khata-card', '.khata-card-interactive', '.khata-surface-muted', '.khata-header', '.khata-nav-pill', '.khata-badge-accent']) {
        const block = getClassBlock(cls);
        assert.equal(block.includes('--khata-glass-gloss-'), false, `${cls} must not receive Glass Gloss`);
      }

      // Dynamic sliding bottom navigation bubble remains intact
      assert.ok(appSrc.includes('khata-nav-bubble'));
      assert.ok(appSrc.includes('translateX(${activeNavIndex * 100}%)'));
    });

    await test('Medium Glass Gloss Logo preserves original artwork across internal logos, favicon, and all 7 Android dynamic launcher icons', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const cssSrc = readSrc('src/index.css');
      const splashSrc = readSrc('src/components/SplashLogo.tsx');
      const faviconSrc = readSrc('public/icon.svg');

      // 1. Pearl Effect stays strictly at 60% and Logo Medium Glass Gloss tokens are independent
      assert.equal((cssSrc.match(/--khata-pearl-intensity:\s*0\.6;/g) ?? []).length, 2);
      for (const token of [
        '--khata-logo-gloss-intensity: 0.55;',
        '--khata-logo-gloss-top-opacity: 0.44;',
        '--khata-logo-gloss-mid-opacity: 0.16;',
        '--khata-logo-gloss-horizon-opacity: 0.22;',
        '--khata-logo-gloss-sheen-opacity: 0.1;',
        '--khata-logo-gloss-depth-opacity: 0.18;',
        '--khata-logo-gloss-rim-top: 0.52;',
        '--khata-logo-gloss-rim-bottom: 0.16;',
      ]) {
        assert.ok(cssSrc.includes(token), `Missing independent logo gloss token: ${token}`);
      }

      // 2. Reusable LogoGlossDefs + LogoGlossSurface shared across BrandMark & SplashLogo with unique IDs
      assert.ok(splashSrc.includes('const LogoGlossDefs:'));
      assert.ok(splashSrc.includes('const LogoGlossSurface:'));
      assert.equal((splashSrc.match(/<LogoGlossDefs idPrefix=\{idPrefix\} \/>/g) ?? []).length, 2);
      assert.equal((splashSrc.match(/<LogoGlossSurface idPrefix=\{idPrefix\} \/>/g) ?? []).length, 2);
      assert.equal((splashSrc.match(/React\.useId\(\)/g) ?? []).length, 2);

      // Original logo geometry paths must remain 100% unchanged (2 occurrences each: BrandMark + SplashLogo)
      assert.equal(
        (splashSrc.match(/M16 23c5\.5 0 11 1\.3 16 4 5-2\.7 10\.5-4 16-4v22c-5\.5 0-11 1\.2-16 3\.5C27 46\.2 21\.5 45 16 45V23z/g) ?? []).length,
        2
      );
      assert.equal(
        (splashSrc.match(/M24 14h16a2\.5 2\.5 0 0 1 2\.5 2\.5V33l-2\.6-2-2\.6 2-2\.6-2-2\.7 2-2\.6-2-2\.6 2-2\.8-2V16\.5A2\.5 2\.5 0 0 1 24 14z/g) ?? []).length,
        2
      );
      assert.equal((splashSrc.match(/d="M41\.2 44l1\.9 1\.9 3\.7-3\.7"/g) ?? []).length, 2);

      // 3. Favicon SVG includes matching Medium Glass Gloss behind original artwork
      assert.ok(faviconSrc.includes('id="kp-gloss-dome"'));
      assert.ok(faviconSrc.includes('id="kp-gloss-horizon"'));
      assert.ok(faviconSrc.includes('id="kp-gloss-depth"'));
      assert.ok(faviconSrc.includes('id="kp-gloss-rim"'));
      assert.ok(faviconSrc.includes('clip-path="url(#kp-clip)"'));
      assert.ok(faviconSrc.includes('M126 176c44 0 88 10 130 30'));

      // 4. Shared Android Medium Glass Gloss overlay & default Emerald adaptive vector icon
      const glossOverlay = readSrc('android/app/src/main/res/drawable/ic_launcher_gloss_overlay.xml');
      const glossArc = readSrc('android/app/src/main/res/drawable/ic_launcher_gloss_arc.xml');
      assert.ok(glossOverlay.includes('android:type="radial"'));
      assert.ok(glossOverlay.includes('android:gradientRadius="56%"'));
      assert.ok(glossOverlay.includes('android:angle="270"'));
      assert.ok(glossOverlay.includes('@drawable/ic_launcher_gloss_arc'));
      assert.ok(glossArc.includes('<vector'));
      assert.ok(glossArc.includes('android:fillColor="#12FFFFFF"'));

      for (const mipmapXmlPath of [
        'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
        'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
        'android/app/src/main/res/mipmap-anydpi/ic_launcher.xml',
        'android/app/src/main/res/mipmap-anydpi/ic_launcher_round.xml',
      ]) {
        const xml = readSrc(mipmapXmlPath);
        assert.ok(xml.includes('@drawable/ic_launcher_bg_default'), `${mipmapXmlPath} should use vector default bg`);
        assert.ok(xml.includes('@drawable/ic_launcher_fg_default'), `${mipmapXmlPath} should use vector default fg`);
      }

      // All 7 theme launcher icons keep original theme gradients + shared Medium Glass Gloss overlay + exact vector artwork
      for (const theme of ['default', 'blue', 'violet', 'gold', 'turquoise', 'midnight', 'cream']) {
        const bgXml = readSrc(`android/app/src/main/res/drawable/ic_launcher_bg_${theme}.xml`);
        const fgXml = readSrc(`android/app/src/main/res/drawable/ic_launcher_fg_${theme}.xml`);
        assert.ok(bgXml.includes('<layer-list'), `${theme} bg should use layer-list`);
        assert.ok(bgXml.includes('android:angle="315"'), `${theme} bg should preserve original diagonal gradient`);
        assert.ok(bgXml.includes('@drawable/ic_launcher_gloss_overlay'), `${theme} bg should apply shared gloss overlay`);
        assert.ok(fgXml.includes('M16,23c5.5,0 11,1.3 16,4'), `${theme} fg should preserve exact open-book geometry`);
        assert.ok(fgXml.includes('M24,14h16a2.5,2.5'), `${theme} fg should preserve exact receipt strip geometry`);
        assert.ok(fgXml.includes('M41.2,44l1.9,1.9 3.7,-3.7'), `${theme} fg should preserve exact checkmark geometry`);
      }
    });

    await test('Interactive colored buttons remove outer glow/bloom and apply refined theme-aware glass edge highlights', async () => {
      const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');

      // Pearl Effect remains strictly at 60% in both Light & Dark modes
      assert.equal((cssSrc.match(/--khata-pearl-intensity:\s*0\.6;/g) ?? []).length, 2);

      // No colored outer glow (--khata-accent-ring) in primary button shadows
      const primaryShadowLines = cssSrc
        .split('\n')
        .filter((line) => line.includes('--khata-pearl-primary-shadow:'));
      assert.equal(primaryShadowLines.length, 2);
      for (const line of primaryShadowLines) {
        assert.equal(line.includes('--khata-accent-ring'), false, 'Primary button shadow must not emit colored outer glow');
      }

      // Glass edge tokens define crisp inset specular top, lower bevel, and theme-aware inner rim
      const edgeLines = cssSrc
        .split('\n')
        .filter((line) => line.includes('--khata-glass-gloss-edge:'));
      assert.equal(edgeLines.length, 2);
      for (const line of edgeLines) {
        assert.ok(line.includes('inset 0 1px 0 rgba(255, 255, 255,'), 'Must include crisp top specular edge');
        assert.ok(line.includes('inset 0 -1px 0 rgba(0, 0, 0,'), 'Must include restrained bottom bevel');
        assert.ok(line.includes('var(--khata-accent-border)'), 'Must include theme-aware inner glass edge');
        assert.equal(line.includes('--khata-accent-ring'), false, 'Must not emit colored outer bloom');
      }

      const softEdgeLines = cssSrc
        .split('\n')
        .filter((line) => line.includes('--khata-glass-gloss-soft-edge:'));
      assert.equal(softEdgeLines.length, 2);

      const getClassBlock = (selector: string): string => {
        const idx = cssSrc.indexOf(`${selector} {`);
        assert.ok(idx >= 0, `Missing CSS rule ${selector}`);
        const end = cssSrc.indexOf('}', idx);
        return cssSrc.slice(idx, end + 1);
      };

      // Button/tab/nav/switch/calc classes must NOT use colored outer glow (--khata-accent-ring)
      for (const cls of [
        '.khata-btn-primary',
        '.khata-btn-soft',
        '.khata-tab-active',
        '.khata-option-active',
        '.khata-switch-on',
        '.khata-nav-bubble',
        '.khata-calc-key-op',
        '.khata-calc-key-eq',
      ]) {
        const block = getClassBlock(cls);
        assert.equal(block.includes('--khata-accent-ring'), false, `${cls} must not emit colored outer glow`);
      }

      // Soft controls apply --khata-glass-gloss-soft-edge
      assert.ok(getClassBlock('.khata-btn-soft').includes('--khata-glass-gloss-soft-edge'));
      assert.ok(getClassBlock('.khata-option-active').includes('--khata-glass-gloss-soft-edge'));

      // Solid controls keep solid gloss overlay + band + crisp edge
      for (const cls of ['.khata-btn-primary', '.khata-tab-active', '.khata-nav-bubble', '.khata-switch-on']) {
        const block = getClassBlock(cls);
        assert.ok(block.includes('--khata-glass-gloss-overlay'));
        assert.ok(block.includes('--khata-glass-gloss-band'));
        assert.ok(block.includes('--khata-glass-gloss-edge'));
      }
    });

    await test('Main app login fingerprint success indicator animates circle then checkmark with theme-adaptive Light/Dark colors without affecting other auth flows', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const cssSrc = readSrc('src/index.css');
      const authSrc = readSrc('src/components/AuthGateModal.tsx');
      const appSrc = readSrc('src/App.tsx');

      // 1. Light Theme: pure white fill + active theme accent outline & checkmark
      assert.ok(cssSrc.includes('.khata-bio-success-fill {\n  fill: #ffffff;'));
      assert.ok(cssSrc.includes('.khata-bio-success-ring {\n  stroke: var(--khata-accent, #059669);'));
      assert.ok(cssSrc.includes('.khata-bio-success-check {\n  stroke: var(--khata-accent, #059669);'));

      // 2. Dark Theme: active theme accent fill & outline + pure white checkmark
      assert.ok(cssSrc.includes('html.dark .khata-bio-success-fill {\n  fill: var(--khata-accent, #059669);'));
      assert.ok(cssSrc.includes('html.dark .khata-bio-success-ring {\n  stroke: var(--khata-accent, #059669);'));
      assert.ok(cssSrc.includes('html.dark .khata-bio-success-check {\n  stroke: #ffffff;'));

      // 3. Progressive stroke drawing: circle (0->460ms) then checkmark (480ms->820ms), rounded ends, no bounce/spin/glow
      assert.ok(cssSrc.includes('@keyframes khata-bio-circle-draw'));
      assert.ok(cssSrc.includes('@keyframes khata-bio-check-draw'));
      assert.ok(cssSrc.includes('stroke-dasharray: 239;'));
      assert.ok(cssSrc.includes('stroke-dasharray: 48;'));
      assert.ok(cssSrc.includes('460ms cubic-bezier(0.22, 1, 0.36, 1) forwards'));
      assert.ok(cssSrc.includes('340ms cubic-bezier(0.22, 1, 0.36, 1) 480ms forwards'));
      assert.ok(cssSrc.includes('strokeLinecap="round"') || authSrc.includes('strokeLinecap="round"'));
      assert.ok(authSrc.includes('strokeLinejoin="round"'));
      assert.ok(cssSrc.includes('@media (prefers-reduced-motion: reduce)'));

      // 4. Scoped strictly to genuine biometric success on mode === 'app-lock'
      assert.ok(authSrc.includes("if (mode === 'app-lock') {\n          setBioSuccess(true);"));
      assert.equal((authSrc.match(/setBioSuccess\(true\)/g) ?? []).length, 1);
      assert.ok(authSrc.includes('{bioSuccess && mode === \'app-lock\' ? ('));
      assert.ok(authSrc.includes('window.clearTimeout(bioTimerRef.current);'));
      assert.ok(authSrc.includes('const ok = await authenticateWithBiometrics(subtitle, security.webCredentialId);'));
      assert.ok(authSrc.includes('Biometric check not completed. Enter your PIN below.'));
      assert.ok(authSrc.includes('Biometric authentication failed. Please try again.'));

      // 5. Verify App.tsx keeps mode='app-lock' solely for main login screen and action-verify for internal checks
      assert.equal((appSrc.match(/mode="app-lock"/g) ?? []).length, 1);
      assert.equal((appSrc.match(/mode="action-verify"/g) ?? []).length, 3);
    });

    await test('Five scoped enhancements: red in-bill badge, Custom sort with separate Loose/Packed order, reused Khata list for Udhar popup, and shared BillingProductList in Edit Invoice', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const billingListSrc = readSrc('src/components/BillingProductList.tsx');
      const khataListSrc = readSrc('src/components/KhataCustomerList.tsx');
      const khataViewSrc = readSrc('src/components/KhataView.tsx');
      const cartPanelSrc = readSrc('src/components/CartPanel.tsx');
      const editInvoiceSrc = readSrc('src/components/EditInvoiceModal.tsx');
      const appSrc = readSrc('src/App.tsx');

      // 1. Product Added badge: red color ONLY, wording & typography preserved
      assert.ok(billingListSrc.includes('className="text-red-600 dark:text-red-400 font-bold tabular-nums"'));
      assert.ok(billingListSrc.includes("{isLoose ? `${inCartCount}× in bill` : `${inCartCount} in bill`}"));

      // 2. Exact sorting button label "Custom" alongside Best Selling & A-Z (no extra labels like "Arrangement")
      assert.ok(billingListSrc.includes('>Custom<') || />\s*Custom\s*<\/button>/.test(billingListSrc));
      assert.equal(billingListSrc.includes('Custom Arrangement'), false);
      assert.ok(billingListSrc.includes('LONG_PRESS_DELAY_MS'));
      assert.ok(billingListSrc.includes("sortMode !== 'custom'"));
      assert.ok(billingListSrc.includes('createPortal('));
      assert.ok(billingListSrc.includes('buildOrderedGridSlots('));
      assert.ok(billingListSrc.includes('resolveStableGridTargetIndex('));
      assert.ok(billingListSrc.includes('data-product-slot-id={p.id}'));
      assert.ok(billingListSrc.includes('node.offsetLeft'));
      assert.equal(billingListSrc.includes('REORDER_COOLDOWN_MS'), false);
      assert.ok(billingListSrc.includes('computeEdgeAutoScrollDelta('));
      assert.ok(billingListSrc.includes('findNearestScrollContainer('));
      assert.ok(billingListSrc.includes('layout="position"'));
      assert.ok(billingListSrc.includes("phase: 'dropping'"));
      assert.ok(billingListSrc.includes("activeDragRef.current.lastClientX - activeDragRef.current.offsetX"));

      // Pure math verification: graduated edge-triggered auto-scroll
      assert.equal(computeEdgeAutoScrollDelta(400, 100, 700, 88, 18), 0); // middle = no scroll
      const mildUp = computeEdgeAutoScrollDelta(170, 100, 700, 88, 18); // near upper edge
      const strongUp = computeEdgeAutoScrollDelta(104, 100, 700, 88, 18); // very close to upper edge
      assert.ok(mildUp < 0);
      assert.ok(strongUp < mildUp); // accelerates smoothly closer to edge
      const mildDown = computeEdgeAutoScrollDelta(630, 100, 700, 88, 18);
      const strongDown = computeEdgeAutoScrollDelta(696, 100, 700, 88, 18);
      assert.ok(mildDown > 0);
      assert.ok(strongDown > mildDown);

      // Pure math verification: 2D grid slots with hysteresis prevent oscillation/shuffling
      const gridSlots = buildOrderedGridSlots([
        // Row 1 (shuffled input order confirms reading-order sort)
        { left: 112, right: 212, top: 0, bottom: 90 },   // slot 1
        { left: 0, right: 100, top: 0, bottom: 90 },     // slot 0
        { left: 224, right: 324, top: 0, bottom: 90 },   // slot 2
        // Row 2
        { left: 0, right: 100, top: 102, bottom: 192 },  // slot 3
        { left: 112, right: 212, top: 102, bottom: 192 },// slot 4
        { left: 224, right: 324, top: 102, bottom: 192 },// slot 5
      ]);
      assert.deepEqual(gridSlots.map((s) => s.left), [0, 112, 224, 0, 112, 224]);
      // 1. Pausing over current slot stays put
      assert.equal(resolveStableGridTargetIndex(50, 45, 0, gridSlots), 0);
      // 2. Slight boundary jitter around the seam between slot 0 & slot 1 does NOT oscillate
      assert.equal(resolveStableGridTargetIndex(105, 45, 0, gridSlots), 0);
      assert.equal(resolveStableGridTargetIndex(118, 45, 0, gridSlots), 0);
      // 3. Deliberately crossing into slot 1's inner activation zone moves horizontally to 1
      assert.equal(resolveStableGridTargetIndex(162, 45, 0, gridSlots), 1);
      // 4. Pausing at that exact point AFTER moving to slot 1 stays rock-solid at 1 (no swap-back!)
      assert.equal(resolveStableGridTargetIndex(162, 45, 1, gridSlots), 1);
      // 5. Small jitter back across the left edge of slot 1 does NOT bounce back to 0
      assert.equal(resolveStableGridTargetIndex(108, 45, 1, gridSlots), 1);
      assert.equal(resolveStableGridTargetIndex(96, 45, 1, gridSlots), 1);
      // 6. Vertical multi-row move from row 1 col 1 (index 1) to row 2 col 2 (index 5)
      assert.equal(resolveStableGridTargetIndex(274, 147, 1, gridSlots), 5);
      // 7. Dragging above top clamps to start (0); below bottom clamps to end (5)
      assert.equal(resolveStableGridTargetIndex(160, -40, 4, gridSlots), 0);
      assert.equal(resolveStableGridTargetIndex(10, 260, 1, gridSlots), 5);
      // 8. Scroll offset simulation: same finger Y with shifted gridRect.top yields localY += scrollDelta
      assert.equal(resolveStableGridTargetIndex(50, 147, 0, gridSlots), 3);

      // Pure math verification: live drop target helper strictly respects Loose/Packed separation
      const rects = [
        { id: 'l1', type: 'loose' as const, rect: { left: 0, right: 100, top: 0, bottom: 100 } },
        { id: 'l2', type: 'loose' as const, rect: { left: 112, right: 212, top: 0, bottom: 100 } },
        { id: 'p1', type: 'packed' as const, rect: { left: 0, right: 100, top: 112, bottom: 212 } },
      ];
      assert.equal(resolveLiveDropTargetId(150, 50, 'l1', 'loose', rects), 'l2'); // direct hit same type
      assert.equal(resolveLiveDropTargetId(106, 50, 'l1', 'loose', rects), 'l2'); // small gap same type
      assert.equal(resolveLiveDropTargetId(50, 150, 'l1', 'loose', rects), null); // never crosses into packed
      assert.equal(resolveLiveDropTargetId(50, 50, 'l1', 'loose', rects), null); // ignores self
      assert.equal(resolveLiveDropTargetId(400, 400, 'l1', 'loose', rects), null); // ignores far outside

      // Separate persistent Loose & Packed sorting behavior
      const items: Product[] = [
        { id: 'l1', name: 'Atta', type: 'loose', price: 140, costPrice: 120, stock: 20, lowLimit: 5 },
        { id: 'l2', name: 'Chini', type: 'loose', price: 160, costPrice: 140, stock: 20, lowLimit: 5 },
        { id: 'l3', name: 'Daal', type: 'loose', price: 320, costPrice: 280, stock: 10, lowLimit: 2 },
        { id: 'p1', name: 'Biscuit', type: 'packed', price: 50, costPrice: 40, stock: 30, lowLimit: 5 },
        { id: 'p2', name: 'Soap', type: 'packed', price: 120, costPrice: 100, stock: 15, lowLimit: 3 },
        { id: 'p3', name: 'Tea', type: 'packed', price: 350, costPrice: 300, stock: 12, lowLimit: 2 },
      ];
      assert.equal(normalizePosSortMode('custom'), 'custom');
      assert.equal(normalizePosSortMode('unknown'), 'best_selling');
      assert.deepEqual(normalizeCustomProductOrder(null), { loose: [], packed: [] });

      const customOrder = {
        loose: ['l3', 'l1'], // l2 unlisted -> appended alphabetically after l3, l1
        packed: ['p3', 'p2'], // p1 unlisted -> appended alphabetically after p3, p2
      };
      const customSorted = sortPosProducts(items, [], 'custom', customOrder);
      assert.deepEqual(
        customSorted.filter((p) => p.type === 'loose').map((p) => p.id),
        ['l3', 'l1', 'l2']
      );
      assert.deepEqual(
        customSorted.filter((p) => p.type === 'packed').map((p) => p.id),
        ['p3', 'p2', 'p1']
      );
      // Reordering packed does NOT alter loose order
      assert.deepEqual(moveProductIdInOrder(['p3', 'p2', 'p1'], 'p1', 'p3'), ['p1', 'p3', 'p2']);

      // Persist & restore posSortMode='custom' and customProductOrder via normalizeKiranaState & SQLite sync
      const customState = createEmptyStoreState();
      customState.products = items;
      customState.posSortMode = 'custom';
      customState.customProductOrder = customOrder;
      const validated = validateBackupData(customState);
      assert.equal(validated.ok, true);
      const normalized = normalizeKiranaState(customState);
      assert.equal(normalized.posSortMode, 'custom');
      assert.deepEqual(normalized.customProductOrder, customOrder);

      const syncRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'sync_custom_order_1' },
        body: JSON.stringify({
          shopName: 'Custom Order Store',
          posSortMode: 'custom',
          customProductOrder: customOrder,
          products: normalized.products,
          customers: [],
          bills: [],
        }),
      });
      assert.equal(syncRes.status, 200);
      const syncMeta = await syncRes.json();
      const restoreRes = await fetch(`${baseUrl}/api/store/restore`, {
        headers: {
          'X-Store-Id': syncMeta.storeId,
          Authorization: `Bearer ${syncMeta.syncSecret}`,
        },
      });
      assert.equal(restoreRes.status, 200);
      const { restore } = await restoreRes.json();
      assert.equal(restore.posSortMode, 'custom');
      assert.deepEqual(restore.customProductOrder, customOrder);

      // 3. Udhar customer selection popup reuses lower KhataCustomerList (no summary totals banner)
      assert.ok(khataListSrc.includes('sortCustomersByLatestTransaction'));
      assert.equal(khataListSrc.includes('Total Market Udhar'), false);
      assert.ok(khataViewSrc.includes('<KhataCustomerList'));
      assert.ok(cartPanelSrc.includes('<KhataCustomerList'));
      assert.ok(cartPanelSrc.includes("paymentMode === 'Udhar' ?"));

      // 4 & 5. Edit Invoice reuses BillingProductList with single shared posSortMode & customProductOrder
      assert.equal(editInvoiceSrc.includes('Quick-add product from store catalog'), false);
      assert.ok(editInvoiceSrc.includes('<BillingProductList'));
      assert.ok(appSrc.includes('<BillingProductList'));
      assert.ok(editInvoiceSrc.includes('sortMode={posSortMode}'));
      assert.ok(editInvoiceSrc.includes('customProductOrder={customProductOrder}'));
      assert.ok(appSrc.includes('posSortMode={posSortMode}'));
      assert.ok(appSrc.includes('customProductOrder={customProductOrder}'));
      assert.ok(appSrc.includes('onReorderCustomOrder={handleUpdateCustomProductOrder}'));
      assert.ok(khataViewSrc.includes('onChangePosSortMode={onChangePosSortMode}'));
      assert.ok(khataViewSrc.includes('onReorderCustomOrder={onReorderCustomOrder}'));
    });

    await test('Targeted Billing UI reorder, payment button labels, and settled Cash Sale / Account Sale Khata logic', async () => {
      const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const billingListSrc = readSrc('src/components/BillingProductList.tsx');
      const cartPanelSrc = readSrc('src/components/CartPanel.tsx');
      const khataViewSrc = readSrc('src/components/KhataView.tsx');
      const receiptModalSrc = readSrc('src/components/ReceiptModal.tsx');
      const receiptGenSrc = readSrc('src/utils/receiptGenerator.ts');
      const businessHistorySrc = readSrc('src/components/BusinessHistoryView.tsx');
      const appSrc = readSrc('src/App.tsx');

      // 1. Billing control vertical order: Search -> Sort -> Category -> Rate List PDF -> Product Grid
      const searchIdx = billingListSrc.indexOf('{/* 1. Search bar */}');
      const sortIdx = billingListSrc.indexOf('{/* 2. Sorting bar */}');
      const categoryIdx = billingListSrc.indexOf('{/* 3. Product category bar */}');
      const rateListIdx = billingListSrc.indexOf('{/* 4. Existing Rate List PDF button */}');
      const gridIdx = billingListSrc.indexOf('ref={gridRef}');
      assert.ok(searchIdx > 0 && sortIdx > searchIdx && categoryIdx > sortIdx && rateListIdx > categoryIdx && gridIdx > rateListIdx);

      // 2. Payment button display labels & underlying PaymentMode preservation
      assert.equal(formatPaymentModeLabel('Cash'), 'Cash by Hand');
      assert.equal(formatPaymentModeLabel('Online'), 'In Account');
      assert.equal(formatPaymentModeLabel('Udhar'), 'Udhar (Khata)');
      assert.ok(cartPanelSrc.includes('formatPaymentModeLabel(mode)'));
      assert.equal(cartPanelSrc.includes('JazzCash / Bank'), false);
      assert.ok(receiptModalSrc.includes('formatPaymentModeLabel(bill.paymentMode)'));
      assert.ok(businessHistorySrc.includes('formatPaymentModeLabel(b.paymentMode)'));
      assert.ok(receiptGenSrc.includes("modeBadge: 'CASH BY HAND · PAID'"));
      assert.ok(receiptGenSrc.includes("modeBadge: 'IN ACCOUNT · PAID'"));
      assert.ok(appSrc.includes('buildCheckoutLedgerEntries({'));
      assert.ok(khataViewSrc.includes('getLedgerEntryDisplayTitle(entry)'));

      // 3. Transaction logic with existing Udhar customer (initial balance = Rs. 1,000 DEBIT)
      const baseUdharEntry: LedgerEntry = {
        id: 'tx_prev_udhar',
        type: 'bill',
        date: '2026-12-17T10:00:00.000Z',
        amount: 1000,
        billId: 'B-900',
        paymentMode: 'Udhar',
        entrySource: 'pos_bill',
        items: [{ name: 'Atta', qtyLabel: '5 kg', total: 1000 }],
      };
      const baseAcc = computeLedgerAccounting([baseUdharEntry]);
      assert.equal(baseAcc.netBalance, 1000);
      assert.equal(baseAcc.totalSupplied, 1000);
      assert.equal(baseAcc.totalPayments, 0);

      // A. Cash by Hand bill for Rs. 450 -> 1 Cash Sale entry, no Udhar, no Payment Received, balance stays Rs. 1,000
      const cashEntries = buildCheckoutLedgerEntries({
        billId: 'B-901',
        dateIso: '2026-12-18T08:00:00.000Z',
        paymentMode: 'Cash',
        total: 450,
        paidAmount: 450,
        items: [{ name: 'Sugar', qtyLabel: '2 kg', total: 450 }],
        billEntryId: 'l_cash_901',
        attachmentId: 'att_l_cash_901',
        paymentEntryId: 'p_should_not_exist_901',
        themeAccentColor: '#059669',
      });
      assert.equal(cashEntries.length, 1);
      assert.equal(cashEntries[0].entrySource, 'cash_sale');
      assert.equal(cashEntries[0].paymentMode, 'Cash');
      assert.equal(cashEntries[0].attachmentId, 'att_l_cash_901');
      assert.equal(isSettledSaleLedgerEntry(cashEntries[0]), true);
      assert.equal(getLedgerEntryDisplayTitle(cashEntries[0]), 'Cash Sale');
      assert.equal(cashEntries.some((e) => e.type === 'payment'), false);

      const afterCashAcc = computeLedgerAccounting([...cashEntries, baseUdharEntry]);
      assert.equal(afterCashAcc.netBalance, 1000);
      assert.equal(afterCashAcc.totalSupplied, 1000);
      assert.equal(afterCashAcc.totalPayments, 0);
      assert.equal(afterCashAcc.computedLedger[0].runningNetBalance, 1000);

      // B. In Account bill for Rs. 600 -> 1 Account Sale entry, no Udhar, no Payment Received, balance stays Rs. 1,000
      const accountEntries = buildCheckoutLedgerEntries({
        billId: 'B-902',
        dateIso: '2026-12-18T09:00:00.000Z',
        paymentMode: 'Online',
        total: 600,
        paidAmount: 600,
        items: [{ name: 'Oil', qtyLabel: '1 ltr', total: 600 }],
        billEntryId: 'l_acc_902',
        attachmentId: 'att_l_acc_902',
        paymentEntryId: 'p_should_not_exist_902',
      });
      assert.equal(accountEntries.length, 1);
      assert.equal(accountEntries[0].entrySource, 'account_sale');
      assert.equal(accountEntries[0].paymentMode, 'Online');
      assert.equal(accountEntries[0].attachmentId, 'att_l_acc_902');
      assert.equal(isSettledSaleLedgerEntry(accountEntries[0]), true);
      assert.equal(getLedgerEntryDisplayTitle(accountEntries[0]), 'Account Sale');
      assert.equal(accountEntries.some((e) => e.type === 'payment'), false);

      const afterAccountAcc = computeLedgerAccounting([
        ...accountEntries,
        ...cashEntries,
        baseUdharEntry,
      ]);
      assert.equal(afterAccountAcc.netBalance, 1000);
      assert.equal(afterAccountAcc.totalSupplied, 1000);
      assert.equal(afterAccountAcc.totalPayments, 0);

      // C. Udhar (Khata) bill for Rs. 500 -> exactly 1 Ration Taken (Udhar), balance becomes Rs. 1,500
      const udharEntries = buildCheckoutLedgerEntries({
        billId: 'B-903',
        dateIso: '2026-12-18T10:00:00.000Z',
        paymentMode: 'Udhar',
        total: 500,
        paidAmount: 0,
        items: [{ name: 'Tea', qtyLabel: '1 pkt', total: 500 }],
        billEntryId: 'l_udhar_903',
        attachmentId: 'att_l_udhar_903',
        paymentEntryId: 'p_should_not_exist_903',
      });
      assert.equal(udharEntries.length, 1);
      assert.equal(udharEntries[0].entrySource, 'pos_bill');
      assert.equal(udharEntries[0].paymentMode, 'Udhar');
      assert.equal(getLedgerEntryDisplayTitle(udharEntries[0]), 'Ration Taken (Udhar)');
      assert.equal(udharEntries.some((e) => e.type === 'payment'), false);

      // D. Genuine Receive Cash repayment for Rs. 700 -> reduces balance from 1,500 to 800
      const receiveCashEntry: LedgerEntry = {
        id: 'p_repay_904',
        type: 'payment',
        date: '2026-12-18T11:00:00.000Z',
        amount: 700,
        note: 'Cash received',
      };
      const fullLedger = [
        receiveCashEntry,
        ...udharEntries,
        ...accountEntries,
        ...cashEntries,
        baseUdharEntry,
      ];
      const fullAcc = computeLedgerAccounting(fullLedger);
      assert.equal(fullAcc.totalSupplied, 1500); // 1000 + 500 (excludes 450 cash + 600 account)
      assert.equal(fullAcc.totalPayments, 700); // only genuine Receive Cash
      assert.equal(fullAcc.netBalance, 800);

      // Records summary counts Cash/Online settled sales ONCE (no double-count, no missed revenue)
      const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
      const testBills: Bill[] = [
        { id: 'B-900', date: '2026-12-17T10:00:00.000Z', paymentMode: 'Udhar', customerId: 'c_s1', customerName: 'Ali', total: 1000, paidAmount: 0, status: 'completed', items: [] },
        { id: 'B-901', date: '2026-12-18T08:00:00.000Z', paymentMode: 'Cash', customerId: 'c_s1', customerName: 'Ali', total: 450, paidAmount: 450, status: 'completed', items: [] },
        { id: 'B-902', date: '2026-12-18T09:00:00.000Z', paymentMode: 'Online', customerId: 'c_s1', customerName: 'Ali', total: 600, paidAmount: 600, status: 'completed', items: [] },
        { id: 'B-903', date: '2026-12-18T10:00:00.000Z', paymentMode: 'Udhar', customerId: 'c_s1', customerName: 'Ali', total: 500, paidAmount: 0, status: 'completed', items: [] },
      ];
      const testCustomer: Customer = {
        id: 'c_s1',
        name: 'Ali',
        phone: '03001234567',
        balance: fullAcc.netBalance,
        portalCode: 'ALI-901',
        ledger: fullLedger,
      };
      const todayMetrics = computeRecordsSummary(testBills, [testCustomer], 'today', nowMs);
      assert.equal(todayMetrics.totalDigitalSales, 450 + 600 + 500);
      assert.equal(todayMetrics.cashOnlineCollected, 450 + 600 + 700);
      assert.equal(todayMetrics.totalOutstandingUdhar, 800);

      // Receipt snapshot reconstruction preserves Cash / Online paymentMode & paidAmount even without bill row
      const cashSnap = buildBillSnapshotForLedgerEntry({
        customer: testCustomer,
        entry: cashEntries[0],
        bill: null,
      });
      assert.equal(cashSnap.paymentMode, 'Cash');
      assert.equal(cashSnap.paidAmount, 450);

      const accountSnap = buildBillSnapshotForLedgerEntry({
        customer: testCustomer,
        entry: accountEntries[0],
        bill: null,
      });
      assert.equal(accountSnap.paymentMode, 'Online');
      assert.equal(accountSnap.paidAmount, 600);

      // Edit settled Cash Sale invoice -> bill & paidAmount update to 550, customer balance stays 800 (difference = 0)
      const editRes = applyEditedInvoiceUpdate({
        customers: [testCustomer],
        bills: testBills,
        customerId: testCustomer.id,
        entryId: cashEntries[0].id,
        editedLines: [{ lineId: 'ln1', name: 'Sugar', type: 'loose', qty: 2.5, unit: 'kg', rate: 220 }],
      });
      assert.equal(editRes.ok, true);
      assert.equal(editRes.newTotal, 550);
      assert.equal(editRes.difference, 0);
      assert.equal(editRes.updatedBill?.paidAmount, 550);
      assert.equal(editRes.updatedBill?.paymentMode, 'Cash');
      assert.equal(editRes.updatedEntry?.entrySource, 'cash_sale');
      assert.equal(editRes.updatedCustomer?.balance, 800);

      // Delete settled Account Sale entry -> customer balance stays 800
      const delRes = deleteCustomerLedgerEntry(editRes.updatedCustomer!.ledger, accountEntries[0].id);
      assert.equal(delRes.found, true);
      assert.equal(delRes.accounting.netBalance, 800);

      // Backup validation, normalizeKiranaState, SQLite sync & shared portal HTML preserve settled sales
      const stateToPersist = createEmptyStoreState();
      stateToPersist.customers = [testCustomer];
      stateToPersist.bills = testBills;
      const validatedBackup = validateBackupData(stateToPersist);
      assert.equal(validatedBackup.ok, true);
      const normalizedState = normalizeKiranaState(stateToPersist, false);
      assert.equal(normalizedState.customers[0].balance, 800);
      assert.equal(
        normalizedState.customers[0].ledger.find((e) => e.id === cashEntries[0].id)?.entrySource,
        'cash_sale'
      );

      const syncRes = await fetch(`${baseUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': 'sync_settled_sales_1' },
        body: JSON.stringify({
          shopName: 'Settled Sale Store',
          products: [],
          customers: normalizedState.customers,
          bills: normalizedState.bills,
        }),
      });
      assert.equal(syncRes.status, 200);
      const syncMeta = await syncRes.json();
      const restoreRes = await fetch(`${baseUrl}/api/store/restore`, {
        headers: {
          'X-Store-Id': syncMeta.storeId,
          Authorization: `Bearer ${syncMeta.syncSecret}`,
        },
      });
      assert.equal(restoreRes.status, 200);
      const { restore } = await restoreRes.json();
      const restoredCust = restore.customers.find((c: Customer) => c.id === 'c_s1');
      assert.equal(restoredCust.balance, 800);
      assert.equal(restoredCust.ledger.filter((e: LedgerEntry) => e.billId === 'B-901').length, 1);
      assert.equal(restoredCust.ledger.filter((e: LedgerEntry) => e.billId === 'B-902').length, 1);
      assert.equal(
        restoredCust.ledger.find((e: LedgerEntry) => e.billId === 'B-901')?.entrySource,
        'cash_sale'
      );
      assert.equal(
        restoredCust.ledger.find((e: LedgerEntry) => e.billId === 'B-902')?.entrySource,
        'account_sale'
      );

      const portalHtml = renderSharedLedgerHtml({
        record: {
          storeId: syncMeta.storeId,
          businessName: 'Settled Sale Store',
          customerId: testCustomer.id,
          customerName: testCustomer.name,
          portalCode: testCustomer.portalCode,
          ledger: fullLedger,
          availableAttachmentIds: [],
          lastSynced: '2026-12-18T12:00:00.000Z',
        },
        token: 'tok_settled_test',
        baseUrl,
      });
      assert.ok(portalHtml.includes('Cash Sale'));
      assert.ok(portalHtml.includes('Account Sale'));
      assert.ok(portalHtml.includes('type-settled'));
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
