import { computeLedgerAccounting } from '../src/utils/ledgerAccounting.ts';
import type { PublicLedgerRecord } from './db/types.ts';

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPortalDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function renderRevokedPortalHtml(baseUrl: string): string {
  const safeOgImage = escapeHtml(`${baseUrl}/shared-ledger-preview.png`);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="KhataPOS · Ledger Link Unavailable" />
  <meta property="og:description" content="This personal customer ledger link is invalid or has been revoked by the business owner." />
  <meta property="og:image" content="${safeOgImage}" />
  <title>Ledger Link Unavailable · KhataPOS</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { margin: 0; min-height: 100dvh; background: #f4f5f7; color: #0f172a; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 440px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 20px; padding: 28px 24px; text-align: center; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08); }
    .badge { display: inline-block; padding: 6px 12px; border-radius: 999px; background: #fee2e2; color: #b91c1c; font-size: 12px; font-weight: 700; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 800; }
    p { margin: 0; font-size: 14px; line-height: 1.55; color: #475569; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Link Revoked or Invalid</div>
    <h1>Ledger Access Unavailable</h1>
    <p>This personal Khata link is no longer active. Please contact the store owner to request a new updated ledger link.</p>
  </main>
</body>
</html>`;
}

export function renderSharedLedgerHtml(params: {
  record: PublicLedgerRecord;
  token: string;
  baseUrl: string;
}): string {
  const { record, token, baseUrl } = params;
  const acc = computeLedgerAccounting(record.ledger);
  const availableAttSet = new Set(record.availableAttachmentIds || []);
  const canonicalUrl = `${baseUrl}/shared-ledger?token=${encodeURIComponent(token)}`;
  const ogImageUrl = `${baseUrl}/shared-ledger-preview.png`;

  const ogTitle = `${record.businessName} · ${record.customerName} (${acc.formattedSummary})`;
  const ogDescription = `Personal Khata Statement for ${record.customerName} (ID: ${record.portalCode}). Current Balance: ${acc.formattedSummary}. Total Paid: Rs. ${acc.totalPayments.toLocaleString('en-US')} | Goods Supplied: Rs. ${acc.totalSupplied.toLocaleString('en-US')}.`;

  const statusColors =
    acc.status === 'CREDIT'
      ? { bg: '#ecfdf5', border: '#a7f3d0', text: '#047857', pill: '#d1fae5', label: 'Customer View' }
      : acc.status === 'DEBIT'
        ? { bg: '#fff1f2', border: '#fecdd3', text: '#dc2626', pill: '#ffe4e6', label: 'Customer View' }
        : { bg: '#f8fafc', border: '#cbd5e1', text: '#475569', pill: '#e2e8f0', label: 'Customer View' };

  const plainBalanceText = `Rs. ${acc.absAmount.toLocaleString('en-US')}`;

  const entriesHtml =
    acc.computedLedger.length === 0
      ? `<div class="empty-box">No transactions have been recorded in this ledger yet.</div>`
      : acc.computedLedger
          .map((entry) => {
            const isManualUdhar = entry.entrySource === 'manual_udhar';
            const isCashSale = entry.entrySource === 'cash_sale';
            const isAccountSale = entry.entrySource === 'account_sale';
            const isSettledSale = isCashSale || isAccountSale;
            const isBill = entry.type === 'bill' && !isSettledSale;
            const typeTitle = isCashSale
              ? 'Cash Sale'
              : isAccountSale
                ? 'Account Sale'
                : isManualUdhar
                  ? 'Ration Taken (Manual Udhar)'
                  : isBill
                    ? 'Ration Taken (Udhar)'
                    : 'Payment Received';
            const signPrefix = isSettledSale ? '' : isBill ? '+ ' : '- ';
            const typeClass = isSettledSale ? 'type-settled' : isBill ? 'type-bill' : 'type-pay';
            const amtClass = isSettledSale ? 'amt-settled' : isBill ? 'amt-debit' : 'amt-credit';
            const runClass =
              entry.runningStatus === 'CREDIT'
                ? 'run-credit'
                : entry.runningStatus === 'DEBIT'
                  ? 'run-debit'
                  : 'run-zero';

            const itemsBlock =
              entry.items && entry.items.length > 0
                ? `<div class="items-list">${entry.items
                    .map(
                      (item) =>
                        `<div class="item-row"><span>${escapeHtml(item.name)} (${escapeHtml(
                          item.qtyLabel
                        )})</span><strong>Rs. ${Math.round(item.total).toLocaleString('en-US')}</strong></div>`
                    )
                    .join('')}</div>`
                : entry.note
                  ? `<p class="entry-note">${escapeHtml(entry.note)}</p>`
                  : '';

            const hasAttachment = Boolean(entry.attachmentId && availableAttSet.has(entry.attachmentId));
            const attachmentLabel =
              entry.attachmentType === 'MANUAL_UDHAR_BILL'
                ? 'Handwritten Udhar Bill'
                : 'Digital Receipt';
            const attachmentBlock = hasAttachment
              ? `<div class="att-row">
                  <button type="button" class="att-btn" data-att-id="${escapeHtml(entry.attachmentId!)}" data-att-title="${escapeHtml(attachmentLabel)}">
                    <img class="att-thumb" src="${escapeHtml(`/api/shared-ledger/attachment?token=${encodeURIComponent(token)}&attachmentId=${encodeURIComponent(entry.attachmentId!)}&raw=1`)}" alt="${escapeHtml(attachmentLabel)}" loading="lazy" />
                    <span class="att-text">${escapeHtml(attachmentLabel)} · Tap to View</span>
                  </button>
                </div>`
              : '';

            return `<article class="entry-card">
              <div class="entry-top">
                <span class="entry-type ${typeClass}">${typeTitle}</span>
                <span class="entry-amt ${amtClass}">${signPrefix}Rs. ${entry.amount.toLocaleString('en-US')}</span>
              </div>
              <div class="entry-meta">
                <span>${escapeHtml(formatPortalDate(entry.date))}</span>
                <span class="run-badge ${runClass}">Bal: Rs. ${entry.runningAbsAmount.toLocaleString('en-US')}</span>
              </div>
              ${itemsBlock}
              ${attachmentBlock}
            </article>`;
          })
          .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#047857" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(ogTitle)}</title>
  <meta name="description" content="${escapeHtml(ogDescription)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${escapeHtml(record.businessName)}" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDescription)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:image" content="${escapeHtml(ogImageUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(ogTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(ogDescription)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />
  <link rel="icon" type="image/png" href="${escapeHtml(baseUrl)}/pwa-192x192.png" />
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    body { margin: 0; background: #f4f5f7; color: #0f172a; -webkit-font-smoothing: antialiased; }
    .header { background: #047857; color: #ffffff; padding: 18px 16px 22px; }
    .container { width: 100%; max-width: 640px; margin: 0 auto; }
    .header-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; margin: 0; }
    .readonly-pill { background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.28); color: #ffffff; padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap; }
    .cust-row { margin-top: 12px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .cust-name { font-size: 16px; font-weight: 700; }
    .cust-sub { font-size: 12px; color: #d1fae5; margin-top: 2px; font-variant-numeric: tabular-nums; }
    .main { padding: 16px; margin-top: -10px; }
    .balance-card { background: ${statusColors.bg}; border: 1.5px solid ${statusColors.border}; border-radius: 18px; padding: 18px; text-align: center; box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04); }
    .status-pill { display: inline-block; background: ${statusColors.pill}; color: ${statusColors.text}; font-size: 11px; font-weight: 800; padding: 4px 10px; border-radius: 999px; letter-spacing: 0.02em; }
    .balance-amt { font-size: 30px; font-weight: 800; color: ${statusColors.text}; margin-top: 8px; font-variant-numeric: tabular-nums; }
    .totals-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 14px; }
    .total-box { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 12px; text-align: left; }
    .total-label { font-size: 11px; font-weight: 600; color: #64748b; display: block; }
    .total-val { font-size: 16px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; display: block; }
    .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 18px 0 6px; }
    .section-title { font-size: 12px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.04em; margin: 0; }
    .refresh-btn { min-height: 36px; padding: 6px 12px; border-radius: 10px; border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a; font-size: 12px; font-weight: 700; cursor: pointer; }
    .refresh-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .sync-note { font-size: 11px; color: #64748b; margin-bottom: 12px; font-variant-numeric: tabular-nums; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .live-dot { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: #047857; }
    .dot-circle { width: 7px; height: 7px; border-radius: 999px; background: #10b981; display: inline-block; }
    .error-banner { display: none; padding: 10px 12px; border-radius: 12px; background: #fee2e2; color: #b91c1c; font-size: 12px; font-weight: 600; margin-bottom: 12px; }
    .entries-wrap { display: flex; flex-direction: column; gap: 10px; }
    .entry-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px; }
    .entry-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .entry-type { font-size: 12px; font-weight: 800; }
    .type-bill { color: #b91c1c; }
    .type-pay { color: #047857; }
    .type-settled { color: #0369a1; }
    .entry-amt { font-size: 15px; font-weight: 800; font-variant-numeric: tabular-nums; }
    .amt-debit { color: #dc2626; }
    .amt-credit { color: #047857; }
    .amt-settled { color: #334155; }
    .entry-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 5px; font-size: 11px; color: #64748b; font-variant-numeric: tabular-nums; }
    .run-badge { font-weight: 700; padding: 2px 8px; border-radius: 999px; font-size: 11px; }
    .run-credit { background: #ecfdf5; color: #047857; }
    .run-debit { background: #fff1f2; color: #dc2626; }
    .run-zero { background: #f1f5f9; color: #475569; }
    .items-list { margin-top: 10px; padding-top: 10px; border-top: 1px dashed #e2e8f0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #334155; }
    .item-row { display: flex; justify-content: space-between; gap: 10px; font-variant-numeric: tabular-nums; }
    .entry-note { margin: 8px 0 0; font-size: 12px; color: #475569; }
    .att-row { margin-top: 10px; padding-top: 8px; border-top: 1px solid #f1f5f9; }
    .att-btn { width: 100%; display: flex; align-items: center; gap: 10px; padding: 7px 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; cursor: pointer; text-align: left; }
    .att-btn:hover { background: #ecfdf5; border-color: #a7f3d0; }
    .att-thumb { width: 38px; height: 38px; object-fit: cover; border-radius: 7px; border: 1px solid #cbd5e1; background: #ffffff; flex-shrink: 0; }
    .att-text { font-size: 12px; font-weight: 700; color: #047857; }
    .empty-box { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px 16px; text-align: center; color: #64748b; font-size: 13px; }
    .footer { text-align: center; padding: 22px 16px 32px; font-size: 11px; color: #64748b; }
    .modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.78); display: none; align-items: center; justify-content: center; padding: 16px; z-index: 90; }
    .modal-backdrop.open { display: flex; }
    .modal-box { background: #ffffff; border-radius: 18px; width: 100%; max-width: 520px; max-height: 90dvh; overflow: hidden; display: flex; flex-direction: column; box-shadow: 0 24px 48px rgba(0,0,0,0.3); }
    .modal-head { padding: 12px 16px; border-bottom: 1px solid #e2e8f0; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .modal-title { font-size: 14px; font-weight: 800; margin: 0; color: #0f172a; }
    .modal-close { min-width: 34px; min-height: 34px; border-radius: 999px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 16px; font-weight: 700; cursor: pointer; color: #334155; }
    .modal-body { padding: 12px; overflow: auto; text-align: center; background: #f8fafc; }
    .modal-body img { max-width: 100%; height: auto; border-radius: 10px; border: 1px solid #e2e8f0; background: #ffffff; }
  </style>
</head>
<body>
  <header class="header">
    <div class="container">
      <div class="header-top">
        <h1 class="brand">${escapeHtml(record.businessName)}</h1>
        <span class="readonly-pill">Read-Only Customer Ledger</span>
      </div>
      <div class="cust-row">
        <div>
          <div class="cust-name" id="cust-name">${escapeHtml(record.customerName)}</div>
          <div class="cust-sub">${
            record.customerPhone
              ? `${escapeHtml(record.customerPhone)} &middot; `
              : ''
          }Account ID: ${escapeHtml(record.portalCode)}</div>
        </div>
      </div>
    </div>
  </header>

  <main class="main" id="portal-main">
    <div class="container">
      <section class="balance-card" id="balance-card">
        <span class="status-pill" id="status-pill">${escapeHtml(statusColors.label)}</span>
        <div class="balance-amt" id="balance-amt">${escapeHtml(plainBalanceText)}</div>

        <div class="totals-grid">
          <div class="total-box">
            <span class="total-label">Total Amount Received</span>
            <span class="total-val" style="color:#047857" id="total-paid">Rs. ${acc.totalPayments.toLocaleString('en-US')}</span>
          </div>
          <div class="total-box">
            <span class="total-label">Total Goods Supplied</span>
            <span class="total-val" style="color:#dc2626" id="total-supplied">Rs. ${acc.totalSupplied.toLocaleString('en-US')}</span>
          </div>
        </div>
      </section>

      <div class="toolbar">
        <h2 class="section-title">Complete Transaction History (<span id="entry-count">${acc.computedLedger.length}</span>)</h2>
        <button type="button" class="refresh-btn" id="refresh-btn">Refresh Latest</button>
      </div>
      <div class="sync-note">
        <span id="sync-note">Last Cloud Sync: ${escapeHtml(formatPortalDate(record.lastSynced))}</span>
        <span class="live-dot" id="live-status"><span class="dot-circle"></span> Auto-updating</span>
      </div>
      <div class="error-banner" id="error-banner"></div>

      <section class="entries-wrap" id="entries-wrap">${entriesHtml}</section>

      <footer class="footer">
        Verified Personal Khata Statement &middot; Read-Only View<br />
        Only synced transactions appear here. Contact ${escapeHtml(record.businessName)} for any billing questions.
      </footer>
    </div>
  </main>

  <div class="modal-backdrop" id="att-modal" role="dialog" aria-modal="true" aria-labelledby="att-modal-title">
    <div class="modal-box">
      <div class="modal-head">
        <h3 class="modal-title" id="att-modal-title">Receipt Image</h3>
        <button type="button" class="modal-close" id="att-modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <img id="att-modal-img" src="" alt="Attached bill or receipt" />
      </div>
    </div>
  </div>

  <script>
    (function () {
      var token = ${JSON.stringify(token)};
      var btn = document.getElementById('refresh-btn');
      var errEl = document.getElementById('error-banner');
      var wrapEl = document.getElementById('entries-wrap');
      var countEl = document.getElementById('entry-count');
      var syncEl = document.getElementById('sync-note');
      var liveStatusEl = document.getElementById('live-status');
      var balCard = document.getElementById('balance-card');
      var pillEl = document.getElementById('status-pill');
      var balAmtEl = document.getElementById('balance-amt');
      var paidEl = document.getElementById('total-paid');
      var suppliedEl = document.getElementById('total-supplied');
      var modalEl = document.getElementById('att-modal');
      var modalTitleEl = document.getElementById('att-modal-title');
      var modalImgEl = document.getElementById('att-modal-img');
      var modalCloseBtn = document.getElementById('att-modal-close');
      var mainEl = document.getElementById('portal-main');
      var isRevoked = false;
      var inFlight = false;

      function formatDt(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleString('en-US', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });
      }

      function openAttachmentModal(attachmentId, title) {
        modalTitleEl.textContent = title || 'Document Preview';
        modalImgEl.src =
          '/api/shared-ledger/attachment?token=' +
          encodeURIComponent(token) +
          '&attachmentId=' +
          encodeURIComponent(attachmentId) +
          '&raw=1';
        modalEl.classList.add('open');
      }

      modalCloseBtn.addEventListener('click', function () {
        modalEl.classList.remove('open');
        modalImgEl.removeAttribute('src');
      });

      modalEl.addEventListener('click', function (e) {
        if (e.target === modalEl) {
          modalEl.classList.remove('open');
          modalImgEl.removeAttribute('src');
        }
      });

      wrapEl.addEventListener('click', function (e) {
        var target = e.target;
        while (target && target !== wrapEl) {
          if (target.classList && target.classList.contains('att-btn')) {
            var attId = target.getAttribute('data-att-id');
            var attTitle = target.getAttribute('data-att-title');
            if (attId) openAttachmentModal(attId, attTitle);
            return;
          }
          target = target.parentNode;
        }
      });

      function showRevokedView() {
        isRevoked = true;
        while (mainEl.firstChild) mainEl.removeChild(mainEl.firstChild);
        var box = document.createElement('div');
        box.className = 'empty-box';
        var h = document.createElement('h2');
        h.style.margin = '0 0 8px';
        h.style.color = '#b91c1c';
        h.textContent = 'Ledger Link Revoked';
        var p = document.createElement('p');
        p.style.margin = '0';
        p.textContent = 'This personal Khata link has been revoked by the business owner.';
        box.appendChild(h);
        box.appendChild(p);
        mainEl.appendChild(box);
      }

      function renderLive(data) {
        var acc = data.accounting;
        var attSet = {};
        if (Array.isArray(data.availableAttachmentIds)) {
          data.availableAttachmentIds.forEach(function (id) {
            attSet[String(id)] = true;
          });
        }

        var palette =
          acc.status === 'CREDIT'
            ? { bg: '#ecfdf5', border: '#a7f3d0', text: '#047857', pill: '#d1fae5', label: 'Customer View' }
            : acc.status === 'DEBIT'
              ? { bg: '#fff1f2', border: '#fecdd3', text: '#dc2626', pill: '#ffe4e6', label: 'Customer View' }
              : { bg: '#f8fafc', border: '#cbd5e1', text: '#475569', pill: '#e2e8f0', label: 'Customer View' };

        balCard.style.background = palette.bg;
        balCard.style.borderColor = palette.border;
        pillEl.style.background = palette.pill;
        pillEl.style.color = palette.text;
        pillEl.textContent = palette.label;
        balAmtEl.style.color = palette.text;
        balAmtEl.textContent = 'Rs. ' + Number(acc.absAmount || 0).toLocaleString('en-US');
        paidEl.textContent = 'Rs. ' + Number(acc.totalPayments || 0).toLocaleString('en-US');
        suppliedEl.textContent = 'Rs. ' + Number(acc.totalSupplied || 0).toLocaleString('en-US');
        countEl.textContent = String(acc.computedLedger.length);
        syncEl.textContent = 'Last Cloud Sync: ' + formatDt(data.lastSynced);

        while (wrapEl.firstChild) wrapEl.removeChild(wrapEl.firstChild);

        if (!acc.computedLedger.length) {
          var empty = document.createElement('div');
          empty.className = 'empty-box';
          empty.textContent = 'No transactions have been recorded in this ledger yet.';
          wrapEl.appendChild(empty);
          return;
        }

        acc.computedLedger.forEach(function (entry) {
          var isManualUdhar = entry.entrySource === 'manual_udhar';
          var isCashSale = entry.entrySource === 'cash_sale';
          var isAccountSale = entry.entrySource === 'account_sale';
          var isSettledSale = isCashSale || isAccountSale;
          var isBill = entry.type === 'bill' && !isSettledSale;
          var card = document.createElement('article');
          card.className = 'entry-card';

          var top = document.createElement('div');
          top.className = 'entry-top';
          var typeSpan = document.createElement('span');
          typeSpan.className = 'entry-type ' + (isSettledSale ? 'type-settled' : isBill ? 'type-bill' : 'type-pay');
          typeSpan.textContent = isCashSale
            ? 'Cash Sale'
            : isAccountSale
              ? 'Account Sale'
              : isManualUdhar
                ? 'Ration Taken (Manual Udhar)'
                : isBill
                  ? 'Ration Taken (Udhar)'
                  : 'Payment Received';

          var amtSpan = document.createElement('span');
          amtSpan.className = 'entry-amt ' + (isSettledSale ? 'amt-settled' : isBill ? 'amt-debit' : 'amt-credit');
          amtSpan.textContent = (isSettledSale ? '' : isBill ? '+ ' : '- ') + 'Rs. ' + Number(entry.amount || 0).toLocaleString('en-US');

          top.appendChild(typeSpan);
          top.appendChild(amtSpan);
          card.appendChild(top);

          var meta = document.createElement('div');
          meta.className = 'entry-meta';
          var dtSpan = document.createElement('span');
          dtSpan.textContent = formatDt(entry.date);
          var runSpan = document.createElement('span');
          var runCls =
            entry.runningStatus === 'CREDIT'
              ? 'run-credit'
              : entry.runningStatus === 'DEBIT'
                ? 'run-debit'
                : 'run-zero';
          runSpan.className = 'run-badge ' + runCls;
          runSpan.textContent = 'Bal: Rs. ' + Number(entry.runningAbsAmount || 0).toLocaleString('en-US');
          meta.appendChild(dtSpan);
          meta.appendChild(runSpan);
          card.appendChild(meta);

          if (Array.isArray(entry.items) && entry.items.length > 0) {
            var itemsList = document.createElement('div');
            itemsList.className = 'items-list';
            entry.items.forEach(function (item) {
              var row = document.createElement('div');
              row.className = 'item-row';
              var left = document.createElement('span');
              left.textContent = item.name + ' (' + item.qtyLabel + ')';
              var right = document.createElement('strong');
              right.textContent = 'Rs. ' + Math.round(Number(item.total) || 0).toLocaleString('en-US');
              row.appendChild(left);
              row.appendChild(right);
              itemsList.appendChild(row);
            });
            card.appendChild(itemsList);
          } else if (entry.note) {
            var noteP = document.createElement('p');
            noteP.className = 'entry-note';
            noteP.textContent = entry.note;
            card.appendChild(noteP);
          }

          if (entry.attachmentId && attSet[String(entry.attachmentId)]) {
            var attLabel =
              entry.attachmentType === 'MANUAL_UDHAR_BILL'
                ? 'Handwritten Udhar Bill'
                : 'Digital Receipt';
            var attRow = document.createElement('div');
            attRow.className = 'att-row';
            var attBtn = document.createElement('button');
            attBtn.type = 'button';
            attBtn.className = 'att-btn';
            attBtn.setAttribute('data-att-id', String(entry.attachmentId));
            attBtn.setAttribute('data-att-title', attLabel);

            var img = document.createElement('img');
            img.className = 'att-thumb';
            img.loading = 'lazy';
            img.alt = attLabel;
            img.src =
              '/api/shared-ledger/attachment?token=' +
              encodeURIComponent(token) +
              '&attachmentId=' +
              encodeURIComponent(String(entry.attachmentId)) +
              '&raw=1';

            var span = document.createElement('span');
            span.className = 'att-text';
            span.textContent = attLabel + ' · Tap to View';

            attBtn.appendChild(img);
            attBtn.appendChild(span);
            attRow.appendChild(attBtn);
            card.appendChild(attRow);
          }

          wrapEl.appendChild(card);
        });
      }

      function fetchLatest(isManual) {
        if (isRevoked || inFlight) return;
        inFlight = true;
        if (isManual) {
          btn.disabled = true;
          btn.textContent = 'Refreshing...';
        }
        errEl.style.display = 'none';

        fetch('/api/shared-ledger?token=' + encodeURIComponent(token), { cache: 'no-store' })
          .then(function (res) {
            if (res.status === 404) {
              showRevokedView();
              return null;
            }
            if (!res.ok) {
              throw new Error('Unable to reach server.');
            }
            return res.json();
          })
          .then(function (json) {
            if (json) {
              renderLive(json);
              if (liveStatusEl) liveStatusEl.style.opacity = '1';
            }
          })
          .catch(function (err) {
            if (isManual) {
              errEl.textContent = err && err.message ? err.message : 'Network error. Please try again.';
              errEl.style.display = 'block';
            }
          })
          .finally(function () {
            inFlight = false;
            if (isManual) {
              btn.disabled = false;
              btn.textContent = 'Refresh Latest';
            }
          });
      }

      btn.addEventListener('click', function () {
        fetchLatest(true);
      });

      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          fetchLatest(false);
        }
      });

      window.addEventListener('focus', function () {
        fetchLatest(false);
      });

      // Battery-friendly automatic portal refresh every 12 seconds when visible
      setInterval(function () {
        if (document.visibilityState === 'visible') {
          fetchLatest(false);
        }
      }, 12000);
    })();
  </script>
</body>
</html>`;
}
