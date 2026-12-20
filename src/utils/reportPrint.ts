import { formatDateTime, formatMoney, formatTimeOnly } from '../api.ts';
import type { BazaarExpense, DailyCommissionReport, SuperAdminProfitSummary } from '../types.ts';
import {
  computeLiveSummary,
  downloadAdminCommissionPdfReport,
  downloadSuperAdminPdfReport,
} from './pdfReport.ts';
import { executeSmartPrint } from './printSheet.ts';
import { getActiveBazaarName, getActiveInvoiceColors } from './branding.ts';

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getReportPrintStyles(): string {
  const colors = getActiveInvoiceColors();
  return `
    <style>
      @page { size: A4 portrait; margin: 12mm; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 0;
        font-family: 'Cairo', 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif;
        direction: rtl;
        color: #132238;
        background: #ffffff;
        font-size: 12px;
        line-height: 1.5;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .header {
        background: ${colors.primary};
        color: ${colors.onPrimary};
        padding: 16px 20px;
        border-bottom: 4px solid ${colors.accent};
        border-radius: 8px;
        margin-bottom: 14px;
      }
      .header h1 {
        margin: 0 0 4px;
        font-size: 20px;
        font-weight: 800;
        color: ${colors.onPrimary};
      }
      .header .period {
        color: ${colors.accentLight};
        font-size: 14px;
        font-weight: 700;
        margin-bottom: 4px;
      }
      .header .meta {
        color: ${colors.onPrimary};
        opacity: 0.85;
        font-size: 11px;
      }
      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 8px;
        margin-bottom: 14px;
      }
      .kpi-card {
        background: ${colors.softBg};
        border: 1px solid #E5E1D8;
        border-radius: 6px;
        padding: 8px 10px;
      }
      .kpi-card .label {
        font-size: 10px;
        color: #64748B;
        font-weight: 600;
      }
      .kpi-card .val {
        font-size: 15px;
        font-weight: 800;
        color: ${colors.primary};
        margin-top: 2px;
      }
      .section-title {
        background: ${colors.primary};
        color: ${colors.onPrimary};
        padding: 7px 12px;
        font-size: 13px;
        font-weight: 700;
        border-right: 4px solid ${colors.accent};
        border-radius: 5px;
        margin: 14px 0 6px;
        page-break-after: avoid;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        margin-bottom: 10px;
        font-size: 11px;
      }
      th, td {
        border: 1px solid #E5E1D8;
        padding: 6px 8px;
        text-align: right;
        vertical-align: middle;
      }
      th {
        background: ${colors.softBg};
        font-weight: 700;
        color: ${colors.primary};
      }
      tr { break-inside: avoid; }
      .num { font-variant-numeric: tabular-nums; font-weight: 700; }
      .green { color: #047857; }
      .red { color: #B91C1C; }
      .amber { color: #B45309; }
      .bg-soft { background: ${colors.softBg}; }
      .bg-red { background: #FEF2F2; }
      .bg-green { background: #ECFDF5; }
      .group-row td { background: ${colors.softBg}; border-color: ${colors.accent}; font-weight: 700; }
      .empty {
        padding: 12px;
        text-align: center;
        background: ${colors.softBg};
        border: 1px solid #E5E1D8;
        border-radius: 6px;
        color: #64748B;
        font-size: 11px;
      }
      .footer-note {
        margin-top: 16px;
        padding-top: 8px;
        border-top: 1px dashed #CBD5E1;
        text-align: center;
        font-size: 10px;
        color: #64748B;
      }
    </style>
  `;
}

export async function printSuperAdminReport(options: {
  summary: SuperAdminProfitSummary;
  draftRates: Record<string, string>;
  ownerName: string;
  sellerFilterName?: string;
  bazaarName?: string | null;
  invoiceSortOrder?: 'asc' | 'desc';
}): Promise<void> {
  const { summary, draftRates, ownerName, sellerFilterName, bazaarName: bazaarNameOverride, invoiceSortOrder = 'asc' } = options;
  const live = computeLiveSummary(summary, draftRates);

  const sortedInvoiceCommissions = [...live.invoiceCommissions].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );
  const sortedInvoices = [...summary.invoices].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );

  const activeCurrencies = live.currencies.filter(
    (c) => c.net_sales > 0 || c.pieces_sold > 0 || c.pieces_returned > 0
  );

  const groupedExpenses = new Map<string, BazaarExpense[]>();
  for (const ex of summary.expenses ?? []) {
    const gTitle = ex.group_title?.trim() || 'مصروفات عامة';
    const arr = groupedExpenses.get(gTitle) ?? [];
    arr.push(ex);
    groupedExpenses.set(gTitle, arr);
  }

  const currenciesHtml =
    activeCurrencies.length === 0
      ? `<div class="empty">لا توجد مبيعات مسجلة في هذه الفترة.</div>`
      : `<table>
          <thead>
            <tr>
              <th>العملة</th>
              <th>القطع المباعة</th>
              <th>صافي المبيعات</th>
              <th>سعر الصرف</th>
              <th>المبيعات بالجنيه (ج.م)</th>
              <th>تكلفة الجملة (ج.م)</th>
            </tr>
          </thead>
          <tbody>
            ${activeCurrencies
              .map(
                (c) => `<tr>
                  <td class="num">${escapeHtml(c.currency_name)}</td>
                  <td class="num">${c.pieces_sold} قطعة</td>
                  <td class="num">${escapeHtml(formatMoney(c.net_sales, c.currency_symbol))}</td>
                  <td class="num">${
                    c.currency_name === 'جنيه مصري'
                      ? 'العملة المحلية'
                      : c.effective_rate
                        ? `${c.effective_rate} ج.م`
                        : 'لم يُحدد'
                  }</td>
                  <td class="num ${c.effective_sales_egp === null ? 'amber' : 'green'}">${
                    c.effective_sales_egp !== null
                      ? escapeHtml(formatMoney(c.effective_sales_egp, 'ج.م'))
                      : 'بانتظار سعر الصرف'
                  }</td>
                  <td class="num">${escapeHtml(formatMoney(c.wholesale_cost_egp, 'ج.م'))}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const waterfallHtml = `<table>
    <tbody>
      <tr>
        <td>(+) إجمالي المبيعات بالجنيه المصري</td>
        <td class="num" style="width:190px;text-align:left">${escapeHtml(formatMoney(live.totals.total_sales_egp, 'ج.م'))}</td>
      </tr>
      <tr class="bg-soft">
        <td>(-) تكلفة البضاعة المباعة بسعر الجملة</td>
        <td class="num amber" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.covered_wholesale_cost_egp, 'ج.م'))}</td>
      </tr>
      <tr>
        <td><strong>(=) مجمل ربح المبيعات قبل الهالك والعمولات والمصاريف</strong></td>
        <td class="num" style="text-align:left">${escapeHtml(formatMoney(live.totals.gross_profit_before_damage_egp, 'ج.م'))}</td>
      </tr>
      <tr class="bg-red">
        <td class="red">(-) تكلفة الهالك والتالف بسعر الجملة (${live.totals.total_damaged_pieces} قطعة)</td>
        <td class="num red" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.total_damage_cost_egp, 'ج.م'))}</td>
      </tr>
      <tr class="bg-soft">
        <td>(-) عمولات البائعين بالجنيه المصري</td>
        <td class="num amber" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.total_commissions_egp, 'ج.م'))}</td>
      </tr>
      ${
        summary.period === 'month' || live.totals.total_salaries_egp > 0
          ? `<tr>
              <td>(-) رواتب البائعين الثابتة الشهرية</td>
              <td class="num amber" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.total_salaries_egp, 'ج.م'))}</td>
            </tr>`
          : ''
      }
      <tr class="bg-red">
        <td class="red">(-) مصاريف وفواتير المحل التشغيلية (${(summary.expenses ?? []).length} بند)</td>
        <td class="num red" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.total_expenses_egp, 'ج.م'))}</td>
      </tr>
      <tr class="bg-soft">
        <td class="red">(-) مشتريات البضائع المسددة للموردين والتجار (${summary.supplier_purchases_totals?.orders_count ?? 0} توريد)</td>
        <td class="num red" style="text-align:left">- ${escapeHtml(formatMoney(live.totals.total_supplier_paid_egp, 'ج.م'))}</td>
      </tr>
      <tr class="bg-green">
        <td><strong>(=) صافي المكسب النهائي بالجنيه المصري</strong></td>
        <td class="num ${live.totals.final_net_profit_egp >= 0 ? 'green' : 'red'}" style="text-align:left;font-size:14px">${escapeHtml(
          formatMoney(live.totals.final_net_profit_egp, 'ج.م')
        )}</td>
      </tr>
    </tbody>
  </table>`;

  const sellerPayoutsHtml =
    live.sellerPayouts.length === 0
      ? ''
      : `<div class="section-title">ثالثاً: مستحقات وعمولات البائعين</div>
        <table>
          <thead>
            <tr>
              <th>اسم البائع</th>
              <th>الراتب الشهري الثابت</th>
              <th>نسبة العمولة</th>
              <th>العمولة بالجنيه</th>
              <th>إجمالي المستحق</th>
            </tr>
          </thead>
          <tbody>
            ${live.sellerPayouts
              .map(
                (sp) => `<tr>
                  <td><strong>${escapeHtml(sp.seller_name)}</strong></td>
                  <td class="num">${
                    sp.fixed_salary > 0
                      ? escapeHtml(formatMoney(sp.fixed_salary, 'ج.م')) +
                        (summary.period !== 'month' ? ' (شهري)' : '')
                      : '—'
                  }</td>
                  <td class="num">${sp.commission_rate}%</td>
                  <td class="num">${
                    sp.commission_egp !== null
                      ? escapeHtml(formatMoney(sp.commission_egp, 'ج.م'))
                      : 'بانتظار الصرف'
                  }</td>
                  <td class="num green">${
                    sp.total_due_egp !== null
                      ? escapeHtml(formatMoney(sp.total_due_egp, 'ج.م'))
                      : 'بانتظار الصرف'
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const invoiceCommissionsHtml =
    sortedInvoiceCommissions.length === 0
      ? ''
      : `<div class="section-title">عمولات البائعين حسب كل فاتورة (${sortedInvoiceCommissions.length} فاتورة)</div>
        <table>
          <thead>
            <tr>
              <th>رقم الفاتورة</th>
              <th>البائع</th>
              <th>نسبة العمولة</th>
              <th>العملة</th>
              <th>صافي الفاتورة</th>
              <th>العمولة بالعملة</th>
              <th>العمولة بالجنيه (ج.م)</th>
            </tr>
          </thead>
          <tbody>
            ${sortedInvoiceCommissions
              .map(
                (ic) => `<tr>
                  <td class="num">#${ic.invoice_number}</td>
                  <td><strong>${escapeHtml(ic.seller_name)}</strong></td>
                  <td class="num">${ic.commission_rate}%</td>
                  <td>${escapeHtml(ic.currency_name)}</td>
                  <td class="num">${escapeHtml(formatMoney(ic.net_sales, ic.currency_symbol))}</td>
                  <td class="num">${escapeHtml(formatMoney(ic.commission_amount, ic.currency_symbol))}</td>
                  <td class="num ${ic.commission_egp !== null ? 'green' : 'amber'}">${
                    ic.commission_egp !== null
                      ? escapeHtml(formatMoney(ic.commission_egp, 'ج.م'))
                      : 'بانتظار الصرف'
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const expensesHtml =
    (summary.expenses ?? []).length === 0
      ? ''
      : `<div class="section-title">رابعاً: مصاريف وفواتير المحل التشغيلية (${(summary.expenses ?? []).length} بند)</div>
        <table>
          <thead>
            <tr>
              <th>المجموعة</th>
              <th>البند</th>
              <th>التصنيف</th>
              <th>التاريخ</th>
              <th>القيمة (ج.م)</th>
              <th>ملاحظات</th>
            </tr>
          </thead>
          <tbody>
            ${Array.from(groupedExpenses.entries())
              .map(([groupTitle, items]) => {
                const groupSum = items.reduce((s, x) => s + Number(x.amount_egp || 0), 0);
                return (
                  `<tr class="group-row">
                    <td colspan="4">المجموعة: ${escapeHtml(groupTitle)} (${items.length} بند)</td>
                    <td class="num red">${escapeHtml(formatMoney(groupSum, 'ج.م'))}</td>
                    <td>—</td>
                  </tr>` +
                  items
                    .map(
                      (ex) => `<tr>
                        <td>${escapeHtml(groupTitle)}</td>
                        <td><strong>${escapeHtml(ex.title)}</strong></td>
                        <td>${escapeHtml(ex.category)}</td>
                        <td class="num">${escapeHtml(ex.expense_date)}</td>
                        <td class="num red">${escapeHtml(formatMoney(ex.amount_egp, 'ج.م'))}</td>
                        <td>${escapeHtml(ex.notes || '—')}</td>
                      </tr>`
                    )
                    .join('')
                );
              })
              .join('')}
          </tbody>
        </table>`;

  const soldProductsHtml =
    (summary.sold_products ?? []).length === 0
      ? ''
      : `<div class="section-title">خامساً: تفاصيل الأصناف المباعة في الفترة (${summary.sold_products.length} صنف)</div>
        <table>
          <thead>
            <tr>
              <th>اسم الصنف</th>
              <th>العملة</th>
              <th>المباع</th>
              <th>المرتجع</th>
              <th>صافي البيع</th>
              <th>تكلفة الجملة (ج.م)</th>
            </tr>
          </thead>
          <tbody>
            ${summary.sold_products
              .map(
                (sp) => `<tr>
                  <td><strong>${escapeHtml(sp.product_name)}</strong></td>
                  <td>${escapeHtml(sp.currency_name)}</td>
                  <td class="num">${sp.pieces_sold}</td>
                  <td class="num amber">${sp.pieces_returned}</td>
                  <td class="num">${escapeHtml(formatMoney(sp.net_sales, sp.currency_symbol))}</td>
                  <td class="num">${escapeHtml(formatMoney(sp.wholesale_cost_egp, 'ج.م'))}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const damageLogsHtml =
    (summary.damage_logs ?? []).length === 0
      ? ''
      : `<div class="section-title">سادساً: سجل القطع الهالكة والتالفة (${summary.damage_logs.length} سجل · ${escapeHtml(
          formatMoney(live.totals.total_damage_cost_egp, 'ج.م')
        )})</div>
        <table>
          <thead>
            <tr>
              <th>الصنف</th>
              <th>الكمية</th>
              <th>تكلفة الجملة (ج.م)</th>
              <th>المُسجّل</th>
              <th>السبب</th>
              <th>التاريخ</th>
            </tr>
          </thead>
          <tbody>
            ${summary.damage_logs
              .map(
                (d) => `<tr>
                  <td><strong>${escapeHtml(d.product_name_snapshot)}</strong></td>
                  <td class="num red">${d.quantity}</td>
                  <td class="num red">${escapeHtml(formatMoney(d.total_wholesale_cost, 'ج.م'))}</td>
                  <td>${escapeHtml(d.reporter_name)}</td>
                  <td>${escapeHtml(d.reason)}</td>
                  <td class="num">${escapeHtml(d.created_at.slice(0, 10))}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const supplierTotals = summary.supplier_purchases_totals;
  const supplierOrders = summary.supplier_purchases ?? [];
  const cashFlowAfterSuppliers =
    live.totals.total_sales_egp -
    live.totals.total_expenses_egp -
    live.totals.total_commissions_egp -
    live.totals.total_salaries_egp -
    (supplierTotals?.total_paid_egp ?? 0);

  const supplierPurchasesHtml =
    sellerFilterName || !supplierTotals || supplierOrders.length === 0
      ? ''
      : `<div class="section-title">مشتريات البضائع والتوريدات من الموردين (${supplierTotals.orders_count} توريد · المسدد: ${escapeHtml(
          formatMoney(supplierTotals.total_paid_egp, 'ج.م')
        )} · المتبقي: ${escapeHtml(formatMoney(supplierTotals.total_remaining_egp, 'ج.م'))})</div>
        <table>
          <thead>
            <tr>
              <th>التاريخ</th>
              <th>المورد</th>
              <th>الصنف</th>
              <th>الكمية</th>
              <th>الإجمالي</th>
              <th>المسدد</th>
              <th>المتبقي</th>
              <th>الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${supplierOrders
              .map(
                (sp) => `<tr>
                  <td class="num">${escapeHtml(sp.order_date)}</td>
                  <td><strong>${escapeHtml(sp.supplier_name)}</strong></td>
                  <td>${escapeHtml(sp.item_name)}</td>
                  <td class="num">${sp.quantity}</td>
                  <td class="num">${escapeHtml(formatMoney(sp.total_cost_egp, 'ج.م'))}</td>
                  <td class="num green">${escapeHtml(formatMoney(sp.paid_egp, 'ج.م'))}</td>
                  <td class="num ${sp.remaining_egp > 0 ? 'amber' : 'green'}">${escapeHtml(formatMoney(sp.remaining_egp, 'ج.م'))}</td>
                  <td>${sp.status === 'RECEIVED' ? 'تم الاستلام' : 'تحت الطلب'}</td>
                </tr>`
              )
              .join('')}
            <tr class="bg-soft">
              <td colspan="4"><strong>الإجمالي (وحركة السيولة بعد المسدد للموردين: ${escapeHtml(
                formatMoney(cashFlowAfterSuppliers, 'ج.م')
              )})</strong></td>
              <td class="num">${escapeHtml(formatMoney(supplierTotals.total_cost_egp, 'ج.م'))}</td>
              <td class="num green">${escapeHtml(formatMoney(supplierTotals.total_paid_egp, 'ج.م'))}</td>
              <td class="num amber">${escapeHtml(formatMoney(supplierTotals.total_remaining_egp, 'ج.م'))}</td>
              <td>${supplierTotals.total_pieces} قطعة</td>
            </tr>
          </tbody>
        </table>`;

  const invoicesHtml =
    sortedInvoices.length === 0
      ? `<div class="empty">لا توجد فواتير مسجلة في هذه الفترة.</div>`
      : `<table>
          <thead>
            <tr>
              <th>رقم الفاتورة</th>
              <th>التاريخ والوقت</th>
              <th>البائع</th>
              <th>الأصناف</th>
              <th>العملة</th>
              <th>الصافي</th>
              <th>الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${sortedInvoices
              .map((inv) => {
                const itemsText = inv.items
                  .map((i) => `${i.product_name_snapshot} (${i.quantity - i.returned_quantity})`)
                  .join('، ');
                return `<tr>
                  <td class="num">#${inv.invoice_number}</td>
                  <td class="num">${escapeHtml(inv.created_at.slice(0, 10))} · ${escapeHtml(formatTimeOnly(inv.created_at))}</td>
                  <td>${escapeHtml(inv.seller_name)}</td>
                  <td>${escapeHtml(itemsText)}</td>
                  <td>${escapeHtml(inv.currency_name)}</td>
                  <td class="num">${escapeHtml(formatMoney(inv.net_total, inv.currency_symbol))}</td>
                  <td>${escapeHtml(
                    inv.return_reasons.length > 0
                      ? `${inv.status_label} — ${inv.return_reasons.join(' | ')}`
                      : inv.status_label
                  )}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>`;

  const bazaarName = getActiveBazaarName(bazaarNameOverride);
  const safeBazaar = `<bdi>${escapeHtml(bazaarName)}</bdi>`;
  const htmlBody = `
    <div class="header">
      <h1>${safeBazaar} — كشف التقرير المالي الشامل</h1>
      <div class="period">نوع التقرير: ${escapeHtml(summary.report_type_label)} (${escapeHtml(summary.period_value)})${
        sellerFilterName ? ` · البائع: ${escapeHtml(sellerFilterName)}` : ''
      }</div>
      <div class="meta">المسؤول: ${escapeHtml(ownerName)} · تاريخ الطباعة: ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="label">القطع المباعة (الصافية)</div>
        <div class="val num">${live.totals.total_pieces_sold} قطعة</div>
      </div>
      <div class="kpi-card">
        <div class="label">الفواتير النشطة</div>
        <div class="val num">${live.totals.total_active_invoices} فاتورة</div>
      </div>
      <div class="kpi-card">
        <div class="label">القطع المرتجعة</div>
        <div class="val num amber">${live.totals.total_pieces_returned} قطعة</div>
      </div>
      <div class="kpi-card">
        <div class="label">القطع الهالكة</div>
        <div class="val num red">${live.totals.total_damaged_pieces} قطعة</div>
      </div>
    </div>

    <div class="section-title">أولاً: تفصيل المبيعات حسب عملة البيع وسعر الصرف</div>
    ${currenciesHtml}

    <div class="section-title">ثانياً: دورة المكسب النهائي بالجنيه المصري (ج.م)</div>
    ${waterfallHtml}

    ${sellerPayoutsHtml}
    ${invoiceCommissionsHtml}
    ${expensesHtml}
    ${soldProductsHtml}
    ${damageLogsHtml}
    ${supplierPurchasesHtml}

    <div class="section-title">سجل الفواتير التفصيلي (${sortedInvoices.length} فاتورة)</div>
    ${invoicesHtml}

    <div class="footer-note">
      ${safeBazaar} — ${escapeHtml(summary.report_type_label)} (${escapeHtml(summary.period_value)})${
        sellerFilterName ? ` · البائع: ${escapeHtml(sellerFilterName)}` : ''
      }
    </div>
  `;

  await executeSmartPrint({
    title: `تقرير ${bazaarName} — ${summary.period_value}${sellerFilterName ? ` (${sellerFilterName})` : ''}`,
    htmlBody,
    rawStyles: getReportPrintStyles(),
    onDownloadPdf: () =>
      downloadSuperAdminPdfReport({
        summary,
        draftRates,
        ownerName,
        sellerFilterName,
        bazaarName,
        invoiceSortOrder,
      }),
  });
}

export async function printAdminCommissionReport(options: {
  report: DailyCommissionReport;
  ownerName: string;
  sellerFilterName?: string;
  bazaarName?: string | null;
  invoiceSortOrder?: 'asc' | 'desc';
}): Promise<void> {
  const { report, ownerName, sellerFilterName, bazaarName: bazaarNameOverride, invoiceSortOrder = 'asc' } = options;

  const sortedInvoices = [...report.invoices].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );

  const currencyMap = new Map<
    string,
    { currency_name: string; currency_symbol: string; net_sales: number; commission: number }
  >();
  for (const s of report.sellers) {
    for (const ct of s.currency_totals) {
      const cur = currencyMap.get(ct.currency_name) ?? {
        currency_name: ct.currency_name,
        currency_symbol: ct.currency_symbol,
        net_sales: 0,
        commission: 0,
      };
      cur.net_sales += ct.net_sales;
      cur.commission += ct.commission_amount;
      currencyMap.set(ct.currency_name, cur);
    }
  }
  const currencySummary = Array.from(currencyMap.values());
  const periodLabel = report.period_label || report.date;
  const totalPieces = report.sellers.reduce((acc, s) => acc + s.items_sold, 0);

  const bazaarName = getActiveBazaarName(bazaarNameOverride);
  const safeBazaar = `<bdi>${escapeHtml(bazaarName)}</bdi>`;
  const htmlBody = `
    <div class="header">
      <h1>${safeBazaar} — تقرير المبيعات والعمولات</h1>
      <div class="period">الفترة: ${escapeHtml(periodLabel)}${
        sellerFilterName ? ` · البائع: ${escapeHtml(sellerFilterName)}` : ''
      }</div>
      <div class="meta">المسؤول: ${escapeHtml(ownerName)} · تاريخ الطباعة: ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="label">عدد الفواتير</div>
        <div class="val num">${sortedInvoices.length} فاتورة</div>
      </div>
      <div class="kpi-card">
        <div class="label">إجمالي القطع المباعة</div>
        <div class="val num">${totalPieces} قطعة</div>
      </div>
      <div class="kpi-card">
        <div class="label">عدد البائعين النشطين</div>
        <div class="val num">${report.sellers.length}</div>
      </div>
      <div class="kpi-card">
        <div class="label">القطع الهالكة</div>
        <div class="val num red">${report.total_damaged_pieces} قطعة</div>
      </div>
    </div>

    <div class="section-title">أولاً: إجمالي المبيعات والعمولات حسب العملة</div>
    ${
      currencySummary.length === 0
        ? `<div class="empty">لا توجد مبيعات مسجلة في هذه الفترة.</div>`
        : `<table>
            <thead>
              <tr>
                <th>العملة</th>
                <th>صافي المبيعات</th>
                <th>إجمالي العمولات</th>
              </tr>
            </thead>
            <tbody>
              ${currencySummary
                .map(
                  (cs) => `<tr>
                    <td><strong>${escapeHtml(cs.currency_name)}</strong></td>
                    <td class="num">${escapeHtml(formatMoney(cs.net_sales, cs.currency_symbol))}</td>
                    <td class="num green">${escapeHtml(formatMoney(cs.commission, cs.currency_symbol))}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <div class="section-title">ثانياً: ملخص مبيعات وعمولات البائعين</div>
    ${
      report.sellers.length === 0
        ? `<div class="empty">لا توجد مبيعات للبائعين في هذه الفترة.</div>`
        : `<table>
            <thead>
              <tr>
                <th>اسم البائع</th>
                <th>الفواتير / القطع</th>
                <th>نسبة العمولة</th>
                <th>العملة</th>
                <th>صافي المبيعات</th>
                <th>العمولة المستحقة</th>
              </tr>
            </thead>
            <tbody>
              ${report.sellers
                .flatMap((s) =>
                  s.currency_totals.map(
                    (ct) => `<tr>
                      <td><strong>${escapeHtml(s.seller_name)}</strong></td>
                      <td class="num">${s.invoices_count} فاتورة · ${s.items_sold} قطعة</td>
                      <td class="num">${s.commission_rate}%</td>
                      <td>${escapeHtml(ct.currency_name)}</td>
                      <td class="num">${escapeHtml(formatMoney(ct.net_sales, ct.currency_symbol))}</td>
                      <td class="num green">${escapeHtml(formatMoney(ct.commission_amount, ct.currency_symbol))}</td>
                    </tr>`
                  )
                )
                .join('')}
            </tbody>
          </table>`
    }

    ${
      report.damage_logs.length > 0
        ? `<div class="section-title">ثالثاً: سجل الهالك (${report.total_damaged_pieces} قطعة · ${escapeHtml(
            formatMoney(report.total_damage_cost_egp, 'ج.م')
          )})</div>
          <table>
            <thead>
              <tr>
                <th>الصنف</th>
                <th>الكمية</th>
                <th>التكلفة (جملة)</th>
                <th>المُسجِّل</th>
                <th>السبب</th>
                <th>التاريخ</th>
              </tr>
            </thead>
            <tbody>
              ${report.damage_logs
                .map(
                  (d) => `<tr>
                    <td><strong>${escapeHtml(d.product_name_snapshot)}</strong></td>
                    <td class="num red">${d.quantity}</td>
                    <td class="num red">${escapeHtml(formatMoney(d.total_wholesale_cost, 'ج.م'))}</td>
                    <td>${escapeHtml(d.reporter_name)}</td>
                    <td>${escapeHtml(d.reason)}</td>
                    <td class="num">${escapeHtml(d.created_at.slice(0, 10))} · ${escapeHtml(formatTimeOnly(d.created_at))}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`
        : ''
    }

    ${
      report.supplier_purchases && report.supplier_purchases.length > 0 && report.supplier_purchases_totals
        ? `<div class="section-title">مشتريات البضائع من الموردين (التكلفة: ${escapeHtml(
            formatMoney(report.supplier_purchases_totals.total_cost_egp, 'ج.م')
          )} · المسدد: ${escapeHtml(
            formatMoney(report.supplier_purchases_totals.total_paid_egp, 'ج.م')
          )} · المتبقي: ${escapeHtml(formatMoney(report.supplier_purchases_totals.total_remaining_egp, 'ج.م'))})</div>
          <table>
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>المورد</th>
                <th>الصنف</th>
                <th>الكمية</th>
                <th>الإجمالي</th>
                <th>المسدد</th>
                <th>المتبقي</th>
                <th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              ${report.supplier_purchases
                .map(
                  (sp) => `<tr>
                    <td class="num">${escapeHtml(sp.order_date)}</td>
                    <td><strong>${escapeHtml(sp.supplier_name)}</strong></td>
                    <td>${escapeHtml(sp.item_name)}</td>
                    <td class="num">${sp.quantity}</td>
                    <td class="num">${escapeHtml(formatMoney(sp.total_cost_egp, 'ج.م'))}</td>
                    <td class="num green">${escapeHtml(formatMoney(sp.paid_egp, 'ج.م'))}</td>
                    <td class="num ${sp.remaining_egp > 0 ? 'amber' : 'green'}">${escapeHtml(formatMoney(sp.remaining_egp, 'ج.م'))}</td>
                    <td>${sp.status === 'RECEIVED' ? 'تم الاستلام' : 'تحت الطلب'}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`
        : ''
    }

    <div class="section-title">تفاصيل الفواتير (${sortedInvoices.length} فاتورة)</div>
    ${
      sortedInvoices.length === 0
        ? `<div class="empty">لا توجد فواتير مسجلة في هذه الفترة.</div>`
        : `<table>
            <thead>
              <tr>
                <th>رقم الفاتورة</th>
                <th>التاريخ والوقت</th>
                <th>البائع</th>
                <th>الأصناف</th>
                <th>العملة</th>
                <th>السعر الصافي</th>
                <th>ملاحظات الاسترجاع</th>
              </tr>
            </thead>
            <tbody>
              ${sortedInvoices
                .map(
                  (inv) => `<tr>
                    <td class="num">#${inv.invoice_number}</td>
                    <td class="num">${escapeHtml(inv.created_at.slice(0, 10))} · ${escapeHtml(formatTimeOnly(inv.created_at))}</td>
                    <td>${escapeHtml(inv.seller_name)}</td>
                    <td>${escapeHtml(
                      inv.items.map((i) => `${i.product_name_snapshot} (${i.quantity - i.returned_quantity})`).join('، ')
                    )}</td>
                    <td>${escapeHtml(inv.currency_name)}</td>
                    <td class="num">${escapeHtml(formatMoney(inv.net_total, inv.currency_symbol))}</td>
                    <td>${escapeHtml(inv.return_reasons.length > 0 ? inv.return_reasons.join(' | ') : '—')}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`
    }

    <div class="footer-note">
      ${safeBazaar} — ${escapeHtml(periodLabel)}
    </div>
  `;

  await executeSmartPrint({
    title: `تقرير مبيعات ${bazaarName} — ${periodLabel}${sellerFilterName ? ` (${sellerFilterName})` : ''}`,
    htmlBody,
    rawStyles: getReportPrintStyles(),
    onDownloadPdf: () =>
      downloadAdminCommissionPdfReport({
        report,
        ownerName,
        sellerFilterName,
        bazaarName,
        invoiceSortOrder,
      }),
  });
}
