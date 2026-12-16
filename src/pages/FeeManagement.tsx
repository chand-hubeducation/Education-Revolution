import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AdminLayout } from '../components/AdminLayout';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { isAnyAdminRole } from '../services/authService';
import {
  createFeeLedgerEntryApi,
  createFeePlanApi,
  createRazorpayOrder,
  deleteFeeLedgerEntryApi,
  deleteFeePlanApi,
  dispatchWhatsAppMessage,
  fetchFeeReceiptApi,
  fetchFeeReportApi,
  updateFeeLedgerEntryApi,
  updateFeePlanApi,
} from '../services/apiService';
import { BranchId, FeeLedgerEntry, FeePlanRecord, FeeReceiptRecord, FeeReportPayload } from '../types';
import { downloadCsvFile } from '../utils/csvExport';

type FeeTab = 'ledger' | 'reports' | 'plans';

export const FeeManagement: React.FC = () => {
  const {
    currentUser,
    students,
    feePlans,
    feeLedger,
    feeSummary,
    integrationStatus,
    refreshAdminInbox,
    showToast,
  } = useApp();

  const isSuperAdmin = isAnyAdminRole(currentUser?.role);
  const razorpayEnabled = Boolean(integrationStatus?.razorpayConfigured);

  const [activeTab, setActiveTab] = useState<FeeTab>('ledger');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Paid' | 'Partial' | 'Unpaid' | 'Overdue'>('All');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeReceiptLedgerId, setActiveReceiptLedgerId] = useState<string>('');
  const [busyAction, setBusyAction] = useState(false);

  // Transactions & Financial Reports state
  const [reportBranch, setReportBranch] = useState<BranchId | 'all'>('all');
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');
  const [feeReport, setFeeReport] = useState<FeeReportPayload | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [printReceiptData, setPrintReceiptData] = useState<FeeReceiptRecord | null>(null);

  // WhatsApp composer
  const [reminderRecipient, setReminderRecipient] = useState('Parent / Guardian');
  const [reminderPhone, setReminderPhone] = useState('');
  const [reminderBody, setReminderBody] = useState('');

  // Create Fee Invoice Modal
  const [showCreateInvoice, setShowCreateInvoice] = useState(false);
  const [invStudentId, setInvStudentId] = useState('');
  const [invPlanId, setInvPlanId] = useState('');
  const [invLabel, setInvLabel] = useState('Monthly Tuition Fee');
  const [invBaseAmount, setInvBaseAmount] = useState('2500');
  const [invDiscount, setInvDiscount] = useState('0');
  const [invPaid, setInvPaid] = useState('0');
  const [invDueDate, setInvDueDate] = useState('');
  const [invMethod, setInvMethod] = useState('Cash / Counter');
  const [invReferenceNo, setInvReferenceNo] = useState('');
  const [invNotes, setInvNotes] = useState('');

  // Record Payment Modal (partial or full)
  const [payTarget, setPayTarget] = useState<FeeLedgerEntry | null>(null);
  const [payAddAmount, setPayAddAmount] = useState('');
  const [payDiscount, setPayDiscount] = useState('0');
  const [payMethod, setPayMethod] = useState('Cash / Counter');
  const [payReferenceNo, setPayReferenceNo] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Delete Ledger Confirmation Modal
  const [deleteLedgerTarget, setDeleteLedgerTarget] = useState<FeeLedgerEntry | null>(null);

  // Fee Plan Modal (Create / Edit)
  const [planModal, setPlanModal] = useState<{
    mode: 'create' | 'edit';
    planId?: string;
    name: string;
    branchId: BranchId | 'all';
    classLevel: string;
    frequency: FeePlanRecord['frequency'];
    amount: string;
    currency: string;
    description: string;
    active: boolean;
  } | null>(null);
  const [deletePlanTarget, setDeletePlanTarget] = useState<FeePlanRecord | null>(null);

  const filteredLedger = useMemo(() => {
    const q = search.trim().toLowerCase();
    return feeLedger.filter((entry) => {
      const matchStatus = statusFilter === 'All' || entry.status === statusFilter;
      const matchSearch =
        !q ||
        (entry.studentName || '').toLowerCase().includes(q) ||
        (entry.rollNo || '').toLowerCase().includes(q) ||
        entry.billingLabel.toLowerCase().includes(q) ||
        (entry.receiptNo || '').toLowerCase().includes(q);
      return matchStatus && matchSearch;
    });
  }, [feeLedger, statusFilter, search]);

  const activeReceiptEntry =
    feeLedger.find((e) => e.ledgerId === activeReceiptLedgerId) || filteredLedger[0] || feeLedger[0] || null;
  const activeReceiptStudent = activeReceiptEntry
    ? students.find((s) => s.id === activeReceiptEntry.studentId)
    : undefined;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openReminderForEntry = (entry: FeeLedgerEntry) => {
    const stu = students.find((s) => s.id === entry.studentId);
    const phone = stu?.phone || '';
    const guardian = stu?.guardian || 'Parent / Guardian';
    setReminderRecipient(`${entry.studentName || entry.studentId} (${phone || 'No phone on file'})`);
    setReminderPhone(phone);
    setReminderBody(
      `Dear ${guardian}, tuition fee invoice (${entry.billingLabel}) for ${
        entry.studentName || entry.studentId
      } (${entry.classLevel || stu?.classLevel || ''}) has pending balance ₹${entry.dueAmount.toLocaleString(
        'en-IN'
      )}. Kindly pay at the institute counter or via UPI.`
    );
    showToast(`Loaded WhatsApp fee reminder for ${entry.studentName || entry.studentId}.`);
  };

  const loadFeeReport = useCallback(async () => {
    setLoadingReport(true);
    try {
      const rep = await fetchFeeReportApi({
        branchId: isSuperAdmin ? reportBranch : undefined,
        from: reportFrom || undefined,
        to: reportTo || undefined,
      });
      setFeeReport(rep);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load financial report.');
    } finally {
      setLoadingReport(false);
    }
  }, [isSuperAdmin, reportBranch, reportFrom, reportTo, showToast]);

  useEffect(() => {
    if (activeTab === 'reports') {
      void loadFeeReport();
    }
  }, [activeTab, loadFeeReport]);

  const handleOpenPrintableReceipt = async (receiptNoOrLedgerId: string) => {
    if (!receiptNoOrLedgerId) return;
    setBusyAction(true);
    try {
      const res = await fetchFeeReceiptApi(receiptNoOrLedgerId);
      setPrintReceiptData(res.receipt);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load receipt.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenCreateInvoice = () => {
    const firstStu = students[0];
    setInvStudentId(firstStu?.id || '');
    setInvPlanId('');
    setInvLabel('Tuition Fee — 2026-27');
    setInvBaseAmount(firstStu?.branchId === 'online-global' ? '6500' : '2500');
    setInvDiscount('0');
    setInvPaid('0');
    setInvDueDate('');
    setInvMethod('Cash / Counter');
    setInvReferenceNo('');
    setInvNotes('');
    setShowCreateInvoice(true);
  };

  const handleSelectPlanForInvoice = (planId: string) => {
    setInvPlanId(planId);
    const plan = feePlans.find((p) => p.planId === planId);
    if (plan) {
      setInvLabel(plan.name);
      setInvBaseAmount(String(plan.amount));
    }
  };

  const handleSubmitCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invStudentId) {
      showToast('Select a student first.');
      return;
    }
    setBusyAction(true);
    try {
      const res = await createFeeLedgerEntryApi({
        studentId: invStudentId,
        planId: invPlanId || null,
        billingLabel: invLabel.trim() || 'Tuition Fee',
        baseAmount: Number(invBaseAmount || 0),
        discountAmount: Number(invDiscount || 0),
        paidAmount: Number(invPaid || 0),
        dueDate: invDueDate || null,
        paymentMethod: Number(invPaid || 0) > 0 ? invMethod : undefined,
        referenceNo: invReferenceNo.trim() || undefined,
        notes: invNotes.trim() || undefined,
      });
      setShowCreateInvoice(false);
      setActiveReceiptLedgerId(res.entry.ledgerId);
      if (res.receipt) setPrintReceiptData(res.receipt);
      await refreshAdminInbox();
      showToast(`Created fee entry ${res.entry.ledgerId} (Status: ${res.entry.status}).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create fee invoice.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenPayModal = (entry: FeeLedgerEntry) => {
    setPayTarget(entry);
    setPayAddAmount(String(entry.dueAmount));
    setPayDiscount(String(entry.discountAmount || 0));
    setPayMethod(entry.paymentMethod || 'Cash / Counter');
    setPayReferenceNo('');
    setPayNotes(entry.notes || '');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setBusyAction(true);
    try {
      const res = await updateFeeLedgerEntryApi(payTarget.ledgerId, {
        addPaymentAmount: Math.max(0, Number(payAddAmount || 0)),
        discountAmount: Math.max(0, Number(payDiscount || 0)),
        paymentMethod: payMethod,
        referenceNo: payReferenceNo.trim() || undefined,
        notes: payNotes.trim() || undefined,
      });
      setPayTarget(null);
      setActiveReceiptLedgerId(res.entry.ledgerId);
      if (res.receipt) setPrintReceiptData(res.receipt);
      await refreshAdminInbox();
      showToast(
        `Recorded payment for ${res.entry.studentName || res.entry.studentId}. Receipt: ${
          res.entry.receiptNo || res.entry.ledgerId
        } (${res.entry.status}).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to record payment.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeleteLedger = async () => {
    if (!deleteLedgerTarget) return;
    setBusyAction(true);
    try {
      await deleteFeeLedgerEntryApi(deleteLedgerTarget.ledgerId);
      setDeleteLedgerTarget(null);
      await refreshAdminInbox();
      showToast(`Deleted ledger entry ${deleteLedgerTarget.ledgerId} & recalculated student balance.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete ledger entry.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!planModal) return;
    setBusyAction(true);
    try {
      if (planModal.mode === 'create') {
        await createFeePlanApi({
          name: planModal.name.trim(),
          branchId: planModal.branchId,
          classLevel: planModal.classLevel.trim() || 'All Classes',
          frequency: planModal.frequency,
          amount: Math.max(0, Number(planModal.amount || 0)),
          currency: planModal.currency || 'INR',
          description: planModal.description.trim(),
          active: planModal.active,
        });
        showToast(`Created fee plan: ${planModal.name.trim()}.`);
      } else if (planModal.planId) {
        await updateFeePlanApi(planModal.planId, {
          name: planModal.name.trim(),
          branchId: planModal.branchId,
          classLevel: planModal.classLevel.trim() || 'All Classes',
          frequency: planModal.frequency,
          amount: Math.max(0, Number(planModal.amount || 0)),
          currency: planModal.currency || 'INR',
          description: planModal.description.trim(),
          active: planModal.active,
        });
        showToast(`Updated fee plan: ${planModal.name.trim()}.`);
      }
      setPlanModal(null);
      await refreshAdminInbox();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save fee plan.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeletePlan = async () => {
    if (!deletePlanTarget) return;
    setBusyAction(true);
    try {
      await deleteFeePlanApi(deletePlanTarget.planId);
      setDeletePlanTarget(null);
      await refreshAdminInbox();
      showToast(`Deleted fee plan ${deletePlanTarget.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete fee plan.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRazorpayAction = async () => {
    if (!razorpayEnabled || !activeReceiptEntry) {
      showToast('Online Razorpay payments are currently disabled (optional integration). Record counter payments above.');
      return;
    }
    setBusyAction(true);
    try {
      const amountInr = Math.max(1, activeReceiptEntry.dueAmount || activeReceiptEntry.netAmount);
      const res = await createRazorpayOrder({
        amountInr,
        receipt: `fee_${activeReceiptEntry.rollNo || activeReceiptEntry.studentId}`.slice(0, 38),
        notes: {
          ledgerId: activeReceiptEntry.ledgerId,
          studentId: activeReceiptEntry.studentId,
          studentName: activeReceiptEntry.studentName || '',
        },
      });
      showToast(`Razorpay order ${res.order.id} created for ₹${amountInr.toLocaleString('en-IN')}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to initiate Razorpay order.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDispatchWhatsApp = async () => {
    if (!reminderPhone.trim()) {
      showToast('Select a student with a phone number or enter a valid phone number.');
      return;
    }
    setBusyAction(true);
    try {
      await dispatchWhatsAppMessage({ toPhone: reminderPhone, message: reminderBody });
      showToast(`WhatsApp reminder sent via Meta Cloud API to ${reminderRecipient}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'WhatsApp delivery unavailable.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <AdminLayout
      title="Fee Plans, Verified Ledger & Receipts"
      subtitle="Manage fee structures, record partial/full counter payments, apply discounts & generate receipts"
    >
      {/* 4 KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Total Collected (Verified)</p>
          <p className="font-display text-2xl text-light-primary tabular-nums mt-1">
            ₹{feeSummary.totalCollected.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-success font-semibold">
            {feeLedger.filter((e) => e.status === 'Paid').length} Paid Invoices
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Pending Dues</p>
          <p className="font-display text-2xl text-light-error tabular-nums mt-1">
            ₹{feeSummary.totalDue.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-error font-semibold">
            {feeLedger.filter((e) => e.status !== 'Paid').length} Open / Partial Accounts
          </span>
        </div>
        <div className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-4">
          <p className="font-label text-xs text-light-on-surface-variant">Total Discounts Applied</p>
          <p className="font-display text-2xl text-light-secondary tabular-nums mt-1">
            ₹{feeSummary.totalDiscount.toLocaleString('en-IN')}
          </p>
          <span className="text-[11px] text-light-on-surface-variant font-semibold">
            Net Billed: ₹{feeSummary.totalNet.toLocaleString('en-IN')}
          </span>
        </div>
        <div className="rounded-xl bg-light-primary text-light-on-primary p-4 flex flex-col justify-between gap-2">
          <div>
            <p className="font-label text-xs text-light-primary-container">Fee Operations</p>
            <p className="font-title text-sm font-bold mt-0.5">
              {selectedIds.length > 0 ? `${selectedIds.length} Ledger Rows Selected` : `${feePlans.length} Active Plans`}
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenCreateInvoice}
            className="w-full py-2 rounded-lg bg-light-surface-container-lowest text-light-primary font-label text-xs font-bold hover:bg-light-primary-container cursor-pointer"
          >
            + Create Fee Invoice / Payment
          </button>
        </div>
      </section>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`px-4 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              activeTab === 'ledger'
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary'
            }`}
          >
            Verified Fee Ledger ({feeLedger.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reports')}
            className={`px-4 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              activeTab === 'reports'
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary'
            }`}
          >
            Transactions &amp; Reports
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('plans')}
            className={`px-4 min-h-[40px] rounded-lg font-label text-xs font-semibold cursor-pointer ${
              activeTab === 'plans'
                ? 'bg-light-primary text-light-on-primary'
                : 'bg-light-surface-container-lowest border border-light-outline-variant text-light-primary'
            }`}
          >
            Fee Plans ({feePlans.length})
          </button>
        </div>

        {activeTab === 'plans' && isSuperAdmin && (
          <button
            type="button"
            onClick={() =>
              setPlanModal({
                mode: 'create',
                name: '',
                branchId: 'all',
                classLevel: 'Class 10',
                frequency: 'Monthly',
                amount: '1800',
                currency: 'INR',
                description: '',
                active: true,
              })
            }
            className="px-4 min-h-[40px] rounded-lg bg-light-primary text-light-on-primary font-label text-xs font-semibold cursor-pointer"
          >
            + Create Fee Plan
          </button>
        )}
      </div>

      {/* ================================================================
          TAB 1: VERIFIED LEDGER + RECEIPT + WHATSAPP
          ================================================================ */}
      {activeTab === 'ledger' && (
        <>
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1">
                <h2 className="font-title text-base font-bold text-light-primary">Verified Student Fee Ledger</h2>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search student, roll no, invoice, receipt..."
                  className="min-h-[38px] px-3 rounded-lg border border-light-outline-variant bg-light-surface text-xs min-w-56"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['All', 'Paid', 'Partial', 'Unpaid', 'Overdue'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1 rounded-full font-label text-xs font-semibold cursor-pointer ${
                      statusFilter === st
                        ? 'bg-light-primary text-light-on-primary'
                        : 'bg-light-surface-container text-light-on-surface-variant'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {filteredLedger.length === 0 ? (
              <div className="py-10 text-center space-y-2 text-xs text-light-on-surface-variant">
                <p className="font-bold text-light-primary">No ledger entries match this filter.</p>
                <p>Click <strong>+ Create Fee Invoice / Payment</strong> to bill a student or log a counter receipt.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <th className="py-2.5 pr-3">Sel</th>
                      <th className="py-2.5 pr-3">Student</th>
                      <th className="py-2.5 pr-3">Billing Item</th>
                      <th className="py-2.5 pr-3">Base / Disc / Net</th>
                      <th className="py-2.5 pr-3">Paid</th>
                      <th className="py-2.5 pr-3">Due</th>
                      <th className="py-2.5 pr-3">Status</th>
                      <th className="py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant/40">
                    {filteredLedger.map((entry) => (
                      <tr key={entry.ledgerId} className="hover:bg-light-surface-container-low/60">
                        <td className="py-3 pr-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(entry.ledgerId)}
                            onChange={() => toggleSelect(entry.ledgerId)}
                          />
                        </td>
                        <td className="py-3 pr-3">
                          <p className="font-bold text-light-primary">{entry.studentName || entry.studentId}</p>
                          <p className="font-mono text-[10px] text-light-on-surface-variant">
                            {entry.rollNo || entry.studentId} • {entry.branchId}
                          </p>
                        </td>
                        <td className="py-3 pr-3">
                          <p className="font-semibold text-light-primary">{entry.billingLabel}</p>
                          {entry.receiptNo && (
                            <p className="font-mono text-[10px] text-light-secondary">{entry.receiptNo}</p>
                          )}
                          {entry.dueDate && (
                            <p className="font-mono text-[10px] text-light-on-surface-variant">Due: {entry.dueDate}</p>
                          )}
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-[11px]">
                          ₹{entry.baseAmount.toLocaleString('en-IN')}
                          {entry.discountAmount > 0 && (
                            <span className="text-emerald-700"> −₹{entry.discountAmount.toLocaleString('en-IN')}</span>
                          )}
                          <span className="block font-bold text-light-primary">
                            Net ₹{entry.netAmount.toLocaleString('en-IN')}
                          </span>
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-emerald-700 font-semibold">
                          ₹{entry.paidAmount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-3 font-mono tabular-nums text-light-error font-semibold">
                          ₹{entry.dueAmount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-3">
                          <span
                            className={`px-2 py-0.5 rounded-full font-label text-[10px] font-semibold ${
                              entry.status === 'Paid'
                                ? 'bg-success-container text-on-success-container'
                                : entry.status === 'Partial'
                                ? 'bg-warning-container text-on-warning-container'
                                : entry.status === 'Overdue'
                                ? 'bg-light-error text-light-on-error'
                                : 'bg-light-error-container text-light-on-error-container'
                            }`}
                          >
                            {entry.status}
                          </span>
                        </td>
                        <td className="py-3 text-right space-x-2 whitespace-nowrap">
                          {entry.dueAmount > 0 && (
                            <button
                              type="button"
                              onClick={() => handleOpenPayModal(entry)}
                              className="text-success font-semibold hover:underline cursor-pointer"
                            >
                              Record Payment
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setActiveReceiptLedgerId(entry.ledgerId);
                              void handleOpenPrintableReceipt(entry.receiptNo || entry.ledgerId);
                            }}
                            className="text-light-secondary font-semibold hover:underline cursor-pointer"
                          >
                            Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => openReminderForEntry(entry)}
                            className="text-light-primary font-semibold hover:underline cursor-pointer"
                          >
                            Remind
                          </button>
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => setDeleteLedgerTarget(entry)}
                              className="text-light-error font-semibold hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Receipt Preview + Individual Reminder Composer */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {activeReceiptEntry && (
              <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-light-outline-variant/50 pb-4">
                  <div className="flex items-center gap-3">
                    <SafeImage
                      src={IMAGES.logo}
                      alt="ERI Logo"
                      className="w-10 h-10 rounded-md object-contain bg-light-surface-container-lowest p-0.5 border border-light-outline-variant/40 shrink-0"
                      fallbackText="ERI"
                    />
                    <div>
                      <h3 className="font-display text-base text-light-primary">Verified Fee Receipt</h3>
                      <p className="font-mono text-xs text-light-secondary">
                        {activeReceiptEntry.receiptNo || activeReceiptEntry.ledgerId}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full font-label text-xs font-bold ${
                      activeReceiptEntry.status === 'Paid'
                        ? 'bg-success-container text-on-success-container'
                        : activeReceiptEntry.status === 'Partial'
                        ? 'bg-warning-container text-on-warning-container'
                        : 'bg-light-error-container text-light-on-error-container'
                    }`}
                  >
                    {activeReceiptEntry.status}
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Scholar Name</span>
                    <span className="font-bold text-light-primary">
                      {activeReceiptEntry.studentName || activeReceiptEntry.studentId}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Roll No / Class</span>
                    <span className="font-mono">
                      {activeReceiptEntry.rollNo || activeReceiptEntry.studentId} •{' '}
                      {activeReceiptEntry.classLevel || activeReceiptStudent?.classLevel || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Billing Description</span>
                    <span className="font-semibold">{activeReceiptEntry.billingLabel}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Base Amount</span>
                    <span className="font-mono">₹{activeReceiptEntry.baseAmount.toLocaleString('en-IN')}</span>
                  </div>
                  {activeReceiptEntry.discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount Applied</span>
                      <span className="font-mono">−₹{activeReceiptEntry.discountAmount.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-light-on-surface-variant">Payment Mode</span>
                    <span>{activeReceiptEntry.paymentMethod || 'Pending Counter / Online'}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-light-outline-variant/40 text-sm font-bold text-light-primary">
                    <span>Amount Paid</span>
                    <span className="font-mono">₹{activeReceiptEntry.paidAmount.toLocaleString('en-IN')}</span>
                  </div>
                  {activeReceiptEntry.dueAmount > 0 && (
                    <div className="flex justify-between text-xs font-bold text-light-error">
                      <span>Remaining Balance Due</span>
                      <span className="font-mono">₹{activeReceiptEntry.dueAmount.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                </div>

                <div className="rounded-lg bg-light-surface-container border border-light-outline-variant/60 px-3 py-2 text-[11px] text-light-on-surface-variant">
                  {razorpayEnabled ? (
                    <>
                      Optional Razorpay online checkout is <strong>enabled</strong>. You can initiate an order or record
                      counter payments above.
                    </>
                  ) : (
                    <>
                      Online Razorpay checkout is disabled by default (optional integration). Record offline/counter fees
                      using <strong>Record Payment</strong> above.
                    </>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2">
                  {razorpayEnabled && (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleRazorpayAction()}
                      className="min-h-[44px] rounded-lg font-label text-xs font-semibold border bg-light-primary text-light-on-primary border-light-primary hover:bg-light-secondary cursor-pointer"
                    >
                      Create Razorpay Payment Order
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void handleOpenPrintableReceipt(
                        activeReceiptEntry.receiptNo || activeReceiptEntry.ledgerId
                      )
                    }
                    className="min-h-[44px] rounded-lg border border-light-outline-variant text-light-primary font-label text-xs font-semibold hover:bg-light-surface-container cursor-pointer"
                  >
                    Open Branded Printable Receipt
                  </button>
                </div>
              </section>
            )}

            <section className="lg:col-span-6 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-6 space-y-4">
              <h3 className="font-title text-base font-bold text-light-primary">Parent WhatsApp Fee Reminder</h3>
              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Recipient</label>
                  <input
                    type="text"
                    value={reminderRecipient}
                    onChange={(e) => setReminderRecipient(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">Phone Number (E.164)</label>
                  <input
                    type="tel"
                    value={reminderPhone}
                    onChange={(e) => setReminderPhone(e.target.value)}
                    placeholder="+91 98352..."
                    className="w-full h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-light-primary mb-1">WhatsApp Message</label>
                  <textarea
                    rows={4}
                    value={reminderBody}
                    onChange={(e) => setReminderBody(e.target.value)}
                    placeholder="Select 'Remind' next to any student ledger row to auto-compose..."
                    className="w-full p-3 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleDispatchWhatsApp()}
                  className="w-full py-2.5 rounded-lg bg-success text-on-success font-label text-xs font-bold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  Send Individual Reminder
                </button>
              </div>
            </section>
          </div>
        </>
      )}

      {/* ================================================================
          TAB 2: IMMUTABLE FEE TRANSACTIONS & FINANCIAL REPORTS
          ================================================================ */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
              <div className="flex flex-wrap items-end gap-2.5 text-xs">
                {isSuperAdmin && (
                  <div>
                    <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-1">Branch</label>
                    <select
                      value={reportBranch}
                      onChange={(e) => setReportBranch(e.target.value as BranchId | 'all')}
                      className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                    >
                      <option value="all">All Branches</option>
                      <option value="sobhan">Sobhan HQ</option>
                      <option value="allalpatti">Allalpatti Branch</option>
                      <option value="online-global">Global Online</option>
                    </select>
                  </div>
                )}
                <div>
                  <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-1">From Date</label>
                  <input
                    type="date"
                    value={reportFrom}
                    onChange={(e) => setReportFrom(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-light-on-surface-variant mb-1">To Date</label>
                  <input
                    type="date"
                    value={reportTo}
                    onChange={(e) => setReportTo(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-light-outline-variant bg-light-surface"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void loadFeeReport()}
                  disabled={loadingReport}
                  className="h-9 px-3.5 rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {loadingReport ? 'Loading...' : 'Apply Filters'}
                </button>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  disabled={!feeReport || feeReport.transactions.length === 0}
                  onClick={() => {
                    if (!feeReport) return;
                    downloadCsvFile(
                      `eri-fee-transactions-${reportBranch}.csv`,
                      [
                        { key: 'txId', label: 'Transaction ID' },
                        { key: 'receiptNo', label: 'Receipt No' },
                        { key: 'paidAt', label: 'Paid Date' },
                        { key: 'studentId', label: 'Student ID' },
                        { key: 'studentName', label: 'Scholar Name' },
                        { key: 'branchId', label: 'Branch' },
                        { key: 'billingLabel', label: 'Billing Item' },
                        { key: 'paymentMethod', label: 'Method' },
                        { key: 'referenceNo', label: 'Reference No' },
                        { key: 'amount', label: 'Amount INR' },
                      ],
                      feeReport.transactions.map((tx) => ({
                        txId: tx.txId,
                        receiptNo: tx.receiptNo,
                        paidAt: tx.paidAt,
                        studentId: tx.studentId,
                        studentName: tx.studentName,
                        branchId: tx.branchId,
                        billingLabel: tx.billingLabel,
                        paymentMethod: tx.paymentMethod,
                        referenceNo: tx.referenceNo,
                        amount: tx.amount,
                      }))
                    );
                  }}
                  className="h-9 px-3.5 rounded-lg border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container disabled:opacity-50 cursor-pointer"
                >
                  Export Transactions CSV
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="h-9 px-3.5 rounded-lg border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                >
                  Print Financial Report
                </button>
              </div>
            </div>

            {feeReport && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="p-3.5 rounded-xl bg-light-surface-container-low">
                    <p className="text-light-on-surface-variant">Collected (Selected Range)</p>
                    <p className="font-display text-xl text-light-primary mt-0.5 tabular-nums">
                      ₹{feeReport.totals.totalCollectedInRange.toLocaleString('en-IN')}
                    </p>
                    <p className="text-[10px] text-light-on-surface-variant mt-0.5">
                      {feeReport.totals.transactionCount} immutable payment(s)
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-light-surface-container-low">
                    <p className="text-light-on-surface-variant">Collected (All-Time)</p>
                    <p className="font-display text-xl text-emerald-700 mt-0.5 tabular-nums">
                      ₹{feeReport.totals.totalCollectedAllTime.toLocaleString('en-IN')}
                    </p>
                    <p className="text-[10px] text-light-on-surface-variant mt-0.5">
                      Net Billed: ₹{feeReport.totals.totalNetBilled.toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-light-surface-container-low">
                    <p className="text-light-on-surface-variant">Pending Dues</p>
                    <p className="font-display text-xl text-light-error mt-0.5 tabular-nums">
                      ₹{feeReport.totals.totalPendingDue.toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-light-error-container/50">
                    <p className="text-light-on-error-container font-semibold">Overdue Invoices</p>
                    <p className="font-display text-xl text-light-error mt-0.5 tabular-nums">
                      {feeReport.totals.overdueCount} (₹{feeReport.totals.overdueAmount.toLocaleString('en-IN')})
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="rounded-xl border border-light-outline-variant/50 p-4 space-y-2">
                    <h3 className="font-title font-bold text-light-primary">Branch Collection Summary</h3>
                    <div className="divide-y divide-light-outline-variant/40">
                      {feeReport.branchBreakdown.map((b) => (
                        <div key={b.branchId} className="py-2 flex items-center justify-between">
                          <div>
                            <p className="font-semibold text-light-primary uppercase">{b.branchId}</p>
                            <p className="text-[10px] text-light-on-surface-variant">
                              {b.transactionCount} receipts • {b.overdueCount} overdue
                            </p>
                          </div>
                          <div className="text-right font-mono">
                            <p className="font-bold text-emerald-700">₹{b.collected.toLocaleString('en-IN')}</p>
                            <p className="text-[10px] text-light-error">Due ₹{b.pendingDue.toLocaleString('en-IN')}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-xl border border-light-outline-variant/50 p-4 space-y-2">
                    <h3 className="font-title font-bold text-light-primary">Monthly Collections</h3>
                    {feeReport.monthlyCollections.length === 0 ? (
                      <p className="text-light-on-surface-variant">No monthly collections in range.</p>
                    ) : (
                      <div className="divide-y divide-light-outline-variant/40 max-h-40 overflow-y-auto">
                        {feeReport.monthlyCollections.map((m) => (
                          <div key={m.month} className="py-2 flex items-center justify-between font-mono">
                            <span className="font-semibold text-light-primary">{m.month}</span>
                            <span>
                              {m.count} tx •{' '}
                              <strong className="text-emerald-700">₹{m.amount.toLocaleString('en-IN')}</strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>

          <section className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 space-y-3">
            <h3 className="font-title text-base font-bold text-light-primary">
              Immutable Fee Transactions Audit Ledger ({feeReport?.transactions.length || 0})
            </h3>
            {!feeReport || feeReport.transactions.length === 0 ? (
              <p className="text-xs text-light-on-surface-variant py-6 text-center">
                No payment transactions match the selected date range.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-light-outline-variant/60 text-light-on-surface-variant">
                      <th className="py-2 pr-3">Date &amp; Receipt</th>
                      <th className="py-2 pr-3">Scholar &amp; Branch</th>
                      <th className="py-2 pr-3">Billing Item</th>
                      <th className="py-2 pr-3">Mode / Reference</th>
                      <th className="py-2 pr-3 text-right">Amount</th>
                      <th className="py-2 text-right print:hidden">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant/40">
                    {feeReport.transactions.map((tx) => (
                      <tr key={tx.txId}>
                        <td className="py-2.5 pr-3 font-mono">
                          <p className="font-semibold text-light-primary">{tx.receiptNo}</p>
                          <p className="text-[10px] text-light-on-surface-variant">{tx.paidAt.slice(0, 10)}</p>
                        </td>
                        <td className="py-2.5 pr-3">
                          <p className="font-semibold text-light-primary">{tx.studentName || tx.studentId}</p>
                          <p className="font-mono text-[10px] text-light-on-surface-variant uppercase">{tx.branchId}</p>
                        </td>
                        <td className="py-2.5 pr-3">{tx.billingLabel || tx.ledgerId}</td>
                        <td className="py-2.5 pr-3">
                          <p>{tx.paymentMethod}</p>
                          {tx.referenceNo && <p className="font-mono text-[10px] text-light-secondary">{tx.referenceNo}</p>}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-bold text-emerald-700">
                          ₹{tx.amount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 text-right print:hidden">
                          <button
                            type="button"
                            onClick={() => void handleOpenPrintableReceipt(tx.receiptNo)}
                            className="text-light-secondary font-semibold hover:underline cursor-pointer"
                          >
                            View / Print
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================
          TAB 2: FEE PLANS MANAGEMENT
          ================================================================ */}
      {activeTab === 'plans' && (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {feePlans.map((plan) => (
            <article
              key={plan.planId}
              className="rounded-xl bg-light-surface-container-lowest border border-light-outline-variant/60 p-5 flex flex-col justify-between gap-4 text-xs"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-title text-base font-bold text-light-primary">{plan.name}</h3>
                    <p className="text-light-on-surface-variant">
                      {plan.classLevel} • Branch: {plan.branchId}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      plan.active
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {plan.active ? 'Active' : 'Paused'}
                  </span>
                </div>
                <p className="font-display text-2xl text-light-primary">
                  ₹{plan.amount.toLocaleString('en-IN')}{' '}
                  <span className="font-sans text-xs font-semibold text-light-on-surface-variant">
                    / {plan.frequency}
                  </span>
                </p>
                {plan.description && <p className="text-light-on-surface-variant">{plan.description}</p>}
              </div>

              {isSuperAdmin && (
                <div className="flex items-center gap-2 pt-2 border-t border-light-outline-variant/40">
                  <button
                    type="button"
                    onClick={() =>
                      setPlanModal({
                        mode: 'edit',
                        planId: plan.planId,
                        name: plan.name,
                        branchId: plan.branchId,
                        classLevel: plan.classLevel,
                        frequency: plan.frequency,
                        amount: String(plan.amount),
                        currency: plan.currency,
                        description: plan.description || '',
                        active: plan.active,
                      })
                    }
                    className="flex-1 min-h-[36px] rounded-lg border border-light-outline-variant font-semibold text-light-primary hover:bg-light-surface-container cursor-pointer"
                  >
                    Edit Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletePlanTarget(plan)}
                    className="px-3 min-h-[36px] rounded-lg border border-light-error/50 text-light-error font-semibold hover:bg-light-error-container/30 cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              )}
            </article>
          ))}
        </section>
      )}

      {/* ================================================================
          MODALS
          ================================================================ */}

      {/* Create Fee Invoice Modal */}
      {showCreateInvoice && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">Create Fee Invoice / Counter Receipt</h3>
            <form onSubmit={(e) => void handleSubmitCreateInvoice(e)} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">Student *</label>
                <select
                  required
                  value={invStudentId}
                  onChange={(e) => setInvStudentId(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="">Select Student...</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.rollNo}) • {s.classLevel}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Fee Plan (Optional)</label>
                <select
                  value={invPlanId}
                  onChange={(e) => handleSelectPlanForInvoice(e.target.value)}
                  className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                >
                  <option value="">Custom Billing Amount</option>
                  {feePlans
                    .filter((p) => p.active)
                    .map((p) => (
                      <option key={p.planId} value={p.planId}>
                        {p.name} ({p.frequency}) — ₹{p.amount}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Billing Label *</label>
                <input
                  type="text"
                  required
                  value={invLabel}
                  onChange={(e) => setInvLabel(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Base ₹</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={invBaseAmount}
                    onChange={(e) => setInvBaseAmount(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Discount ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={invDiscount}
                    onChange={(e) => setInvDiscount(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Paid Now ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={invPaid}
                    onChange={(e) => setInvPaid(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Due Date (Optional)</label>
                  <input
                    type="date"
                    value={invDueDate}
                    onChange={(e) => setInvDueDate(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Payment Method</label>
                  <select
                    value={invMethod}
                    onChange={(e) => setInvMethod(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="Cash / Counter">Cash / Counter</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Card">Card</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">UTR / Reference No (Optional)</label>
                <input
                  type="text"
                  value={invReferenceNo}
                  onChange={(e) => setInvReferenceNo(e.target.value)}
                  placeholder="Optional UPI / transaction reference"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Notes</label>
                <input
                  type="text"
                  value={invNotes}
                  onChange={(e) => setInvNotes(e.target.value)}
                  placeholder="Optional remark or scholarship note"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateInvoice(false)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Create Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">Record Counter / Partial Payment</h3>
            <p className="text-light-on-surface-variant">
              <strong>{payTarget.studentName || payTarget.studentId}</strong> — {payTarget.billingLabel}. Current
              balance due: <strong>₹{payTarget.dueAmount.toLocaleString('en-IN')}</strong>.
            </p>
            <form onSubmit={(e) => void handleSubmitPayment(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Payment Amount Now ₹ *</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={payAddAmount}
                    onChange={(e) => setPayAddAmount(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Total Discount ₹</label>
                  <input
                    type="number"
                    min={0}
                    value={payDiscount}
                    onChange={(e) => setPayDiscount(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="Cash / Counter">Cash / Counter</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Card">Card</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">UTR / Reference No</label>
                  <input
                    type="text"
                    value={payReferenceNo}
                    onChange={(e) => setPayReferenceNo(e.target.value)}
                    placeholder="Optional ref no"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Receipt / Payment Note</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayTarget(null)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-success text-on-success font-semibold cursor-pointer"
                >
                  {busyAction ? 'Recording...' : 'Verify & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Ledger Entry Modal */}
      {deleteLedgerTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">Delete Fee Ledger Entry?</h3>
            <p className="text-light-on-surface-variant">
              Remove <strong>{deleteLedgerTarget.billingLabel}</strong> ({deleteLedgerTarget.ledgerId}) for{' '}
              <strong>{deleteLedgerTarget.studentName || deleteLedgerTarget.studentId}</strong>? Student fee balances will
              be recalculated automatically.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteLedgerTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleConfirmDeleteLedger()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
              >
                Delete Entry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fee Plan Create / Edit Modal */}
      {planModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-lg text-light-primary">
              {planModal.mode === 'create' ? 'Create Fee Plan' : `Edit Fee Plan — ${planModal.name}`}
            </h3>
            <form onSubmit={(e) => void handleSavePlan(e)} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">Plan Name *</label>
                <input
                  type="text"
                  required
                  value={planModal.name}
                  onChange={(e) => setPlanModal({ ...planModal, name: e.target.value })}
                  placeholder="e.g., Class 12 Biology Quarterly"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Branch Scope</label>
                  <select
                    value={planModal.branchId}
                    onChange={(e) => setPlanModal({ ...planModal, branchId: e.target.value as BranchId | 'all' })}
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="all">All Branches</option>
                    <option value="sobhan">Sobhan HQ</option>
                    <option value="allalpatti">Allalpatti Branch</option>
                    <option value="online-global">Global Online</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Frequency</label>
                  <select
                    value={planModal.frequency}
                    onChange={(e) =>
                      setPlanModal({ ...planModal, frequency: e.target.value as FeePlanRecord['frequency'] })
                    }
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-light-outline-variant"
                  >
                    <option value="Monthly">Monthly</option>
                    <option value="Quarterly">Quarterly</option>
                    <option value="Half-yearly">Half-yearly</option>
                    <option value="Annual">Annual</option>
                    <option value="Custom">Custom</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Class Level</label>
                  <input
                    type="text"
                    value={planModal.classLevel}
                    onChange={(e) => setPlanModal({ ...planModal, classLevel: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Amount ₹ *</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={planModal.amount}
                    onChange={(e) => setPlanModal({ ...planModal, amount: e.target.value })}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Description</label>
                <input
                  type="text"
                  value={planModal.description}
                  onChange={(e) => setPlanModal({ ...planModal, description: e.target.value })}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-light-outline-variant"
                />
              </div>
              <label className="inline-flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={planModal.active}
                  onChange={(e) => setPlanModal({ ...planModal, active: e.target.checked })}
                />
                <span>Plan is Active</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPlanModal(null)}
                  className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
                >
                  {busyAction ? 'Saving...' : 'Save Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Plan Confirmation */}
      {deletePlanTarget && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-light-surface-container-lowest p-5 space-y-4 shadow-xl text-xs">
            <h3 className="font-display text-base text-light-primary">Delete Fee Plan?</h3>
            <p className="text-light-on-surface-variant">
              Delete <strong>{deletePlanTarget.name}</strong>? Existing ledger entries linked to this plan remain intact.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletePlanTarget(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleConfirmDeletePlan()}
                className="px-4 min-h-[38px] rounded-lg bg-light-error text-light-on-error font-semibold cursor-pointer"
              >
                Delete Plan
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Branded Printable Fee Receipt Modal */}
      {printReceiptData && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0">
          <div className="w-full max-w-lg rounded-2xl bg-light-surface-container-lowest p-6 space-y-4 shadow-2xl border border-light-outline-variant text-xs print:shadow-none print:border-0">
            <div className="flex items-center justify-between border-b border-light-outline-variant pb-4">
              <div className="flex items-center gap-3">
                <SafeImage
                  src={IMAGES.logo}
                  alt="Education Revolution Institute Logo"
                  className="w-12 h-12 rounded-md object-contain bg-white p-0.5 border border-light-outline-variant/40 shrink-0"
                  fallbackText="ERI"
                />
                <div>
                  <h3 className="font-display text-base text-light-primary">EDUCATION REVOLUTION INSTITUTE</h3>
                  <p className="text-[11px] text-light-on-surface-variant">Shape Your Future Today • Official Fee Receipt</p>
                </div>
              </div>
              <span className="font-mono font-bold text-light-secondary">{printReceiptData.receiptNo}</span>
            </div>

            <div className="grid grid-cols-2 gap-3 bg-light-surface-container-low p-3 rounded-xl">
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Scholar Name</p>
                <p className="font-bold text-light-primary">{printReceiptData.studentName}</p>
              </div>
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Admission / Roll No</p>
                <p className="font-mono font-semibold">{printReceiptData.admissionNumber || printReceiptData.studentId}</p>
              </div>
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Class &amp; Batch</p>
                <p className="font-semibold">
                  {printReceiptData.classLevel || '—'} {printReceiptData.batchId ? `• ${printReceiptData.batchId}` : ''}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Branch</p>
                <p className="font-semibold uppercase">{printReceiptData.branchId}</p>
              </div>
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Receipt Issued At</p>
                <p className="font-mono">{printReceiptData.issuedAt.slice(0, 16).replace('T', ' ')}</p>
              </div>
              <div>
                <p className="text-[10px] text-light-on-surface-variant">Payment Method</p>
                <p className="font-semibold">{printReceiptData.paymentMethod}</p>
              </div>
            </div>

            <div className="space-y-2 border-t border-b border-light-outline-variant/60 py-3">
              <div className="flex justify-between">
                <span className="text-light-on-surface-variant">Fee Description</span>
                <span className="font-semibold text-light-primary">{printReceiptData.billingLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-light-on-surface-variant">Total Net Fee</span>
                <span className="font-mono">₹{printReceiptData.totalNet.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-emerald-700">
                <span>Amount Received (This Transaction)</span>
                <span className="font-mono">₹{printReceiptData.amountPaid.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between font-semibold text-light-error">
                <span>Balance Remaining After Payment</span>
                <span className="font-mono">₹{printReceiptData.balanceAfter.toLocaleString('en-IN')}</span>
              </div>
            </div>

            <div className="flex items-end justify-between pt-2 text-[11px] text-light-on-surface-variant">
              <div>
                <p>educationrevolution90@gmail.com</p>
                <p>+91 7319785754</p>
              </div>
              <div className="text-right">
                <p className="font-semibold text-light-primary border-t border-light-outline-variant pt-1 px-3">
                  Authorized Signatory
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <button
                type="button"
                onClick={() => setPrintReceiptData(null)}
                className="px-4 min-h-[38px] rounded-lg border border-light-outline-variant font-semibold cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 min-h-[38px] rounded-lg bg-light-primary text-light-on-primary font-semibold cursor-pointer"
              >
                Print / Save PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
};
